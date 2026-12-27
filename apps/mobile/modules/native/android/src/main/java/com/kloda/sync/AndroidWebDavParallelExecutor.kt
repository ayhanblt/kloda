package com.kloda.sync

import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

internal class AndroidWebDavParallelExecutor(maxConcurrency: Int) {
  private val limit = maxOf(1, maxConcurrency)
  private val stateLock = Object()
  private val tasksById = mutableMapOf<String, () -> Unit>()
  private var inFlightCount = 0
  private var nextItemId = 0L
  private var submittedInSession = 0
  private var fatal: Throwable? = null
  private var nonFatal: String? = null
  private var session: AndroidSyncEngineClient.Session? = openBatchSession()
  private var sessionTerminated = false
  private val threadIndex = AtomicInteger(1)
  private val pool = if (limit > 1) {
    Executors.newFixedThreadPool(limit) { runnable ->
      Thread(runnable, "kloda-webdav-worker-${threadIndex.getAndIncrement()}").apply { isDaemon = true }
    }
  } else {
    null
  }

  val errorCode: String?
    get() = synchronized(stateLock) { nonFatal }

  private fun openBatchSession(): AndroidSyncEngineClient.Session =
    AndroidSyncEngineClient.openSession(
      JSONObject()
        .put("session", "batch_scheduler")
        .put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
        .put("max_concurrency", limit),
    )

  fun submit(conflictKey: String? = null, heavy: Boolean = false, task: () -> Unit) {
    if (limit <= 1) {
      val itemId = (++nextItemId).toString()
      val activeSession = session ?: openBatchSession().also { session = it }
      val enqueueOutcome = JSONObject()
        .put("type", "batch_enqueue")
        .put("tickets", JSONArray().put(ticketJson(itemId, conflictKey, heavy)))
      val step = activeSession.nextAction()
      activeSession.reportOutcome(step.getLong("command_id"), enqueueOutcome)
      val dispatchStep = activeSession.nextAction()
      if (dispatchStep.getString("status") == "command" &&
        dispatchStep.getJSONObject("command").getString("type") == "dispatch_batch"
      ) {
        activeSession.reportOutcome(dispatchStep.getLong("command_id"), JSONObject().put("type", "batch_dispatched"))
      }
      var thrown: Throwable? = null
      var code: String? = null
      try {
        task()
      } catch (error: Throwable) {
        thrown = error
        code = mapPoolErrorCode(error)
      }
      val doneStep = activeSession.nextAction()
      if (doneStep.getString("status") == "command" &&
        doneStep.getJSONObject("command").getString("type") == "await_batch_event"
      ) {
        activeSession.reportOutcome(
          doneStep.getLong("command_id"),
          JSONObject()
            .put("type", "batch_item_done")
            .put("item_id", itemId)
            .put("error_code", code ?: JSONObject.NULL),
        )
      }
      val postStep = activeSession.nextAction()
      if (postStep.getString("status") == "failed") {
        closeSessionLocked()
        throw thrown ?: FilesFailure(postStep.getString("code"))
      }
      if (code != null) {
        synchronized(stateLock) { nonFatal = code }
      }
      submittedInSession++
      if (submittedInSession >= SESSION_ROLLOVER_LIMIT) {
        closeSessionLocked()
        submittedInSession = 0
      }
      return
    }

    val maxPending = maxOf(8, limit * 4)
    synchronized(stateLock) {
      while (fatal == null && (tasksById.size + inFlightCount) >= maxPending) {
        stateLock.wait()
      }
      fatal?.let { throw it }

      if (submittedInSession >= SESSION_ROLLOVER_LIMIT) {
        while (fatal == null && (tasksById.isNotEmpty() || inFlightCount > 0)) {
          stateLock.wait()
        }
        fatal?.let { throw it }
        drainAndCloseSessionLocked()
        session = openBatchSession()
        sessionTerminated = false
        submittedInSession = 0
      }

      val itemId = (++nextItemId).toString()
      tasksById[itemId] = task
      submittedInSession++
      val activeSession = session ?: openBatchSession().also { session = it }
      val awaitStep = activeSession.nextAction()
      if (awaitStep.getString("status") != "command" ||
        awaitStep.getJSONObject("command").getString("type") != "await_batch_event"
      ) {
        tasksById.remove(itemId)
        fatal?.let { throw it }
        throw FilesFailure("invalid_request")
      }
      activeSession.reportOutcome(
        awaitStep.getLong("command_id"),
        JSONObject()
          .put("type", "batch_enqueue")
          .put("tickets", JSONArray().put(ticketJson(itemId, conflictKey, heavy))),
      )
      drainDispatchLocked(activeSession)
    }
  }

  private fun drainDispatchLocked(activeSession: AndroidSyncEngineClient.Session) {
    while (true) {
      val step = activeSession.nextAction()
      when (step.getString("status")) {
        "finished" -> {
          sessionTerminated = true
          return
        }
        "failed" -> {
          sessionTerminated = true
          if (fatal == null) fatal = FilesFailure(step.getString("code"))
          stateLock.notifyAll()
          return
        }
        "command" -> {
          val cmd = step.getJSONObject("command")
          if (cmd.getString("type") != "dispatch_batch") return
          val commandId = step.getLong("command_id")
          val ids = cmd.getJSONArray("item_ids")
          val launched = mutableListOf<Pair<String, () -> Unit>>()
          for (i in 0 until ids.length()) {
            val id = ids.getString(i)
            val task = tasksById.remove(id) ?: throw FilesFailure("outcome_unknown")
            launched.add(id to task)
          }
          activeSession.reportOutcome(commandId, JSONObject().put("type", "batch_dispatched"))
          inFlightCount += launched.size
          for ((id, task) in launched) {
            try {
              requireNotNull(pool).execute { runWorker(id, task) }
            } catch (error: Throwable) {
              inFlightCount--
              if (fatal == null) fatal = error
              stateLock.notifyAll()
              throw error
            }
          }
        }
        else -> throw FilesFailure("outcome_unknown")
      }
    }
  }

  private fun runWorker(itemId: String, task: () -> Unit) {
    var thrown: Throwable? = null
    var code: String? = null
    try {
      task()
    } catch (error: Throwable) {
      thrown = error
      code = mapPoolErrorCode(error)
    }
    synchronized(stateLock) {
      inFlightCount--
      if (thrown != null && isFatalThrowable(thrown)) {
        if (fatal == null) fatal = thrown
      } else if (code != null) {
        nonFatal = code
      }
      val activeSession = session
      if (activeSession != null && !sessionTerminated) {
        val step = activeSession.nextAction()
        if (step.getString("status") == "command" &&
          step.getJSONObject("command").getString("type") == "await_batch_event"
        ) {
          activeSession.reportOutcome(
            step.getLong("command_id"),
            JSONObject()
              .put("type", "batch_item_done")
              .put("item_id", itemId)
              .put("error_code", code ?: JSONObject.NULL),
          )
          drainDispatchLocked(activeSession)
        }
      }
      stateLock.notifyAll()
    }
  }

  private fun drainAndCloseSessionLocked() {
    val activeSession = session ?: return
    if (!sessionTerminated) {
      val step = activeSession.nextAction()
      if (step.getString("status") == "command" &&
        step.getJSONObject("command").getString("type") == "await_batch_event"
      ) {
        activeSession.reportOutcome(
          step.getLong("command_id"),
          JSONObject().put("type", "batch_end_of_input"),
        )
        drainDispatchLocked(activeSession)
      }
    }
    closeSessionLocked()
  }

  private fun closeSessionLocked() {
    session?.close()
    session = null
    sessionTerminated = true
  }

  fun awaitAll() {
    if (limit <= 1) {
      synchronized(stateLock) {
        closeSessionLocked()
        fatal?.let { throw it }
      }
      return
    }
    try {
      synchronized(stateLock) {
        val activeSession = session
        if (activeSession != null && !sessionTerminated) {
          val step = activeSession.nextAction()
          if (step.getString("status") == "command" &&
            step.getJSONObject("command").getString("type") == "await_batch_event"
          ) {
            activeSession.reportOutcome(
              step.getLong("command_id"),
              JSONObject().put("type", "batch_end_of_input"),
            )
            drainDispatchLocked(activeSession)
          }
        }
        while (inFlightCount > 0 || (!sessionTerminated && fatal == null)) {
          stateLock.wait()
        }
        closeSessionLocked()
      }
    } finally {
      val activePool = pool
      if (activePool != null) {
        activePool.shutdown()
        var interrupted = false
        while (true) {
          try {
            if (activePool.awaitTermination(1, TimeUnit.HOURS)) break
          } catch (_: InterruptedException) {
            interrupted = true
          }
        }
        if (interrupted) Thread.currentThread().interrupt()
      }
      synchronized(stateLock) {
        closeSessionLocked()
      }
    }
    synchronized(stateLock) { fatal }?.let { throw it }
  }

  companion object {
    const val HEAVY_THRESHOLD_BYTES = 16L * 1024L * 1024L
    private const val SESSION_ROLLOVER_LIMIT = 60_000

    private fun ticketJson(itemId: String, conflictKey: String?, heavy: Boolean): JSONObject {
      val keys = JSONArray()
      conflictKey?.takeIf { it.isNotEmpty() }?.let { keys.put(it) }
      return JSONObject()
        .put("item_id", itemId)
        .put("conflict_keys", keys)
        .put("size_bytes", if (heavy) HEAVY_THRESHOLD_BYTES + 1L else 0L)
        .put("is_heavy_hint", heavy)
    }

    private fun mapPoolErrorCode(error: Throwable): String = when {
      error is FilesFailure -> error.code
      error is SecurityException -> "storage_failure"
      error is android.database.sqlite.SQLiteException -> "storage_failure"
      error is Exception && isLocalStorageFull(error) -> "local_storage_full"
      else -> "storage_failure"
    }

    private fun isFatalThrowable(error: Throwable): Boolean = when {
      error is FilesFailure -> AndroidSyncEngineClient.classifyError(error.code).isFatalInPool
      else -> true
    }
  }
}
