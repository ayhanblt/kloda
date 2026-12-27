package com.kloda.sync

internal data class FilesRun(val id: String, val record: String, val rebackup: String?, val attempts: Int,
  val state: String, val retryAt: Long?, val error: String?, val retryElapsed: Long? = null, val retryBoot: Int? = null,
  val context: String? = null) {
  fun visibleFor(binding: String): Boolean = context == binding || error == "settings_changed"

  fun view(running: Boolean): Map<String, Any> = buildMap {
    put("id", id); put("recordId", record); put("attempts", attempts)
    put("state", if (!running && state in setOf("running", "retry_wait")) "paused" else state)
    retryAt?.let { put("retryAt", it.toString()) }
    error?.let { put("errorCode", it) }
  }


  fun waiting(elapsed: Long, boot: Int?): Boolean = retryAt != null &&
    (retryBoot != boot || retryElapsed == null || elapsed < retryElapsed)

  fun toEngineRun(): AndroidSyncEngineClient.EngineRun = AndroidSyncEngineClient.EngineRun(
    id = id,
    family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
    target = record,
    binding = context?.takeIf { it.isNotEmpty() } ?: "legacy",
    automatic = false,
    occurrence = 0L,
    phase = "running",
    attempts = attempts,
    osAttempts = 1,
    error = null,
    retryAt = null,
    retryElapsed = null,
    boot = null,
  )

  fun failed(code: String, wall: Long, elapsed: Long, boot: Int?): FilesRun {
    val cls = AndroidSyncEngineClient.classifyError(code, AndroidSyncEngineClient.FAMILY_PC_DESKTOP)
    if (!cls.isAccessRetryable) {
      return copy(state = "failed", error = code, retryAt = null, retryElapsed = null, retryBoot = null)
    }
    val next = AndroidSyncEngineClient.evalRunFail(
      toEngineRun(),
      code,
      AndroidSyncEngineClient.EngineClock(wall, elapsed, boot?.takeIf { it >= 0 }?.toString()),
    )
    return if (next.phase == "waiting") {
      copy(
        state = "retry_wait",
        error = next.error ?: code,
        retryAt = next.retryAt,
        retryElapsed = next.retryElapsed,
        retryBoot = next.boot?.toIntOrNull(),
      )
    } else {
      copy(
        state = "failed",
        error = next.error ?: code,
        retryAt = null,
        retryElapsed = null,
        retryBoot = null,
      )
    }
  }
}
