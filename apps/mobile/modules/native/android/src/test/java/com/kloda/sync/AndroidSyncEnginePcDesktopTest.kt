package com.kloda.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class AndroidSyncEnginePcDesktopTest {
  private val recordId = "cccccccccccccccccccccA"
  private val binding = "bind-pc-1"

  private fun occurrence(
    id: String = "occ-1",
    osAttempts: Int = 1,
    phase: String = "running",
    retryAt: Long? = null,
    retryElapsed: Long? = null,
    retryBoot: Int? = null,
    error: String? = null,
  ) = ScheduledOccurrence(
    id = id,
    binding = binding,
    record = recordId,
    occurrenceMs = 1_000L,
    osAttempts = osAttempts,
    updated = 0,
    phase = phase,
    retryAt = retryAt,
    retryElapsed = retryElapsed,
    retryBoot = retryBoot,
    error = error,
  )

  @Test
  fun scheduledOccurrenceUsesEngine300sRetryRearmExhaustionPauseResumeAndFinish() {
    assertEquals(300_000L, ScheduledOccurrence.RETRY_MS)

    val occ = occurrence()
    val waiting = occ.stopped(1_000L, 100L, 1, userPause = false, code = null)
    assertEquals("waiting", waiting.phase)
    assertEquals("os_interrupted", waiting.error)
    assertEquals(301_000L, waiting.retryAt)
    assertEquals(300_100L, waiting.retryElapsed)
    assertEquals(1, waiting.retryBoot)

    assertFalse(waiting.due(300_099L, 1))
    assertTrue(waiting.due(300_100L, 1))

    // Legacy waiting row with null error still evaluates cleanly via toEngineRun()
    val legacyWaiting = waiting.copy(error = null)
    val notDue = legacyWaiting.evaluateRetry(2_000L, 200L, 1)
    assertTrue(notDue is AndroidSyncEngineClient.RetryState.NotDue)
    assertEquals(299_900L, (notDue as AndroidSyncEngineClient.RetryState.NotDue).remainingMs)

    // Reboot rearms without incrementing osAttempts
    val rebooted = waiting.evaluateRetry(1_000_000L, 10L, 2)
    assertTrue(rebooted is AndroidSyncEngineClient.RetryState.Rearmed)
    val rearmed = waiting.fromEngine((rebooted as AndroidSyncEngineClient.RetryState.Rearmed).run)
    assertEquals("waiting", rearmed.phase)
    assertEquals(1, rearmed.osAttempts)
    assertEquals(2, rearmed.retryBoot)
    assertEquals(300_010L, rearmed.retryElapsed)

    // Ready advances osAttempts
    val readyState = rearmed.evaluateRetry(1_300_000L, 300_010L, 2)
    assertTrue(readyState is AndroidSyncEngineClient.RetryState.Ready)
    val ready = rearmed.fromEngine((readyState as AndroidSyncEngineClient.RetryState.Ready).run, errorOverride = null)
    assertEquals("running", ready.phase)
    assertEquals(2, ready.osAttempts)
    assertNull(ready.error)

    // Missing boot exhausts with retry_clock_unavailable
    val noBoot = occ.stopped(1_000L, 100L, null, userPause = false, code = null)
    assertEquals("exhausted", noBoot.phase)
    assertEquals("retry_clock_unavailable", noBoot.error)

    // Rollback rearms without incrementing osAttempts
    val rolledBack = waiting.evaluateRetry(50_000L, 50L, 1)
    assertTrue(rolledBack is AndroidSyncEngineClient.RetryState.Rearmed)
    val rbRun = (rolledBack as AndroidSyncEngineClient.RetryState.Rearmed).run
    assertEquals("waiting", rbRun.phase)
    assertEquals(1, rbRun.osAttempts)
    assertEquals(300_050L, rbRun.retryElapsed)

    // Waiting with missing boot exhausts with retry_clock_unavailable
    val waitingNoBoot = waiting.evaluateRetry(500_000L, 500_000L, null)
    assertTrue(waitingNoBoot is AndroidSyncEngineClient.RetryState.Rearmed)
    val wnbRun = (waitingNoBoot as AndroidSyncEngineClient.RetryState.Rearmed).run
    assertEquals("exhausted", wnbRun.phase)
    assertEquals("retry_clock_unavailable", wnbRun.error)

    // stopped() when phase != "running" is a no-op
    assertEquals(waiting, waiting.stopped(500_000L, 500_000L, 1, userPause = true, code = "paused"))

    // Overflow protection fails closed with retry_clock_unavailable
    try {
      occ.stopped(Long.MAX_VALUE, 100L, 1, userPause = false, code = null)
      fail("expected retry_clock_unavailable on overflow")
    } catch (e: FilesFailure) {
      assertEquals("retry_clock_unavailable", e.code)
    }

    // Attempt cap at 5 exhausts both on stopped() and on evaluateRetry()
    val capStop = occ.copy(osAttempts = 5).stopped(1_000L, 100L, 1, userPause = false, code = "os_interrupted")
    assertEquals("exhausted", capStop.phase)
    assertEquals("os_interrupted", capStop.error)

    val capWait = occurrence(
      osAttempts = 5,
      phase = "waiting",
      retryAt = 301_000L,
      retryElapsed = 300_100L,
      retryBoot = 1,
      error = "os_interrupted",
    )
    val capEval = capWait.evaluateRetry(301_000L, 300_100L, 1)
    assertTrue(capEval is AndroidSyncEngineClient.RetryState.Rearmed)
    assertEquals("exhausted", (capEval as AndroidSyncEngineClient.RetryState.Rearmed).run.phase)

    // User pause & resume; settings_changed cannot resume
    val paused = occ.stopped(1_000L, 100L, 1, userPause = true, code = "paused")
    assertEquals("paused", paused.phase)
    val resumed = paused.resumed()
    assertEquals("running", resumed.phase)
    assertNull(resumed.error)

    try {
      occurrence(phase = "paused", error = "settings_changed").resumed()
      fail("expected paused error for settings_changed")
    } catch (e: FilesFailure) {
      assertEquals("paused", e.code)
    }

    // Finish semantics: verified ok -> finished/updated=1; failure -> exhausted/updated=0 preserving errorOverride
    val ok = occ.finished(verifiedComplete = true, wall = 2_000L, elapsed = 200L, boot = 1, error = null)
    assertEquals("finished", ok.phase)
    assertEquals(1, ok.updated)
    assertNull(ok.error)

    val failKeepNull = occ.finished(verifiedComplete = false, wall = 2_000L, elapsed = 200L, boot = 1, error = null)
    assertEquals("exhausted", failKeepNull.phase)
    assertEquals(0, failKeepNull.updated)
    assertNull(failKeepNull.error)

    val failCode = occ.finished(verifiedComplete = false, wall = 2_000L, elapsed = 200L, boot = 1, error = "denied")
    assertEquals("exhausted", failCode.phase)
    assertEquals(0, failCode.updated)
    assertEquals("denied", failCode.error)
  }

  @Test
  fun filesRunAndPcDesktopClassifyErrorUseCommonEngine() {
    val run = FilesRun(
      id = "files-run-1",
      record = recordId,
      rebackup = null,
      attempts = 1,
      state = "running",
      retryAt = null,
      error = null,
      context = null,
    )

    for (code in listOf("lan_unavailable", "remote_unavailable", "connection_closed")) {
      val transient = run.failed(code, 10_000L, 500L, 1)
      assertEquals("retry_wait", transient.state)
      assertEquals(code, transient.error)
      assertEquals(70_000L, transient.retryAt)
      assertEquals(60_500L, transient.retryElapsed)
      assertEquals(1, transient.retryBoot)
    }

    // outcome_unknown MUST NOT retry (matches AndroidFilesRunChecks)
    val unknown = run.failed("outcome_unknown", 10_000L, 500L, 1)
    assertEquals("failed", unknown.state)
    assertEquals("outcome_unknown", unknown.error)
    assertNull(unknown.retryAt)

    val noBoot = run.failed("remote_unavailable", 10_000L, 500L, null)
    assertEquals("failed", noBoot.state)
    assertEquals("retry_clock_unavailable", noBoot.error)

    val capped = run.copy(attempts = 5).failed("connection_closed", 10_000L, 500L, 1)
    assertEquals("failed", capped.state)
    assertEquals("connection_closed", capped.error)
    assertNull(capped.retryAt)

    val nonRetry = run.failed("denied", 10_000L, 500L, 1)
    assertEquals("failed", nonRetry.state)
    assertEquals("denied", nonRetry.error)

    assertTrue(AndroidSyncEngineClient.classifyError("paused", AndroidSyncEngineClient.FAMILY_PC_DESKTOP).isPause)
    assertFalse(AndroidSyncEngineClient.classifyError("paused", AndroidSyncEngineClient.FAMILY_CLOUD_DAV).isPause)
    for (code in listOf(
      "source_changed", "source_permission_lost", "snapshot_unavailable", "denied", "revoked",
      "hash_mismatch", "backup_scope_changed", "backup_path_rejected", "invalid_request", "conflict", "not_found",
    )) {
      assertTrue(
        "expected recordsJobIssue for $code",
        AndroidSyncEngineClient.classifyError(code, AndroidSyncEngineClient.FAMILY_PC_DESKTOP).recordsJobIssue,
      )
    }
    for (code in listOf(
      "connection_closed", "lan_unavailable", "remote_unavailable", "os_interrupted",
      "paused", "cancelled", "settings_changed", "storage_failure", "local_storage_full", "queue_unavailable", "outcome_unknown",
    )) {
      assertFalse(
        "expected !recordsJobIssue for $code",
        AndroidSyncEngineClient.classifyError(code, AndroidSyncEngineClient.FAMILY_PC_DESKTOP).recordsJobIssue,
      )
    }
  }

  @Test
  fun settleAndFinishPlanEnforce22CharRecordIdAndPcDesktopRules() {
    val clock = AndroidSyncEngineClient.EngineClock(10_000L, 10_000L, "boot-1")
    val plan = AndroidSyncEngineClient.EnginePlan(recordId, binding, 1_000L, 1_000L, "occ-1")
    val pausedRun = occurrence(phase = "paused", error = "paused").toEngineRun()

    val pausedSettled = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
          target = recordId,
          binding = binding,
          existingPlan = plan,
          existingRun = pausedRun,
          isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock,
      clockChanged = false,
    )
    assertNull(pausedSettled.destinations.single().planToSave)
    assertEquals("occ-1", pausedSettled.selectedPlan?.run)

    val finished = AndroidSyncEngineClient.evalFinishPlan(
      plan,
      occurrence().finished(true, 10_000L, 10_000L, 1, null).toEngineRun(),
      clock,
      AndroidSyncEngineClient.ScheduleSpec.Live(1L),
    )
    assertNull(finished.run)
    assertEquals(10_001L, finished.due)

    // Paused(settings_changed) advances plan
    val settingsOut = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
          target = recordId,
          binding = binding,
          existingPlan = plan,
          existingRun = occurrence(phase = "paused", error = "settings_changed").toEngineRun(),
          isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock,
      clockChanged = false,
    )
    assertNull(settingsOut.destinations.single().planToSave?.run)
    assertEquals(910_000L, settingsOut.destinations.single().planToSave?.due)

    // Dangling running -> waiting(+300_000)
    val danglingOut = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
          target = recordId,
          binding = binding,
          existingPlan = plan,
          existingRun = occurrence().toEngineRun(),
          isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock,
      clockChanged = false,
    )
    assertEquals("waiting", danglingOut.destinations.single().runToSave?.phase)
    assertEquals(310_000L, danglingOut.destinations.single().planToSave?.due)

    // Waiting due -> runToSave == null, plan due = now
    val waitingRun = occurrence().stopped(10_000L, 10_000L, 1, userPause = false, code = null).toEngineRun()
    val dueOut = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
          target = recordId,
          binding = binding,
          existingPlan = plan,
          existingRun = waitingRun,
          isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      AndroidSyncEngineClient.EngineClock(400_000L, 400_000L, "1"),
      clockChanged = false,
    )
    assertNull(dueOut.destinations.single().runToSave)
    assertEquals(400_000L, dueOut.destinations.single().planToSave?.due)

    // Waiting reboot -> rearmed run + updated due
    val rebootOut = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
          target = recordId,
          binding = binding,
          existingPlan = plan,
          existingRun = waitingRun,
          isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      AndroidSyncEngineClient.EngineClock(400_000L, 1_000L, "2"),
      clockChanged = false,
    )
    assertEquals("2", rebootOut.destinations.single().runToSave?.boot)
    assertEquals(700_000L, rebootOut.destinations.single().planToSave?.due)

    // Waiting missing boot -> exhausted + advance
    val noBootOut = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
          target = recordId,
          binding = binding,
          existingPlan = plan,
          existingRun = waitingRun,
          isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      AndroidSyncEngineClient.EngineClock(400_000L, 400_000L, null),
      clockChanged = false,
    )
    assertEquals("exhausted", noBootOut.destinations.single().runToSave?.phase)
    assertNull(noBootOut.destinations.single().planToSave?.run)

    // clockChanged = true re-plans future unassigned plan
    val futurePlan = AndroidSyncEngineClient.EnginePlan(recordId, binding, 500_000L, 500_000L, null)
    val clockChangedOut = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
          target = recordId,
          binding = binding,
          existingPlan = futurePlan,
          existingRun = null,
          isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Scheduled(120_000L, null),
        ),
      ),
      clock,
      clockChanged = true,
    )
    assertEquals(120_000L, clockChangedOut.selectedPlan?.due)

    // 43-char target rejected for PcDesktop
    try {
      AndroidSyncEngineClient.evalSettlePlans(
        listOf(
          AndroidSyncEngineClient.EnginePlanInput(
            family = AndroidSyncEngineClient.FAMILY_PC_DESKTOP,
            target = "A".repeat(43),
            binding = binding,
            existingPlan = null,
            existingRun = null,
            isActiveLease = false,
            schedule = AndroidSyncEngineClient.ScheduleSpec.Live(1L),
          ),
        ),
        clock,
        clockChanged = false,
      )
      fail("expected outcome_unknown for 43-char PcDesktop target")
    } catch (e: FilesFailure) {
      assertEquals("outcome_unknown", e.code)
    }
  }
}
