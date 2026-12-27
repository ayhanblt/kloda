package com.kloda.sync

import android.app.job.JobInfo
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import android.os.PersistableBundle
import java.util.UUID

internal object AndroidSftpScheduler {
  const val JOB = 2708
  const val WATCH = 2709
  private val lock = Any()
  private fun prefs(context: Context) = context.getSharedPreferences("kloda-sync", 0)
  fun current(context: Context, token: String?) = token != null && token == prefs(context).getString("sftpDispatchToken", null)
  fun error(context: Context): String? = prefs(context).getString("sftpAutomaticError", null)
  fun report(context: Context, code: String?) {
    val edit = prefs(context).edit()
    if (code == null) edit.remove("sftpAutomaticError") else edit.putString("sftpAutomaticError", code)
    if (!edit.commit()) throw FilesFailure("storage_failure")
  }
  fun reportCurrent(context: Context, token: String?, code: String?) = synchronized(lock) {
    if (current(context, token)) report(context, code)
  }
  fun cancel(context: Context) { context.getSystemService(JobScheduler::class.java).apply { cancel(JOB); cancel(WATCH) } }
  fun reconcileAsync(context: Context, clockChanged: Boolean = false) {
    Thread({ reconcile(context.applicationContext, clockChanged) }, "kloda-sftp-reconcile").start()
  }
  private fun scheduleSpec(context: Context, now: Long, existingOccurrence: Long?): AndroidSyncEngineClient.ScheduleSpec =
    if (AndroidBackupScheduler.mode(context) == "live") {
      AndroidSyncEngineClient.ScheduleSpec.Live(JobInfo.getMinPeriodMillis())
    } else {
      AndroidSyncEngineClient.ScheduleSpec.Scheduled(
        nextFromNowMs = AndroidBackupScheduler.nextScheduled(context, now),
        nextAfterOccurrenceMs = existingOccurrence?.let { AndroidBackupScheduler.nextScheduled(context, maxOf(now, it)) },
      )
    }
  private fun toEnginePlan(plan: SftpPlan) = AndroidSyncEngineClient.EnginePlan(plan.target, plan.binding, plan.occurrence, plan.due, plan.run)
  private fun fromEnginePlan(plan: AndroidSyncEngineClient.EnginePlan) = SftpPlan(plan.target, plan.binding, plan.occurrence, plan.due, plan.run)
  fun reconcile(context: Context, clockChanged: Boolean = false) = synchronized(lock) {
    try {
      if (!AndroidSftpRuntime.supported()) { cancel(context); return@synchronized }
      if (AndroidBackupScheduler.paused(context)) { cancel(context); return@synchronized }
      run {
        val queue = AndroidSftpRuntime.queue(context)
        val plan = synchronized(AndroidSyncJournal.sourceLock) source@{
          val header = queue.destination() ?: run { cancel(context); return@source null }
          val sources = FilesRunContext.webdav(context)
          if (sources.sources.isEmpty()) { cancel(context); return@source null }
          val binding = header.revision
          val clock = SftpRun.clock(context)
          val existingPlan = queue.schedule.read()?.takeIf { it.target == header.target && it.binding == binding }
          val existingRun = existingPlan?.run?.let { queue.runs.read(id = it) }
          val isActiveLease = existingPlan?.run?.let { AndroidSftpRuntime.hasAutomatic(it) } == true
          val settled = AndroidSyncEngineClient.evalSettlePlans(
            listOf(
              AndroidSyncEngineClient.EnginePlanInput(
                family = AndroidSyncEngineClient.FAMILY_LAN_SFTP,
                target = header.target,
                binding = binding,
                existingPlan = existingPlan?.let(::toEnginePlan),
                existingRun = existingRun?.toEngineRun(),
                isActiveLease = isActiveLease,
                schedule = scheduleSpec(context, clock.now, existingPlan?.occurrence),
              ),
            ),
            clock.toEngineClock(),
            clockChanged,
          )
          val dest = settled.destinations.firstOrNull() ?: return@source null
          if (dest.effectivePlan == null) return@source null
          dest.runToSave?.let { queue.runs.save(SftpRun.fromEngineRun(it)) }
          dest.planToSave?.let { queue.schedule.save(fromEnginePlan(it), dest.expectedPlan?.let(::fromEnginePlan)) }
          settled.selectedPlan?.let(::fromEnginePlan)
        } ?: return@run
        val scheduler = context.getSystemService(JobScheduler::class.java)
        val pending = scheduler.getPendingJob(JOB)
        if (pending?.extras?.getString("binding") != plan.binding || pending.extras.getLong("dispatch") != plan.due ||
          pending.extras.getString("token") != prefs(context).getString("sftpDispatchToken", null)) {
          val token = UUID.randomUUID().toString()
          val extras = PersistableBundle().apply {
            putString("binding", plan.binding); putString("target", plan.target); putLong("occurrence", plan.occurrence)
            putLong("dispatch", plan.due); putString("token", token)
          }
          if (!prefs(context).edit().putString("sftpDispatchToken", token).commit()) throw FilesFailure("storage_failure")
          val job = JobInfo.Builder(JOB, ComponentName(context, AndroidSftpJob::class.java)).setExtras(extras)
            .setMinimumLatency(maxOf(0, plan.due - System.currentTimeMillis())).setPersisted(true).build()
          if (scheduler.schedule(job) != JobScheduler.RESULT_SUCCESS) throw FilesFailure("automatic_unavailable")
        }
        if (AndroidBackupScheduler.mode(context) == "live") AndroidBackupScheduler.watch(context, FilesRunContext.webdav(context).sources.values.toSet(), scheduler, WATCH, AndroidSftpJob::class.java)
        else scheduler.cancel(WATCH)
        report(context, null)
      }
    } catch (failure: Exception) {
      cancel(context)
      runCatching { report(context, AndroidSftpQueue.code(failure)) }
    }
  }
  fun changed(context: Context) = synchronized(lock) {
    if (!AndroidSftpRuntime.supported()) return@synchronized
    if (AndroidBackupScheduler.paused(context) || AndroidBackupScheduler.mode(context) != "live") return@synchronized
    run {
      val queue = AndroidSftpRuntime.queue(context)
      val journal = queue.journal
      queue.schedule.read()?.takeIf { it.run == null }?.let {
        val now = System.currentTimeMillis(); queue.schedule.save(it.copy(occurrence = now, due = now), it)
      }
    }
    reconcile(context)
  }
  fun defer(context: Context, expected: SftpPlan) = synchronized(lock) {
    run {
      val schedule = AndroidSftpRuntime.queue(context).schedule
      schedule.save(fromEnginePlan(AndroidSyncEngineClient.evalDeferPlan(toEnginePlan(expected), System.currentTimeMillis(), 300000L)), expected)
    }
  }
  fun finished(context: Context, expected: SftpPlan, result: SftpRun, token: String?) = synchronized(lock) {
    if (!current(context, token)) return@synchronized
    run {
      val queue = AndroidSftpRuntime.queue(context)
      if (queue.runs.read(id = result.id) != result) throw FilesFailure("storage_failure")
      val header = queue.destination() ?: return@run
      if (header.target != expected.target || header.revision != expected.binding) return@run
      val clock = SftpRun.clock(context)
      val plan = fromEnginePlan(
        AndroidSyncEngineClient.evalFinishPlan(
          toEnginePlan(expected),
          result.toEngineRun(),
          clock.toEngineClock(),
          scheduleSpec(context, clock.now, expected.occurrence),
        ),
      )
      queue.schedule.save(plan, expected)
      report(context, result.error)
    }
  }
}
