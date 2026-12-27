package com.kloda.sync

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import java.util.UUID

internal object AndroidWebDavScheduler {
  const val JOB = 2704
  const val WATCH = 2705
  private val lock = Any()
  private fun prefs(context: Context) = context.getSharedPreferences("kloda-sync", 0)
  fun current(context: Context, token: String?) = token != null && token == prefs(context).getString("webdavDispatchToken", null)
  fun error(context: Context): String? = prefs(context).getString("webdavAutomaticError", null)
  fun report(context: Context, code: String?) {
    val edit = prefs(context).edit()
    if (code == null) edit.remove("webdavAutomaticError") else edit.putString("webdavAutomaticError", code)
    if (!edit.commit()) throw FilesFailure("storage_failure")
  }
  fun reportCurrent(context: Context, token: String?, code: String?) = synchronized(lock) {
    if (current(context, token)) report(context, code)
  }
  fun cancel(context: Context) { context.getSystemService(JobScheduler::class.java).apply { cancel(JOB); cancel(WATCH) } }
  fun reconcileAsync(context: Context, clockChanged: Boolean = false) {
    Thread({ reconcile(context.applicationContext, clockChanged) }, "kloda-webdav-reconcile").start()
  }
  private fun scheduleSpec(
    context: Context,
    now: Long,
    existingOccurrence: Long?,
  ): AndroidSyncEngineClient.ScheduleSpec =
    if (AndroidBackupScheduler.mode(context) == "live") {
      AndroidSyncEngineClient.ScheduleSpec.Live(JobInfo.getMinPeriodMillis())
    } else {
      AndroidSyncEngineClient.ScheduleSpec.Scheduled(
        nextFromNowMs = AndroidBackupScheduler.nextScheduled(context, now),
        nextAfterOccurrenceMs = existingOccurrence?.let {
          AndroidBackupScheduler.nextScheduled(context, maxOf(now, it))
        },
      )
    }
  fun reconcile(context: Context, clockChanged: Boolean = false) = synchronized(lock) {
    try {
      if (AndroidBackupScheduler.paused(context)) { cancel(context); return@synchronized }
      AndroidSyncJournal.webdav(context).use { owner ->
        val journal = AndroidWebDavJournal(owner.writableDatabase)
        val plan = synchronized(AndroidSyncJournal.sourceLock) source@{
          val headers = journal.destinations()
          val sources = FilesRunContext.webdav(context)
          if (headers.isEmpty() || sources.sources.isEmpty()) { cancel(context); return@source null }
          // ADR0027 §4, sequential (user decision 2026-11-02): each destination keeps its own plan and the earliest due one
          // is dispatched. While an automatic run holds the lease nothing is rescheduled; its job reconciles when it ends.
          val clock = WebDavRun.clock(context)
          val inputs = headers.map { header ->
            val binding = AndroidWebDavContext.binding(header.target, header.revision, sources.binding)
            val existingPlan = journal.schedule.read(header.target)?.takeIf { it.binding == binding }
            val existingRun = existingPlan?.run?.let { journal.runs.read(id = it) }
            val isActiveLease = existingPlan?.run?.let { AndroidWebDavRuntime.hasAutomatic(it) } == true
            AndroidSyncEngineClient.PlanInput(
              target = header.target,
              binding = binding,
              existingPlan = existingPlan,
              existingRun = existingRun,
              isActiveLease = isActiveLease,
              schedule = scheduleSpec(context, clock.now, existingPlan?.occurrence),
            )
          }
          val settled = AndroidSyncEngineClient.settlePlans(inputs, clock, clockChanged)
          for (dest in settled.destinations) {
            if (dest.effectivePlan == null) return@source null
            dest.runToSave?.let { journal.runs.save(it) }
            dest.planToSave?.let { journal.schedule.save(it, dest.expectedPlan) }
          }
          settled.selectedPlan
        } ?: return@use
        val scheduler = context.getSystemService(JobScheduler::class.java)
        val pending = scheduler.getPendingJob(JOB)
        if (pending?.extras?.getString("binding") != plan.binding || pending.extras.getString("target") != plan.target ||
          pending.extras.getLong("dispatch") != plan.due ||
          pending.extras.getString("token") != prefs(context).getString("webdavDispatchToken", null)) {
          val token = UUID.randomUUID().toString()
          val extras = PersistableBundle().apply {
            putString("binding", plan.binding); putString("target", plan.target); putLong("occurrence", plan.occurrence)
            putLong("dispatch", plan.due); putString("token", token)
          }
          if (!prefs(context).edit().putString("webdavDispatchToken", token).commit()) throw FilesFailure("storage_failure")
          val job = JobInfo.Builder(JOB, ComponentName(context, AndroidWebDavJob::class.java)).setExtras(extras)
            .setMinimumLatency(maxOf(0, plan.due - System.currentTimeMillis())).setPersisted(true).build()
          if (scheduler.schedule(job) != JobScheduler.RESULT_SUCCESS) throw FilesFailure("automatic_unavailable")
        }
        if (AndroidBackupScheduler.mode(context) == "live") AndroidBackupScheduler.watch(context, FilesRunContext.webdav(context).sources.values.toSet(), scheduler, WATCH, AndroidWebDavJob::class.java)
        else scheduler.cancel(WATCH)
        report(context, null)
      }
    } catch (failure: Exception) {
      cancel(context)
      runCatching { report(context, (failure as? FilesFailure)?.code ?: "automatic_unavailable") }
    }
  }
  fun changed(context: Context) = synchronized(lock) {
    if (AndroidBackupScheduler.paused(context) || AndroidBackupScheduler.mode(context) != "live") return@synchronized
    AndroidSyncJournal.webdav(context).use { owner ->
      val journal = AndroidWebDavJournal(owner.writableDatabase)
      val enabled = journal.destinations().map { it.target }.toSet()
      journal.schedule.all().filter { it.run == null && it.target in enabled }.forEach {
        val now = System.currentTimeMillis(); journal.schedule.save(it.copy(occurrence = now, due = now), it)
      }
    }
    reconcile(context)
  }
  fun defer(context: Context, expected: WebDavPlan) = synchronized(lock) {
    AndroidSyncJournal.webdav(context).use { owner ->
      val schedule = AndroidWebDavJournal(owner.writableDatabase).schedule
      schedule.save(AndroidSyncEngineClient.deferPlan(expected, System.currentTimeMillis(), 300000L), expected)
    }
  }
  fun finished(context: Context, expected: WebDavPlan, result: WebDavRun, token: String?) = synchronized(lock) {
    if (!current(context, token)) return@synchronized
    AndroidSyncJournal.webdav(context).use { owner ->
      val journal = AndroidWebDavJournal(owner.writableDatabase)
      if (journal.runs.read(id = result.id) != result) throw FilesFailure("storage_failure")
      val header = journal.destination(expected.target) ?: return@use
      if (header.target != expected.target || AndroidWebDavContext.binding(header.target, header.revision, FilesRunContext.webdav(context).binding) != expected.binding) return@use
      val clock = WebDavRun.clock(context)
      val plan = AndroidSyncEngineClient.finishPlan(
        expected,
        result,
        clock,
        scheduleSpec(context, clock.now, expected.occurrence),
      )
      journal.schedule.save(plan, expected)
      report(context, result.error)
    }
  }
}
