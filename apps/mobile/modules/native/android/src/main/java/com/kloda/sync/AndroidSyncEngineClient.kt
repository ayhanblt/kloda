package com.kloda.sync

import org.json.JSONArray
import org.json.JSONObject

/**
 * Thin JSON/session adapter over [SyncEngineJni] (ADR0030).
 * Zero state, zero credential custody, strict fail-closed decoding.
 */
internal object AndroidSyncEngineClient {
  const val FAMILY_CLOUD_DAV = "cloud_dav"

  data class ErrorClass(
    val isAccessRetryable: Boolean,
    val isOsRetryable: Boolean,
    val isPause: Boolean,
    val isFatalInPool: Boolean,
    val recordsJobIssue: Boolean,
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

  fun runFail(run: WebDavRun, code: String, clock: WebDavRun.Clock): WebDavRun {
    val value = evalRaw(
      JSONObject()
        .put("op", "run_fail")
        .put("run", runToJson(run))
        .put("code", code)
        .put("clock", clockToJson(clock)),
    ).getJSONObject("value")
    return runFromJson(value)
  }

  fun runEvaluateRetry(run: WebDavRun, clock: WebDavRun.Clock): WebDavRun? {
    val value = evalRaw(
      JSONObject()
        .put("op", "run_evaluate_retry")
        .put("run", runToJson(run))
        .put("clock", clockToJson(clock)),
    ).getJSONObject("value")
    return when (value.getString("status")) {
      "not_waiting", "not_due" -> null
      "rearmed", "ready" -> runFromJson(value.getJSONObject("run"))
      else -> throw FilesFailure("outcome_unknown")
    }
  }

  fun runFinish(run: WebDavRun, countsMatch: Boolean, clock: WebDavRun.Clock): WebDavRun {
    val value = evalRaw(
      JSONObject()
        .put("op", "run_finish")
        .put("run", runToJson(run))
        .put("counts_match", countsMatch)
        .put("clock", clockToJson(clock)),
    ).getJSONObject("value")
    return runFromJson(value)
  }

  fun runResumeUserPause(run: WebDavRun): WebDavRun {
    val value = evalRaw(
      JSONObject()
        .put("op", "run_resume_user_pause")
        .put("run", runToJson(run)),
    ).getJSONObject("value")
    return runFromJson(value)
  }

  fun settlePlans(
    inputs: List<PlanInput>,
    clock: WebDavRun.Clock,
    clockChanged: Boolean,
  ): SettledPlans {
    val arr = JSONArray()
    for (input in inputs) {
      arr.put(
        JSONObject()
          .put("family", input.family)
          .put("target", input.target)
          .put("binding", input.binding)
          .put("existing_plan", input.existingPlan?.let(::planToJson) ?: JSONObject.NULL)
          .put("existing_run", input.existingRun?.let(::runToJson) ?: JSONObject.NULL)
          .put("is_active_lease", input.isActiveLease)
          .put("schedule", input.schedule.toJson()),
      )
    }
    val value = evalRaw(
      JSONObject()
        .put("op", "settle_plans")
        .put("inputs", arr)
        .put("clock", clockToJson(clock))
        .put("clock_changed", clockChanged),
    ).getJSONObject("value")
    val dests = value.getJSONArray("destinations")
    val settled = buildList {
      for (i in 0 until dests.length()) {
        val d = dests.getJSONObject(i)
        add(
          SettledDestination(
            target = d.getString("target"),
            planToSave = if (d.isNull("plan_to_save")) null else planFromJson(d.getJSONObject("plan_to_save")),
            expectedPlan = if (d.isNull("expected_plan")) null else planFromJson(d.getJSONObject("expected_plan")),
            runToSave = if (d.isNull("run_to_save")) null else runFromJson(d.getJSONObject("run_to_save")),
            effectivePlan = if (d.isNull("effective_plan")) null else planFromJson(d.getJSONObject("effective_plan")),
          ),
        )
      }
    }
    val selectedTarget = if (value.isNull("selected_target")) null else value.getString("selected_target")
    val selectedPlan = if (value.isNull("selected_plan")) null else planFromJson(value.getJSONObject("selected_plan"))
    return SettledPlans(settled, selectedTarget, selectedPlan)
  }

  fun finishPlan(
    plan: WebDavPlan,
    result: WebDavRun,
    clock: WebDavRun.Clock,
    schedule: ScheduleSpec,
  ): WebDavPlan {
    val value = evalRaw(
      JSONObject()
        .put("op", "finish_plan")
        .put("plan", planToJson(plan))
        .put("result_run", runToJson(result))
        .put("clock", clockToJson(clock))
        .put("schedule", schedule.toJson()),
    ).getJSONObject("value")
    return planFromJson(value)
  }

  fun deferPlan(plan: WebDavPlan, nowMs: Long, deferMs: Long): WebDavPlan {
    val value = evalRaw(
      JSONObject()
        .put("op", "defer_plan")
        .put("plan", planToJson(plan))
        .put("now_ms", nowMs)
        .put("defer_ms", deferMs),
    ).getJSONObject("value")
    return planFromJson(value)
  }

  fun shouldWriteRecoveryCatalog(outcomeError: String?, hasCatalogKeys: Boolean): Boolean =
    evalRaw(
      JSONObject()
        .put("op", "should_write_recovery_catalog")
        .put("outcome_error", outcomeError ?: JSONObject.NULL)
        .put("has_catalog_keys", hasCatalogKeys),
    ).getBoolean("value")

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

  fun runToJson(run: WebDavRun, family: String = FAMILY_CLOUD_DAV): JSONObject = JSONObject()
    .put("id", run.id)
    .put("family", family)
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

  fun runFromJson(obj: JSONObject): WebDavRun = WebDavRun(
    id = obj.getString("id"),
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

  fun planToJson(plan: WebDavPlan): JSONObject = JSONObject()
    .put("target", plan.target)
    .put("binding", plan.binding)
    .put("occurrence_ms", plan.occurrence)
    .put("due_ms", plan.due)
    .put("run_id", plan.run ?: JSONObject.NULL)

  fun planFromJson(obj: JSONObject): WebDavPlan = WebDavPlan(
    target = obj.getString("target"),
    binding = obj.getString("binding"),
    occurrence = obj.getLong("occurrence_ms"),
    due = obj.getLong("due_ms"),
    run = if (obj.isNull("run_id")) null else obj.getString("run_id"),
  )

  fun clockToJson(clock: WebDavRun.Clock): JSONObject = JSONObject()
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
