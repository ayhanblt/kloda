package com.kloda.sync

import org.json.JSONArray
import org.json.JSONObject

/**
 * Thin JSON/session adapter over [SyncEngineJni] (ADR0030).
 * Zero state, zero credential custody, strict fail-closed decoding.
 */
internal object AndroidSyncEngineClient {
  const val FAMILY_CLOUD_DAV = "cloud_dav"
  const val FAMILY_LAN_SFTP = "lan_sftp"
  const val FAMILY_LAN_SMB = "lan_smb"
  const val FAMILY_LAN_FTPS = "lan_ftps"
  const val FAMILY_PC_DESKTOP = "pc_desktop"

  data class ErrorClass(
    val isAccessRetryable: Boolean,
    val isOsRetryable: Boolean,
    val isPause: Boolean,
    val isFatalInPool: Boolean,
    val recordsJobIssue: Boolean,
  )

  data class EngineClock(val now: Long, val elapsed: Long, val boot: String?)

  data class EngineRun(
    val id: String,
    val family: String,
    val target: String,
    val binding: String,
    val automatic: Boolean,
    val occurrence: Long,
    val phase: String,
    val attempts: Int,
    val osAttempts: Int,
    val error: String?,
    val retryAt: Long?,
    val retryElapsed: Long?,
    val boot: String?,
  )

  data class EnginePlan(
    val target: String,
    val binding: String,
    val occurrence: Long,
    val due: Long,
    val run: String?,
  )

  sealed class ScheduleSpec {
    data class Live(val minPeriodMs: Long) : ScheduleSpec()
    data class Scheduled(val nextFromNowMs: Long, val nextAfterOccurrenceMs: Long?) : ScheduleSpec()

    fun toJson(): JSONObject = when (this) {
      is Live -> JSONObject().put("mode", "live").put("min_period_ms", minPeriodMs)
      is Scheduled -> JSONObject()
        .put("mode", "scheduled")
        .put("next_from_now_ms", nextFromNowMs)
        .put("next_after_occurrence_ms", nextAfterOccurrenceMs ?: JSONObject.NULL)
    }
  }

  data class PlanInput(
    val family: String = FAMILY_CLOUD_DAV,
    val target: String,
    val binding: String,
    val existingPlan: WebDavPlan?,
    val existingRun: WebDavRun?,
    val isActiveLease: Boolean,
    val schedule: ScheduleSpec,
  )

  data class EnginePlanInput(
    val family: String,
    val target: String,
    val binding: String,
    val existingPlan: EnginePlan?,
    val existingRun: EngineRun?,
    val isActiveLease: Boolean,
    val schedule: ScheduleSpec,
  )

  data class SettledDestination(
    val target: String,
    val planToSave: WebDavPlan?,
    val expectedPlan: WebDavPlan?,
    val runToSave: WebDavRun?,
    val effectivePlan: WebDavPlan?,
  )

  data class SettledPlans(
    val destinations: List<SettledDestination>,
    val selectedTarget: String?,
    val selectedPlan: WebDavPlan?,
  )

  data class EngineSettledDestination(
    val target: String,
    val planToSave: EnginePlan?,
    val expectedPlan: EnginePlan?,
    val runToSave: EngineRun?,
    val effectivePlan: EnginePlan?,
  )

  data class EngineSettledPlans(
    val destinations: List<EngineSettledDestination>,
    val selectedTarget: String?,
    val selectedPlan: EnginePlan?,
  )

  sealed class LanPriorResult {
    object None : LanPriorResult()
    data class KnownCompleted(val jobId: String) : LanPriorResult()
    data class Unresolved(val jobId: String) : LanPriorResult()
  }

  sealed class LanTransferResult {
    object Transferred : LanTransferResult()
    data class NativeFailed(val nativeCode: Int, val hadWireAck: Boolean) : LanTransferResult()
  }

  data class LanPublishOutcome(
    val jobId: String,
    val reusedKnown: Boolean,
    val retriedOnce: Boolean,
  )

  class LanEngineFailure(val code: String, val jobId: String? = null, cause: Throwable? = null) :
    Exception(code, cause)

  class LanPublishHandlers(
    val checkContext: () -> Unit,
    val checkPrior: () -> LanPriorResult,
    val verifyRemoteCompleted: (String) -> Boolean,
    val validateSource: (String?) -> Unit,
    val recordVerification: (String, Boolean) -> Unit,
    val insertJob: () -> Unit,
    val openSession: () -> Unit,
    val closeSession: () -> Unit,
    val executeTransfer: () -> LanTransferResult,
    val completeJob: () -> Unit,
    val markIssue: (Int) -> Unit,
  )

  internal class Session(private var handle: Long) : AutoCloseable {
    fun nextAction(): JSONObject {
      val current = handle
      if (current <= 0L) throw FilesFailure("outcome_unknown")
      val bytes = SyncEngineJni.nextAction(current) ?: throw FilesFailure("outcome_unknown")
      return JSONObject(String(bytes, Charsets.UTF_8))
    }

    fun reportOutcome(commandId: Long, outcome: JSONObject) {
      val current = handle
      if (current <= 0L) throw FilesFailure("outcome_unknown")
      val envelope = JSONObject().put("command_id", commandId).put("outcome", outcome)
      val code = SyncEngineJni.reportOutcome(current, envelope.toString().toByteArray(Charsets.UTF_8))
      if (code != 0) throw FilesFailure("invalid_request")
    }

    override fun close() {
      val current = handle
      if (current > 0L) {
        handle = 0L
        SyncEngineJni.destroy(current)
      }
    }
  }

  fun openSession(config: JSONObject): Session {
    val handle = SyncEngineJni.create(config.toString().toByteArray(Charsets.UTF_8))
    if (handle <= 0L) throw FilesFailure("invalid_request")
    return Session(handle)
  }

  fun evalRaw(request: JSONObject): JSONObject {
    val bytes = SyncEngineJni.eval(request.toString().toByteArray(Charsets.UTF_8))
      ?: throw FilesFailure("outcome_unknown")
    val response = JSONObject(String(bytes, Charsets.UTF_8))
    if (!response.optBoolean("ok", false)) {
      throw FilesFailure(response.optString("error").ifEmpty { "outcome_unknown" })
    }
    return response
  }

  fun temporaryPath(relativePath: String, jobId: String): String =
    evalRaw(
      JSONObject()
        .put("op", "temporary_path")
        .put("relative_path", relativePath)
        .put("job_id", jobId),
    ).getString("value")

  fun conflictCopyPath(
    relativePath: String,
    sha256: String,
    nonce8: String,
    utcTimestamp: String = utcTimestampNow(),
  ): String =
    evalRaw(
      JSONObject()
        .put("op", "conflict_copy_path")
        .put("relative_path", relativePath)
        .put("utc_timestamp", utcTimestamp)
        .put("sha256", sha256)
        .put("nonce8", nonce8),
    ).getString("value")

  fun classifyError(code: String, family: String = FAMILY_CLOUD_DAV): ErrorClass {
    val obj = evalRaw(
      JSONObject()
        .put("op", "classify_error")
        .put("family", family)
        .put("code", code),
    ).getJSONObject("value")
    return ErrorClass(
      isAccessRetryable = obj.getBoolean("is_access_retryable"),
      isOsRetryable = obj.getBoolean("is_os_retryable"),
      isPause = obj.getBoolean("is_pause"),
      isFatalInPool = obj.getBoolean("is_fatal_in_pool"),
      recordsJobIssue = obj.getBoolean("records_job_issue"),
    )
  }

  fun evalRunFail(run: EngineRun, code: String, clock: EngineClock): EngineRun =
    engineRunFromJson(
      evalRaw(
        JSONObject()
          .put("op", "run_fail")
          .put("run", engineRunToJson(run))
          .put("code", code)
          .put("clock", engineClockToJson(clock)),
      ).getJSONObject("value"),
    )

  sealed class RetryState {
    object NotWaiting : RetryState()
    data class NotDue(val remainingMs: Long) : RetryState()
    data class Rearmed(val run: EngineRun) : RetryState()
    data class Ready(val run: EngineRun) : RetryState()
  }

  fun evalRunRetryState(run: EngineRun, clock: EngineClock): RetryState {
    val value = evalRaw(
      JSONObject()
        .put("op", "run_evaluate_retry")
        .put("run", engineRunToJson(run))
        .put("clock", engineClockToJson(clock)),
    ).getJSONObject("value")
    return when (value.getString("status")) {
      "not_waiting" -> RetryState.NotWaiting
      "not_due" -> RetryState.NotDue(value.getLong("remaining_ms"))
      "rearmed" -> RetryState.Rearmed(engineRunFromJson(value.getJSONObject("run")))
      "ready" -> RetryState.Ready(engineRunFromJson(value.getJSONObject("run")))
      else -> throw FilesFailure("outcome_unknown")
    }
  }

  fun evalRunEvaluateRetry(run: EngineRun, clock: EngineClock): EngineRun? =
    when (val state = evalRunRetryState(run, clock)) {
      RetryState.NotWaiting, is RetryState.NotDue -> null
      is RetryState.Rearmed -> state.run
      is RetryState.Ready -> state.run
    }

  fun evalRunFinish(run: EngineRun, countsMatch: Boolean, clock: EngineClock): EngineRun =
    engineRunFromJson(
      evalRaw(
        JSONObject()
          .put("op", "run_finish")
          .put("run", engineRunToJson(run))
          .put("counts_match", countsMatch)
          .put("clock", engineClockToJson(clock)),
      ).getJSONObject("value"),
    )

  fun evalRunResumeUserPause(run: EngineRun): EngineRun =
    engineRunFromJson(
      evalRaw(
        JSONObject()
          .put("op", "run_resume_user_pause")
          .put("run", engineRunToJson(run)),
      ).getJSONObject("value"),
    )

  fun evalSettlePlans(
    inputs: List<EnginePlanInput>,
    clock: EngineClock,
    clockChanged: Boolean,
  ): EngineSettledPlans {
    val arr = JSONArray()
    for (input in inputs) {
      arr.put(
        JSONObject()
          .put("family", input.family)
          .put("target", input.target)
          .put("binding", input.binding)
          .put("existing_plan", input.existingPlan?.let(::enginePlanToJson) ?: JSONObject.NULL)
          .put("existing_run", input.existingRun?.let(::engineRunToJson) ?: JSONObject.NULL)
          .put("is_active_lease", input.isActiveLease)
          .put("schedule", input.schedule.toJson()),
      )
    }
    val value = evalRaw(
      JSONObject()
        .put("op", "settle_plans")
        .put("inputs", arr)
        .put("clock", engineClockToJson(clock))
        .put("clock_changed", clockChanged),
    ).getJSONObject("value")
    val dests = value.getJSONArray("destinations")
    val settled = buildList {
      for (i in 0 until dests.length()) {
        val d = dests.getJSONObject(i)
        add(
          EngineSettledDestination(
            target = d.getString("target"),
            planToSave = if (d.isNull("plan_to_save")) null else enginePlanFromJson(d.getJSONObject("plan_to_save")),
            expectedPlan = if (d.isNull("expected_plan")) null else enginePlanFromJson(d.getJSONObject("expected_plan")),
            runToSave = if (d.isNull("run_to_save")) null else engineRunFromJson(d.getJSONObject("run_to_save")),
            effectivePlan = if (d.isNull("effective_plan")) null else enginePlanFromJson(d.getJSONObject("effective_plan")),
          ),
        )
      }
    }
    val selectedTarget = if (value.isNull("selected_target")) null else value.getString("selected_target")
    val selectedPlan = if (value.isNull("selected_plan")) null else enginePlanFromJson(value.getJSONObject("selected_plan"))
    return EngineSettledPlans(settled, selectedTarget, selectedPlan)
  }

  fun evalFinishPlan(
    plan: EnginePlan,
    result: EngineRun,
    clock: EngineClock,
    schedule: ScheduleSpec,
  ): EnginePlan =
    enginePlanFromJson(
      evalRaw(
        JSONObject()
          .put("op", "finish_plan")
          .put("plan", enginePlanToJson(plan))
          .put("result_run", engineRunToJson(result))
          .put("clock", engineClockToJson(clock))
          .put("schedule", schedule.toJson()),
      ).getJSONObject("value"),
    )

  fun evalDeferPlan(plan: EnginePlan, nowMs: Long, deferMs: Long): EnginePlan =
    enginePlanFromJson(
      evalRaw(
        JSONObject()
          .put("op", "defer_plan")
          .put("plan", enginePlanToJson(plan))
          .put("now_ms", nowMs)
          .put("defer_ms", deferMs),
      ).getJSONObject("value"),
    )

  fun runLanPublish(
    family: String,
    jobId: String,
    target: String,
    binding: String,
    reuseKnown: Boolean,
    alreadyInserted: Boolean,
    allowPreAckRetry: Boolean,
    hasOpenSession: Boolean,
    errorCode: (Throwable) -> String,
    handlers: LanPublishHandlers,
  ): LanPublishOutcome {
    val config = JSONObject()
      .put("session", "lan_session_publish")
      .put("family", family)
      .put("job_id", jobId)
      .put("target", target)
      .put("binding", binding)
      .put("reuse_known", reuseKnown)
      .put("already_inserted", alreadyInserted)
      .put("allow_pre_ack_retry", allowPreAckRetry)
      .put("has_open_session", hasOpenSession)
    var lastCause: Throwable? = null
    openSession(config).use { session ->
      while (true) {
        val step = session.nextAction()
        when (step.getString("status")) {
          "finished" -> {
            val res = step.getJSONObject("result")
            return LanPublishOutcome(
              jobId = res.getString("job_id"),
              reusedKnown = res.getBoolean("reused_known"),
              retriedOnce = res.getBoolean("retried_once"),
            )
          }
          "failed" -> {
            val code = step.getString("code")
            val failedJobId = if (step.isNull("job_id")) null else step.getString("job_id")
            throw LanEngineFailure(code, failedJobId, lastCause)
          }
          "command" -> {
            val commandId = step.getLong("command_id")
            val cmd = step.getJSONObject("command")
            val outcome = dispatchLanCommand(cmd, errorCode, handlers) { lastCause = it }
            session.reportOutcome(commandId, outcome)
          }
          else -> throw LanEngineFailure("outcome_unknown", jobId, lastCause)
        }
      }
    }
  }

  private fun dispatchLanCommand(
    cmd: JSONObject,
    errorCode: (Throwable) -> String,
    handlers: LanPublishHandlers,
    onCause: (Throwable) -> Unit,
  ): JSONObject = try {
    when (cmd.getString("type")) {
      "check_context" -> {
        handlers.checkContext()
        JSONObject().put("type", "ok")
      }
      "check_lan_prior_state" -> {
        val state = when (val prior = handlers.checkPrior()) {
          LanPriorResult.None -> JSONObject().put("kind", "none")
          is LanPriorResult.KnownCompleted ->
            JSONObject().put("kind", "known_completed").put("job_id", prior.jobId)
          is LanPriorResult.Unresolved ->
            JSONObject().put("kind", "unresolved").put("job_id", prior.jobId)
        }
        JSONObject().put("type", "lan_prior").put("state", state)
      }
      "verify_remote_completed" -> {
        val verified = handlers.verifyRemoteCompleted(cmd.getString("job_id"))
        JSONObject().put("type", "remote_verified")
          .put("status", if (verified) "verified" else "hash_mismatch")
      }
      "validate_source" -> {
        val priorId = if (cmd.isNull("job_id")) null else cmd.getString("job_id")
        handlers.validateSource(priorId)
        JSONObject().put("type", "ok")
      }
      "record_lan_verification" -> {
        handlers.recordVerification(cmd.getString("job_id"), cmd.getBoolean("mismatch"))
        JSONObject().put("type", "ok")
      }
      "insert_lan_job" -> {
        handlers.insertJob()
        JSONObject().put("type", "ok")
      }
      "open_lan_session" -> {
        handlers.openSession()
        JSONObject().put("type", "ok")
      }
      "close_lan_session" -> {
        handlers.closeSession()
        JSONObject().put("type", "ok")
      }
      "execute_lan_transfer" -> when (val transfer = handlers.executeTransfer()) {
        LanTransferResult.Transferred -> JSONObject().put("type", "lan_transferred")
        is LanTransferResult.NativeFailed -> JSONObject()
          .put("type", "lan_transfer_failed")
          .put("native_code", transfer.nativeCode)
          .put("had_wire_ack", transfer.hadWireAck)
      }
      "complete_lan_job" -> {
        handlers.completeJob()
        JSONObject().put("type", "ok")
      }
      "mark_lan_issue" -> {
        handlers.markIssue(cmd.getInt("native_code"))
        JSONObject().put("type", "ok")
      }
      else -> JSONObject().put("type", "failed").put("code", "invalid_request")
    }
  } catch (error: Throwable) {
    onCause(error)
    JSONObject().put("type", "failed").put("code", errorCode(error))
  }

  fun runFail(run: WebDavRun, code: String, clock: WebDavRun.Clock): WebDavRun =
    fromEngineWebDavRun(evalRunFail(toEngineWebDavRun(run), code, EngineClock(clock.now, clock.elapsed, clock.boot)))

  fun runEvaluateRetry(run: WebDavRun, clock: WebDavRun.Clock): WebDavRun? =
    evalRunEvaluateRetry(toEngineWebDavRun(run), EngineClock(clock.now, clock.elapsed, clock.boot))?.let(::fromEngineWebDavRun)

  fun runFinish(run: WebDavRun, countsMatch: Boolean, clock: WebDavRun.Clock): WebDavRun =
    fromEngineWebDavRun(evalRunFinish(toEngineWebDavRun(run), countsMatch, EngineClock(clock.now, clock.elapsed, clock.boot)))

  fun runResumeUserPause(run: WebDavRun): WebDavRun =
    fromEngineWebDavRun(evalRunResumeUserPause(toEngineWebDavRun(run)))

  fun settlePlans(
    inputs: List<PlanInput>,
    clock: WebDavRun.Clock,
    clockChanged: Boolean,
  ): SettledPlans {
    val settled = evalSettlePlans(
      inputs.map {
        EnginePlanInput(
          family = it.family,
          target = it.target,
          binding = it.binding,
          existingPlan = it.existingPlan?.let(::toEnginePlan),
          existingRun = it.existingRun?.let { r -> toEngineWebDavRun(r, it.family) },
          isActiveLease = it.isActiveLease,
          schedule = it.schedule,
        )
      },
      EngineClock(clock.now, clock.elapsed, clock.boot),
      clockChanged,
    )
    return SettledPlans(
      destinations = settled.destinations.map {
        SettledDestination(
          target = it.target,
          planToSave = it.planToSave?.let(::fromEnginePlan),
          expectedPlan = it.expectedPlan?.let(::fromEnginePlan),
          runToSave = it.runToSave?.let(::fromEngineWebDavRun),
          effectivePlan = it.effectivePlan?.let(::fromEnginePlan),
        )
      },
      selectedTarget = settled.selectedTarget,
      selectedPlan = settled.selectedPlan?.let(::fromEnginePlan),
    )
  }

  fun finishPlan(
    plan: WebDavPlan,
    result: WebDavRun,
    clock: WebDavRun.Clock,
    schedule: ScheduleSpec,
  ): WebDavPlan = fromEnginePlan(
    evalFinishPlan(toEnginePlan(plan), toEngineWebDavRun(result), EngineClock(clock.now, clock.elapsed, clock.boot), schedule),
  )

  fun deferPlan(plan: WebDavPlan, nowMs: Long, deferMs: Long): WebDavPlan =
    fromEnginePlan(evalDeferPlan(toEnginePlan(plan), nowMs, deferMs))

  fun shouldWriteRecoveryCatalog(outcomeError: String?, hasCatalogKeys: Boolean): Boolean =
    evalRaw(
      JSONObject()
        .put("op", "should_write_recovery_catalog")
        .put("outcome_error", outcomeError ?: JSONObject.NULL)
        .put("has_catalog_keys", hasCatalogKeys),
    ).getBoolean("value")

  private fun toEngineWebDavRun(run: WebDavRun, family: String = FAMILY_CLOUD_DAV) = EngineRun(
    run.id, family, run.target, run.binding, run.automatic, run.occurrence,
    run.phase, run.attempts, run.osAttempts, run.error, run.retryAt, run.retryElapsed, run.boot,
  )

  private fun fromEngineWebDavRun(run: EngineRun) = WebDavRun(
    run.id, run.target, run.binding, run.automatic, run.occurrence,
    run.phase, run.attempts, run.osAttempts, run.error, run.retryAt, run.retryElapsed, run.boot,
  )

  private fun toEnginePlan(plan: WebDavPlan) = EnginePlan(plan.target, plan.binding, plan.occurrence, plan.due, plan.run)
  private fun fromEnginePlan(plan: EnginePlan) = WebDavPlan(plan.target, plan.binding, plan.occurrence, plan.due, plan.run)

  fun uploadToJson(upload: WebDavUpload): JSONObject = JSONObject()
    .put("id", upload.id)
    .put("target", upload.target)
    .put("binding", upload.binding)
    .put("source", upload.source)
    .put("reference", upload.reference)
    .put("relative_path", upload.relativePath)
    .put("revision", upload.revision)
    .put("snapshot", upload.snapshot)
    .put("sha256", upload.sha256)
    .put("size", upload.size)
    .put("phase", upload.phase)
    .put("issue", upload.issue ?: JSONObject.NULL)
    .put("skipped", upload.skipped)
    .put("kind", upload.kind ?: JSONObject.NULL)
    .put("source_identity", upload.sourceIdentity ?: JSONObject.NULL)

  fun uploadFromJson(obj: JSONObject): WebDavUpload = WebDavUpload(
    id = obj.getString("id"),
    target = obj.getString("target"),
    binding = obj.getString("binding"),
    source = obj.getString("source"),
    reference = obj.getString("reference"),
    relativePath = obj.getString("relative_path"),
    revision = obj.getString("revision"),
    snapshot = obj.getString("snapshot"),
    sha256 = obj.getString("sha256"),
    size = obj.getLong("size"),
    phase = obj.getString("phase"),
    issue = if (obj.isNull("issue")) null else obj.getString("issue"),
    skipped = obj.getBoolean("skipped"),
    kind = if (obj.isNull("kind")) null else obj.getString("kind"),
    sourceIdentity = if (obj.isNull("source_identity")) null else obj.getString("source_identity"),
  )

  fun engineRunToJson(run: EngineRun): JSONObject = JSONObject()
    .put("id", run.id)
    .put("family", run.family)
    .put("target", run.target)
    .put("binding", run.binding)
    .put("automatic", run.automatic)
    .put("occurrence_ms", run.occurrence)
    .put("phase", run.phase)
    .put("attempts", run.attempts)
    .put("os_attempts", run.osAttempts)
    .put("error", run.error ?: JSONObject.NULL)
    .put("retry_at_ms", run.retryAt ?: JSONObject.NULL)
    .put("retry_uptime_ms", run.retryElapsed ?: JSONObject.NULL)
    .put("boot_id", run.boot ?: JSONObject.NULL)

  fun engineRunFromJson(obj: JSONObject): EngineRun = EngineRun(
    id = obj.getString("id"),
    family = obj.getString("family"),
    target = obj.getString("target"),
    binding = obj.getString("binding"),
    automatic = obj.getBoolean("automatic"),
    occurrence = obj.getLong("occurrence_ms"),
    phase = obj.getString("phase"),
    attempts = obj.getInt("attempts"),
    osAttempts = obj.getInt("os_attempts"),
    error = if (obj.isNull("error")) null else obj.getString("error"),
    retryAt = if (obj.isNull("retry_at_ms")) null else obj.getLong("retry_at_ms"),
    retryElapsed = if (obj.isNull("retry_uptime_ms")) null else obj.getLong("retry_uptime_ms"),
    boot = if (obj.isNull("boot_id")) null else obj.getString("boot_id"),
  )

  fun enginePlanToJson(plan: EnginePlan): JSONObject = JSONObject()
    .put("target", plan.target)
    .put("binding", plan.binding)
    .put("occurrence_ms", plan.occurrence)
    .put("due_ms", plan.due)
    .put("run_id", plan.run ?: JSONObject.NULL)

  fun enginePlanFromJson(obj: JSONObject): EnginePlan = EnginePlan(
    target = obj.getString("target"),
    binding = obj.getString("binding"),
    occurrence = obj.getLong("occurrence_ms"),
    due = obj.getLong("due_ms"),
    run = if (obj.isNull("run_id")) null else obj.getString("run_id"),
  )

  fun engineClockToJson(clock: EngineClock): JSONObject = JSONObject()
    .put("now_ms", clock.now)
    .put("uptime_ms", clock.elapsed)
    .put("boot_id", clock.boot ?: JSONObject.NULL)

  fun errorCode(error: Throwable): String = when {
    error is FilesFailure -> error.code
    error is android.database.sqlite.SQLiteException -> "storage_failure"
    error is SecurityException -> "source_permission_lost"
    error is Exception && isLocalStorageFull(error) -> "local_storage_full"
    else -> "outcome_unknown"
  }

  fun utcTimestampNow(): String {
    val clock = java.text.SimpleDateFormat("yyyyMMdd-HHmmss", java.util.Locale.ROOT).apply {
      timeZone = java.util.TimeZone.getTimeZone("UTC")
    }
    return clock.format(java.util.Date())
  }

  fun nonce8(): String = java.util.UUID.randomUUID().toString().replace("-", "").take(8)
}
