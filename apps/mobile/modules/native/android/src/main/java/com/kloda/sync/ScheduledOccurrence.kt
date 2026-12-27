package com.kloda.sync

internal data class ScheduledOccurrence(
  val id: String, val binding: String, val record: String, val occurrenceMs: Long,
  val osAttempts: Int = 1, val updated: Int = 0, val phase: String = "running",
  val retryAt: Long? = null, val retryElapsed: Long? = null, val retryBoot: Int? = null,
  val runId: String? = null, val error: String? = null
) {
  companion object { const val RETRY_MS = 300_000L }

  fun toEngineRun(): AndroidSyncEngineClient.EngineRun = AndroidSyncEngineClient.EngineRun(
    id = id,
    family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
    target = record,
    binding = binding,
    automatic = true,
    occurrence = occurrenceMs,
    phase = phase,
    attempts = 0,
    osAttempts = osAttempts,
    error = if (phase == "waiting") "os_interrupted" else error,
    retryAt = retryAt,
    retryElapsed = retryElapsed,
    boot = retryBoot?.takeIf { it >= 0 }?.toString(),
  )

  fun fromEngine(
    engine: AndroidSyncEngineClient.EngineRun,
    updated: Int = 0,
    errorOverride: String? = engine.error,
  ): ScheduledOccurrence = copy(
    osAttempts = engine.osAttempts,
    updated = updated,
    phase = engine.phase,
    retryAt = engine.retryAt,
    retryElapsed = engine.retryElapsed,
    retryBoot = engine.boot?.toIntOrNull(),
    error = errorOverride,
  )

  fun evaluateRetry(wall: Long, elapsed: Long, boot: Int?): AndroidSyncEngineClient.RetryState =
    AndroidSyncEngineClient.evalRunRetryState(
      toEngineRun(),
      AndroidSyncEngineClient.EngineClock(wall, elapsed, boot?.takeIf { it >= 0 }?.toString()),
    )

  // Wall time is a display/dispatch hint; same-boot monotonic time controls retry eligibility.
  fun due(elapsed: Long, boot: Int?): Boolean {
    if (phase != "waiting") return false
    val wall = retryAt ?: return false
    return evaluateRetry(wall, elapsed, boot) is AndroidSyncEngineClient.RetryState.Ready
  }

  fun stopped(wall: Long, elapsed: Long, boot: Int?, userPause: Boolean, code: String?): ScheduledOccurrence {
    if (phase != "running") return this
    val engineCode = if (userPause) "paused" else "os_interrupted"
    val next = AndroidSyncEngineClient.evalRunFail(
      toEngineRun(),
      engineCode,
      AndroidSyncEngineClient.EngineClock(wall, elapsed, boot?.takeIf { it >= 0 }?.toString()),
    )
    val errorOverride = when {
      next.phase == "waiting" -> "os_interrupted"
      next.error == "retry_clock_unavailable" -> "retry_clock_unavailable"
      else -> code ?: next.error
    }
    return fromEngine(next, updated = 0, errorOverride = errorOverride)
  }

  fun waiting(wall: Long, elapsed: Long, boot: Int, code: String?): ScheduledOccurrence = copy(
    phase = "waiting", retryAt = Math.addExact(wall, RETRY_MS),
    retryElapsed = Math.addExact(elapsed, RETRY_MS), retryBoot = boot, error = code)

  fun claimed(): ScheduledOccurrence = copy(osAttempts = osAttempts + 1, phase = "running",
    retryAt = null, retryElapsed = null, retryBoot = null, error = null)

  fun resumed(): ScheduledOccurrence {
    val next = AndroidSyncEngineClient.evalRunResumeUserPause(toEngineRun())
    return fromEngine(next, updated = 0, errorOverride = null)
  }

  fun finished(
    verifiedComplete: Boolean,
    wall: Long,
    elapsed: Long,
    boot: Int?,
    error: String?,
  ): ScheduledOccurrence {
    val ok = verifiedComplete && error == null
    val clock = AndroidSyncEngineClient.EngineClock(wall, elapsed, boot?.takeIf { it >= 0 }?.toString())
    val next = AndroidSyncEngineClient.evalRunFinish(toEngineRun(), countsMatch = ok, clock = clock)
    return fromEngine(next, updated = if (ok) 1 else 0, errorOverride = if (ok) null else error)
  }
}
