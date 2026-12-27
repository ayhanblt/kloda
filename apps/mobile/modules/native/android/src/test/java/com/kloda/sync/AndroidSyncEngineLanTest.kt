package com.kloda.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.util.UUID

class AndroidSyncEngineLanTest {
  private val targetA = "A".repeat(43)
  private val binding = "bind-lan-1"
  private val sha = "A".repeat(42) + "A"

  private fun uuid(): String = UUID.randomUUID().toString()

  private fun runLan(
    family: String,
    jobId: String = uuid(),
    reuseKnown: Boolean = false,
    alreadyInserted: Boolean = false,
    allowPreAckRetry: Boolean = false,
    hasOpenSession: Boolean = false,
    events: MutableList<String> = mutableListOf(),
    onCheckPrior: () -> AndroidSyncEngineClient.LanPriorResult = { AndroidSyncEngineClient.LanPriorResult.None },
    onVerifyRemote: (String) -> Boolean = { true },
    onValidateSource: (String?) -> Unit = {},
    onRecordVerification: (String, Boolean) -> Unit = { _, _ -> },
    onInsert: () -> Unit = {},
    onOpen: () -> Unit = {},
    onTransfer: (Int) -> AndroidSyncEngineClient.LanTransferResult = { AndroidSyncEngineClient.LanTransferResult.Transferred },
    onComplete: () -> Unit = {},
    onMarkIssue: (Int) -> Unit = {},
  ): AndroidSyncEngineClient.LanPublishOutcome {
    var transferAttempt = 0
    return AndroidSyncEngineClient.runLanPublish(
      family = family,
      jobId = jobId,
      target = targetA,
      binding = binding,
      reuseKnown = reuseKnown,
      alreadyInserted = alreadyInserted,
      allowPreAckRetry = allowPreAckRetry,
      hasOpenSession = hasOpenSession,
      errorCode = { (it as? FilesFailure)?.code ?: "outcome_unknown" },
      handlers = AndroidSyncEngineClient.LanPublishHandlers(
        checkContext = { events.add("check") },
        checkPrior = { events.add("prior"); onCheckPrior() },
        verifyRemoteCompleted = { id -> events.add("verify:$id"); onVerifyRemote(id) },
        validateSource = { id -> events.add("validate:${id ?: "none"}"); onValidateSource(id) },
        recordVerification = { id, mismatch -> events.add("record:$id:$mismatch"); onRecordVerification(id, mismatch) },
        insertJob = { events.add("insert"); onInsert() },
        openSession = { events.add("open"); onOpen() },
        closeSession = { events.add("close") },
        executeTransfer = {
          transferAttempt += 1
          events.add("transfer:$transferAttempt")
          onTransfer(transferAttempt)
        },
        completeJob = { events.add("complete"); onComplete() },
        markIssue = { code -> events.add("mark:$code"); onMarkIssue(code) },
      ),
    )
  }

  @Test
  fun coldOpenRunsBeforeInsertAndOfflineSkipsInsertAndMark() {
    for (family in listOf(
      AndroidSyncEngineClient.FAMILY_LAN_SFTP,
      AndroidSyncEngineClient.FAMILY_LAN_SMB,
      AndroidSyncEngineClient.FAMILY_LAN_FTPS,
    )) {
      val events = mutableListOf<String>()
      try {
        runLan(
          family = family,
          hasOpenSession = false,
          events = events,
          onOpen = { throw FilesFailure("lan_unavailable") },
        )
        fail("expected lan_unavailable for $family")
      } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
        assertEquals("lan_unavailable", e.code)
      }
      assertEquals(listOf("check", "open"), events)

      val okEvents = mutableListOf<String>()
      val outcome = runLan(family = family, hasOpenSession = false, events = okEvents)
      assertFalse(outcome.reusedKnown)
      assertFalse(outcome.retriedOnce)
      assertEquals(listOf("check", "open", "insert", "transfer:1", "complete"), okEvents)
    }
  }

  @Test
  fun preAckRetryOnceRespectsProtocolCodes() {
    val cases = listOf(
      Triple(AndroidSyncEngineClient.FAMILY_LAN_SFTP, 8, 3),
      Triple(AndroidSyncEngineClient.FAMILY_LAN_SMB, 3, 8),
      Triple(AndroidSyncEngineClient.FAMILY_LAN_FTPS, 8, 3),
    )
    for ((family, retryCode, nonRetryCode) in cases) {
      // Retry once succeeds without second insert
      val retryOk = mutableListOf<String>()
      val outcome = runLan(
        family = family,
        allowPreAckRetry = true,
        hasOpenSession = true,
        events = retryOk,
        onTransfer = { attempt ->
          if (attempt == 1) AndroidSyncEngineClient.LanTransferResult.NativeFailed(retryCode, false)
          else AndroidSyncEngineClient.LanTransferResult.Transferred
        },
      )
      assertTrue(outcome.retriedOnce)
      assertEquals(
        listOf("check", "insert", "transfer:1", "close", "open", "transfer:2", "complete"),
        retryOk,
      )

      // Second failure closes then marks issue without a third attempt
      val retryTwice = mutableListOf<String>()
      try {
        runLan(
          family = family,
          allowPreAckRetry = true,
          hasOpenSession = true,
          events = retryTwice,
          onTransfer = { AndroidSyncEngineClient.LanTransferResult.NativeFailed(retryCode, false) },
        )
        fail("expected native_$retryCode for $family")
      } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
        assertEquals("native_$retryCode", e.code)
      }
      assertEquals(
        listOf("check", "insert", "transfer:1", "close", "open", "transfer:2", "close", "mark:$retryCode"),
        retryTwice,
      )

      // Cross-family code does NOT retry
      val wrongCode = mutableListOf<String>()
      try {
        runLan(
          family = family,
          allowPreAckRetry = true,
          hasOpenSession = true,
          events = wrongCode,
          onTransfer = { AndroidSyncEngineClient.LanTransferResult.NativeFailed(nonRetryCode, false) },
        )
        fail("expected native_$nonRetryCode for $family")
      } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
        assertEquals("native_$nonRetryCode", e.code)
      }
      assertEquals(listOf("check", "insert", "transfer:1", "close", "mark:$nonRetryCode"), wrongCode)

      // Post-ACK failure does NOT retry
      val postAck = mutableListOf<String>()
      try {
        runLan(
          family = family,
          allowPreAckRetry = true,
          hasOpenSession = true,
          events = postAck,
          onTransfer = { AndroidSyncEngineClient.LanTransferResult.NativeFailed(retryCode, true) },
        )
        fail("expected native_$retryCode post-ACK for $family")
      } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
        assertEquals("native_$retryCode", e.code)
      }
      assertEquals(listOf("check", "insert", "transfer:1", "close", "mark:$retryCode"), postAck)
    }
  }

  @Test
  fun reopenCompleteAndCoalesceFirstIssueSemantics() {
    // Reopen failure after insert marks transport code and preserves original error code
    val reopenEvents = mutableListOf<String>()
    var openCount = 0
    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_SMB,
        allowPreAckRetry = true,
        hasOpenSession = true,
        events = reopenEvents,
        onOpen = {
          openCount += 1
          throw FilesFailure("lan_unavailable")
        },
        onTransfer = { AndroidSyncEngineClient.LanTransferResult.NativeFailed(3, false) },
      )
      fail("expected lan_unavailable")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("lan_unavailable", e.code)
    }
    assertEquals(1, openCount)
    assertEquals(listOf("check", "insert", "transfer:1", "close", "open", "mark:3"), reopenEvents)

    // Complete failure closes session then marks native_4
    val completeEvents = mutableListOf<String>()
    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_FTPS,
        hasOpenSession = true,
        events = completeEvents,
        onComplete = { throw FilesFailure("context_changed") },
      )
      fail("expected context_changed")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("context_changed", e.code)
    }
    assertEquals(listOf("check", "insert", "transfer:1", "complete", "close", "mark:4"), completeEvents)

    // Simulating COALESCE(issue, ?): dup() marks native_2 before engine calls markIssue(8)
    var storedIssue: String? = null
    val markCoalesce = { code: Int -> if (storedIssue == null) storedIssue = "native_$code" }
    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_SFTP,
        hasOpenSession = true,
        onTransfer = {
          markCoalesce(2)
          throw FilesFailure("snapshot_io_failed")
        },
        onMarkIssue = markCoalesce,
      )
      fail("expected snapshot_io_failed")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("snapshot_io_failed", e.code)
    }
    assertEquals("native_2", storedIssue)
  }

  @Test
  fun knownCompletedMismatchDownloadErrorAndUnresolvedReturnPriorId() {
    val priorId = uuid()
    val newId = uuid()

    val okEvents = mutableListOf<String>()
    val ok = runLan(
      family = AndroidSyncEngineClient.FAMILY_LAN_SFTP,
      jobId = newId,
      reuseKnown = true,
      hasOpenSession = true,
      events = okEvents,
      onCheckPrior = { AndroidSyncEngineClient.LanPriorResult.KnownCompleted(priorId) },
    )
    assertTrue(ok.reusedKnown)
    assertEquals(priorId, ok.jobId)
    assertEquals(listOf("check", "prior", "verify:$priorId", "validate:$priorId", "check", "record:$priorId:false"), okEvents)

    val mismatchEvents = mutableListOf<String>()
    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_SMB,
        jobId = newId,
        reuseKnown = true,
        events = mismatchEvents,
        onCheckPrior = { AndroidSyncEngineClient.LanPriorResult.KnownCompleted(priorId) },
        onVerifyRemote = { false },
      )
      fail("expected native_7")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("native_7", e.code)
      assertEquals(priorId, e.jobId)
    }
    assertEquals(listOf("check", "prior", "verify:$priorId", "record:$priorId:true"), mismatchEvents)

    // RecordMismatch DB failure propagates original error code with priorId
    val mismatchDbFailEvents = mutableListOf<String>()
    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_SMB,
        jobId = newId,
        reuseKnown = true,
        events = mismatchDbFailEvents,
        onCheckPrior = { AndroidSyncEngineClient.LanPriorResult.KnownCompleted(priorId) },
        onVerifyRemote = { false },
        onRecordVerification = { _, _ -> throw FilesFailure("storage_failure") },
      )
      fail("expected storage_failure")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("storage_failure", e.code)
      assertEquals(priorId, e.jobId)
    }
    assertEquals(listOf("check", "prior", "verify:$priorId", "record:$priorId:true"), mismatchDbFailEvents)

    // InsertLanJob failure with open session closes session without markIssue
    val insertFailEvents = mutableListOf<String>()
    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_FTPS,
        jobId = newId,
        hasOpenSession = true,
        events = insertFailEvents,
        onInsert = { throw FilesFailure("storage_failure") },
      )
      fail("expected storage_failure")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("storage_failure", e.code)
      assertEquals(newId, e.jobId)
    }
    assertEquals(listOf("check", "insert", "close"), insertFailEvents)

    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_FTPS,
        jobId = newId,
        reuseKnown = true,
        onCheckPrior = { AndroidSyncEngineClient.LanPriorResult.KnownCompleted(priorId) },
        onVerifyRemote = { throw FilesFailure("lan_unavailable") },
      )
      fail("expected lan_unavailable")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("lan_unavailable", e.code)
      assertEquals(priorId, e.jobId)
    }

    try {
      runLan(
        family = AndroidSyncEngineClient.FAMILY_LAN_SFTP,
        jobId = newId,
        reuseKnown = true,
        onCheckPrior = { AndroidSyncEngineClient.LanPriorResult.Unresolved(priorId) },
      )
      fail("expected review_required")
    } catch (e: AndroidSyncEngineClient.LanEngineFailure) {
      assertEquals("review_required", e.code)
      assertEquals(priorId, e.jobId)
    }
  }

  @Test
  fun lanRunsPlansConflictPathsCatalogAndBackupSince() {
    val sftpClock = SftpRun.Clock(10_000L, 10_000L, "boot-1")
    val sftp = SftpRun(uuid(), targetA, binding, automatic = true, occurrence = 10_000L)
    val sftpWaiting = sftp.failed("lan_unavailable", sftpClock)
    assertEquals("waiting", sftpWaiting.phase)
    assertNull(sftpWaiting.retried(sftpClock))
    val sftpRearmed = sftpWaiting.retried(SftpRun.Clock(20_000L, 1_000L, "boot-2"))!!
    assertEquals("waiting", sftpRearmed.phase)
    assertEquals(1, sftpRearmed.attempts)
    val sftpReady = sftpRearmed.retried(SftpRun.Clock(80_000L, 61_000L, "boot-2"))!!
    assertEquals("running", sftpReady.phase)
    assertEquals(2, sftpReady.attempts)
    assertEquals("finished", sftpReady.finished(true, sftpClock).phase)
    assertEquals("needs_attention", sftpReady.finished(false, sftpClock).phase)
    assertEquals("running", sftp.failed("user_pause", sftpClock).resumedFromUserPause().phase)

    val smbClock = SmbRun.Clock(10_000L, 10_000L, "boot-1")
    val smb = SmbRun(uuid(), targetA, binding, automatic = true, occurrence = 10_000L)
    assertEquals("exhausted", smb.copy(attempts = 5).failed("lan_unavailable", smbClock).phase)

    val ftpsClock = FtpsRun.Clock(10_000L, 10_000L, "boot-1")
    val ftps = FtpsRun(uuid(), targetA, binding, automatic = true, occurrence = 10_000L)
    assertEquals("waiting", ftps.failed("os_interrupted", ftpsClock).phase)
    assertEquals("exhausted", ftps.copy(osAttempts = 5).failed("os_interrupted", ftpsClock).phase)

    val settled = AndroidSyncEngineClient.evalSettlePlans(
      listOf(
        AndroidSyncEngineClient.EnginePlanInput(
          family = AndroidSyncEngineClient.FAMILY_LAN_SFTP,
          target = targetA,
          binding = binding,
          existingPlan = AndroidSyncEngineClient.EnginePlan(targetA, binding, 10_000L, 10_000L, sftp.id),
          existingRun = sftp.toEngineRun(),
          isActiveLease = true,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      sftpClock.toEngineClock(),
      clockChanged = false,
    )
    assertNull(settled.destinations.single().effectivePlan)
    assertNull(settled.selectedPlan)

    val deferred = AndroidSyncEngineClient.evalDeferPlan(
      AndroidSyncEngineClient.EnginePlan(targetA, binding, 10_000L, 10_000L, null),
      nowMs = 10_000L,
      deferMs = 300_000L,
    )
    assertEquals(310_000L, deferred.due)

    val longName = "Files/" + "ğ".repeat(200) + ".jpg"
    val conflict = AndroidSyncEngineClient.conflictCopyPath(longName, sha, "1234abcd", "20261226-235959")
    assertTrue(conflict.startsWith("Files/"))
    assertTrue(conflict.endsWith(".jpg"))
    assertTrue(conflict.substringAfterLast('/').toByteArray(Charsets.UTF_8).size <= 255)

    assertTrue(AndroidSyncEngineClient.shouldWriteRecoveryCatalog(null, true))
    assertTrue(AndroidSyncEngineClient.shouldWriteRecoveryCatalog("review_required", true))
    assertFalse(AndroidSyncEngineClient.shouldWriteRecoveryCatalog("lan_unavailable", true))
    assertNotNull(AndroidSyncEngineClient.evalRaw(org.json.JSONObject()
      .put("op", "evaluate_backup_since")
      .put("item_timestamp_ms", org.json.JSONObject.NULL)
      .put("since_ms", 1000L)
      .put("is_explicit_rebackup_or_review", false)))
  }
}
