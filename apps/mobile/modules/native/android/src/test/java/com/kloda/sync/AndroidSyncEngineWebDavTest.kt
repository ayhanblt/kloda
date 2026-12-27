package com.kloda.sync

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class AndroidSyncEngineWebDavTest {
  private val targetA = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"
  private val targetB = "B" + "A".repeat(42)
  private val sourceId = "11111111-1111-4111-8111-111111111111"
  private val jobId = "22222222-2222-4222-8222-222222222222"
  private val snapId = "AAAAAAAAAAAAAAAAAAAAAQ"
  private val sha = "a".repeat(42) + "A"

  private fun publishConfig(
    path: String = "Files/photo.jpg",
    freshlyPrepared: Boolean = true,
  ): JSONObject = JSONObject()
    .put("session", "cloud_publish")
    .put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
    .put("target", targetA)
    .put("binding", "bind-a")
    .put("source", sourceId)
    .put("reference", path)
    .put("relative_path", path)
    .put("revision", "rev-1")
    .put("sha256", sha)
    .put("size", 10L)
    .put("source_identity", "files:id-1")
    .put("kind", "file")
    .put("freshly_prepared", freshlyPrepared)
    .put("reliable_revision", false)

  private fun uploadRecord(
    id: String = jobId,
    phase: String = "prepared",
    path: String = "Files/photo.jpg",
    binding: String = "bind-a",
    issue: String? = null,
    skipped: Boolean = false,
    sha256: String = sha,
    size: Long = 10L,
  ): WebDavUpload = WebDavUpload(
    id = id,
    target = targetA,
    binding = binding,
    source = sourceId,
    reference = path,
    relativePath = path,
    revision = "rev-1",
    snapshot = snapId,
    sha256 = sha256,
    size = size,
    phase = phase,
    issue = issue,
    skipped = skipped,
    kind = "file",
    sourceIdentity = "files:id-1",
  )

  @Test
  fun runFailAndRetry_enforcesAccessAndOsCapsAndRebootRearm() {
    var access = WebDavRun(UUID.randomUUID().toString(), targetA, "bind", true, 1000L)
    for (attempt in 1..5) {
      assertEquals(attempt, access.attempts)
      access = access.failed("connection_unavailable", WebDavRun.Clock(1000L, 1000L, "boot-1"))
      if (attempt < 5) {
        assertEquals("waiting", access.phase)
        assertEquals(61_000L, access.retryAt)
        assertNull(access.retried(WebDavRun.Clock(999_999L, 60_999L, "boot-1")))
        val rearmed = access.retried(WebDavRun.Clock(900_000L, 100L, "boot-2"))
        assertNotNull(rearmed)
        assertEquals("waiting", rearmed!!.phase)
        assertEquals(attempt, rearmed.attempts)
        assertEquals(60_100L, rearmed.retryElapsed)
        access = access.retried(WebDavRun.Clock(61_000L, 61_000L, "boot-1"))!!
      } else {
        assertEquals("exhausted", access.phase)
      }
    }

    var os = WebDavRun(UUID.randomUUID().toString(), targetA, "bind", true, 1000L)
    for (attempt in 1..5) {
      os = os.failed("os_interrupted", WebDavRun.Clock(1000L, 1000L, "boot-1"))
      if (attempt < 5) {
        assertEquals("waiting", os.phase)
        assertEquals(301_000L, os.retryAt)
        os = os.retried(WebDavRun.Clock(301_000L, 301_000L, "boot-1"))!!
      } else {
        assertEquals("exhausted", os.phase)
        assertEquals(1, os.attempts)
      }
    }

    val noBoot = WebDavRun(UUID.randomUUID().toString(), targetA, "bind", true, 1000L)
      .failed("connection_unavailable", WebDavRun.Clock(1000L, 1000L, null))
    assertEquals("exhausted", noBoot.phase)
    assertEquals("retry_clock_unavailable", noBoot.error)
  }

  @Test
  fun runFinishAndResumeUserPause_delegateToSyncEngine() {
    val clock = WebDavRun.Clock(5000L, 5000L, "boot-1")
    val running = WebDavRun(UUID.randomUUID().toString(), targetA, "bind", false, 1000L)
    val finished = AndroidSyncEngineClient.runFinish(running, countsMatch = true, clock = clock)
    assertEquals("finished", finished.phase)
    assertNull(finished.error)

    val mismatch = AndroidSyncEngineClient.runFinish(running, countsMatch = false, clock = clock)
    assertEquals("needs_attention", mismatch.phase)
    assertEquals("review_required", mismatch.error)

    val paused = running.failed("user_pause", clock)
    assertEquals("paused", paused.phase)
    val resumed = AndroidSyncEngineClient.runResumeUserPause(paused)
    assertEquals("running", resumed.phase)
    assertNull(resumed.error)
  }

  @Test
  fun settleFinishDeferPlans_edgeCasesAndLargeMultiDestinationPayload() {
    val clock = WebDavRun.Clock(10_000L, 10_000L, "boot-1")
    val planA = WebDavPlan(targetA, "bind-a", 10_000L, 20_000L)
    val planB = WebDavPlan(targetB, "bind-b", 10_000L, 15_000L)
    val settled = AndroidSyncEngineClient.settlePlans(
      inputs = listOf(
        AndroidSyncEngineClient.PlanInput(
          target = targetA, binding = "bind-a", existingPlan = planA,
          existingRun = null, isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
        AndroidSyncEngineClient.PlanInput(
          target = targetB, binding = "bind-b", existingPlan = planB,
          existingRun = null, isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock = clock,
      clockChanged = false,
    )
    assertEquals(targetB, settled.selectedTarget)
    assertEquals(15_000L, settled.selectedPlan?.due)

    // Crashed running run fails to os_interrupted waiting; due waiting stays waiting before lease claim; active lease excluded.
    val crashedId = UUID.randomUUID().toString()
    val crashedPlan = WebDavPlan(targetA, "bind-a", 10_000L, 10_000L, crashedId)
    val crashedRun = WebDavRun(crashedId, targetA, "bind-a", true, 10_000L, phase = "running")
    val crashedRes = AndroidSyncEngineClient.settlePlans(
      inputs = listOf(
        AndroidSyncEngineClient.PlanInput(
          target = targetA, binding = "bind-a", existingPlan = crashedPlan,
          existingRun = crashedRun, isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock = clock,
      clockChanged = false,
    )
    assertEquals("waiting", crashedRes.destinations.single().runToSave?.phase)
    assertEquals("os_interrupted", crashedRes.destinations.single().runToSave?.error)
    assertEquals(310_000L, crashedRes.destinations.single().planToSave?.due)

    val dueWaitClock = WebDavRun.Clock(70_000L, 70_000L, "boot-1")
    val dueWaitingId = UUID.randomUUID().toString()
    val dueWaitingPlan = WebDavPlan(targetA, "bind-a", 10_000L, 69_000L, dueWaitingId)
    val dueWaitingRun = WebDavRun(
      dueWaitingId, targetA, "bind-a", true, 10_000L, phase = "waiting",
      error = "connection_unavailable", retryAt = 69_000L, retryElapsed = 69_000L, boot = "boot-1",
    )
    val dueRes = AndroidSyncEngineClient.settlePlans(
      inputs = listOf(
        AndroidSyncEngineClient.PlanInput(
          target = targetA, binding = "bind-a", existingPlan = dueWaitingPlan,
          existingRun = dueWaitingRun, isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock = dueWaitClock,
      clockChanged = false,
    )
    assertNull(dueRes.destinations.single().runToSave)
    assertEquals(70_000L, dueRes.destinations.single().effectivePlan?.due)

    val activeRes = AndroidSyncEngineClient.settlePlans(
      inputs = listOf(
        AndroidSyncEngineClient.PlanInput(
          target = targetA, binding = "bind-a", existingPlan = crashedPlan,
          existingRun = crashedRun, isActiveLease = true,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock = clock,
      clockChanged = false,
    )
    assertNull(activeRes.destinations.single().effectivePlan)

    // clockChanged pulls forward future unleased plan.
    val clockRes = AndroidSyncEngineClient.settlePlans(
      inputs = listOf(
        AndroidSyncEngineClient.PlanInput(
          target = targetA, binding = "bind-a", existingPlan = planA,
          existingRun = null, isActiveLease = false,
          schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
        ),
      ),
      clock = clock,
      clockChanged = true,
    )
    assertEquals(10_000L, clockRes.destinations.single().planToSave?.due)

    // Large multi-destination payload (> 4 KiB).
    val alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
    val many = (0 until 32).map { i ->
      val t = "${alphabet[i % alphabet.length]}${"A".repeat(41)}A"
      AndroidSyncEngineClient.PlanInput(
        target = t, binding = "b-$i-${"x".repeat(80)}",
        existingPlan = WebDavPlan(t, "b-$i-${"x".repeat(80)}", 10_000L, 20_000L + i),
        existingRun = null, isActiveLease = false,
        schedule = AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
      )
    }
    val manyRes = AndroidSyncEngineClient.settlePlans(many, clock, clockChanged = false)
    assertEquals(32, manyRes.destinations.size)
    assertEquals(20_000L, manyRes.selectedPlan?.due)

    val deferred = AndroidSyncEngineClient.deferPlan(planA, nowMs = 10_000L, deferMs = 300_000L)
    assertEquals(310_000L, deferred.due)

    val waitingDone = WebDavRun(UUID.randomUUID().toString(), targetA, "bind-a", true, 10_000L)
      .failed("connection_unavailable", clock)
    assertEquals(
      70_000L,
      AndroidSyncEngineClient.finishPlan(planA, waitingDone, clock, AndroidSyncEngineClient.ScheduleSpec.Live(900_000L)).due,
    )
    val pausedDone = WebDavRun(UUID.randomUUID().toString(), targetA, "bind-a", true, 10_000L)
      .failed("user_pause", clock)
    assertEquals(
      planA,
      AndroidSyncEngineClient.finishPlan(planA, pausedDone, clock, AndroidSyncEngineClient.ScheduleSpec.Live(900_000L)),
    )
    val finishedDone = WebDavRun(UUID.randomUUID().toString(), targetA, "bind-a", true, 10_000L)
      .let { AndroidSyncEngineClient.runFinish(it, countsMatch = true, clock = clock) }
    val advanced = AndroidSyncEngineClient.finishPlan(
      planA, finishedDone, clock, AndroidSyncEngineClient.ScheduleSpec.Live(900_000L),
    )
    assertEquals(910_000L, advanced.due)
    assertNull(advanced.run)
  }

  @Test
  fun cloudPublish_ackOrderingDiscardAndRetainAndCandidateRules() {
    // 1. Happy path verifies AdvanceJobPhase precedes CheckContext after UploadTemp & MoveNoOverwrite.
    val emitted = mutableListOf<String>()
    val job = uploadRecord(phase = "prepared")
    AndroidSyncEngineClient.openSession(publishConfig()).use { s ->
      while (true) {
        val step = s.nextAction()
        when (step.getString("status")) {
          "finished" -> {
            assertFalse(step.getJSONObject("result").getBoolean("reused_existing"))
            break
          }
          "failed" -> throw AssertionError("unexpected fail: ${step.getString("code")}")
          "command" -> {
            val id = step.getLong("command_id")
            val cmd = step.getJSONObject("command")
            val type = cmd.getString("type")
            emitted.add(type)
            val outcome = when (type) {
              "load_candidates" -> JSONObject().put("type", "candidates").put("jobs", JSONArray())
              "prepare_snapshot" -> JSONObject().put("type", "prepared_snapshot")
                .put("job_id", jobId).put("snapshot_id", snapId).put("sha256", sha).put("size", 10L)
              "load_job" -> JSONObject().put("type", "job_loaded")
                .put("job", AndroidSyncEngineClient.uploadToJson(job)).put("publication_path", job.relativePath)
              "inspect_remote" -> {
                val p = cmd.getString("path")
                val state = if (p == job.relativePath && emitted.count { it == "move_no_overwrite" } == 0) "missing"
                else if (p == job.relativePath) "match"
                else "missing"
                JSONObject().put("type", "remote_inspected").put("state", state)
              }
              else -> JSONObject().put("type", "ok")
            }
            s.reportOutcome(id, outcome)
          }
        }
      }
    }
    val uploadIdx = emitted.indexOf("upload_temp")
    assertEquals("advance_job_phase", emitted[uploadIdx + 1])
    assertEquals("check_context", emitted[uploadIdx + 2])
    val moveIdx = emitted.indexOf("move_no_overwrite")
    assertEquals("advance_job_phase", emitted[moveIdx + 1])
    assertEquals("check_context", emitted[moveIdx + 2])

    // 2. PrepareSnapshot digest mismatch emits DiscardSnapshot and fails source_changed.
    var sawDiscard = false
    AndroidSyncEngineClient.openSession(publishConfig()).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "failed") {
          assertEquals("source_changed", step.getString("code"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        if (type == "discard_snapshot") sawDiscard = true
        val outcome = when (type) {
          "load_candidates" -> JSONObject().put("type", "candidates").put("jobs", JSONArray())
          "prepare_snapshot" -> JSONObject().put("type", "prepared_snapshot")
            .put("job_id", jobId).put("snapshot_id", snapId).put("sha256", "b".repeat(42) + "A").put("size", 10L)
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertTrue(sawDiscard)

    // 3. CheckContext failure before InsertJob discards snapshot and preserves cancelled.
    sawDiscard = false
    AndroidSyncEngineClient.openSession(publishConfig()).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "failed") {
          assertEquals("cancelled", step.getString("code"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        if (type == "discard_snapshot") sawDiscard = true
        val outcome = when (type) {
          "load_candidates" -> JSONObject().put("type", "candidates").put("jobs", JSONArray())
          "prepare_snapshot" -> JSONObject().put("type", "prepared_snapshot")
            .put("job_id", jobId).put("snapshot_id", snapId).put("sha256", sha).put("size", 10L)
          "check_context" -> if (step.getLong("command_id") > 1L) JSONObject().put("type", "failed").put("code", "cancelled")
            else JSONObject().put("type", "ok")
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertTrue(sawDiscard)

    // 4. InsertJob failure retains snapshot (MUST NOT emit DiscardSnapshot).
    sawDiscard = false
    AndroidSyncEngineClient.openSession(publishConfig()).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "failed") {
          assertEquals("storage_failure", step.getString("code"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        if (type == "discard_snapshot") sawDiscard = true
        val outcome = when (type) {
          "load_candidates" -> JSONObject().put("type", "candidates").put("jobs", JSONArray())
          "prepare_snapshot" -> JSONObject().put("type", "prepared_snapshot")
            .put("job_id", jobId).put("snapshot_id", snapId).put("sha256", sha).put("size", 10L)
          "insert_job" -> JSONObject().put("type", "failed").put("code", "storage_failure")
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertFalse(sawDiscard)

    // 5. Pending candidate mismatch records settings_changed and fails review_required.
    var recordedIssue: String? = null
    AndroidSyncEngineClient.openSession(publishConfig()).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "failed") {
          assertEquals("review_required", step.getString("code"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        if (type == "record_issue") recordedIssue = cmd.getString("code")
        val outcome = when (type) {
          "load_candidates" -> JSONObject().put("type", "candidates").put(
            "jobs",
            JSONArray().put(AndroidSyncEngineClient.uploadToJson(uploadRecord(binding = "old-bind"))),
          )
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertEquals("settings_changed", recordedIssue)

    // 6. Reuse completed candidate finishes without PrepareSnapshot or UploadTemp.
    val reuseCmds = mutableListOf<String>()
    AndroidSyncEngineClient.openSession(publishConfig()).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "finished") {
          assertTrue(step.getJSONObject("result").getBoolean("reused_existing"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        reuseCmds.add(type)
        val outcome = when (type) {
          "load_candidates" -> JSONObject().put("type", "candidates").put(
            "jobs",
            JSONArray().put(AndroidSyncEngineClient.uploadToJson(uploadRecord(phase = "completed"))),
          )
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertFalse(reuseCmds.contains("prepare_snapshot"))
    assertFalse(reuseCmds.contains("upload_temp"))

    // 7. MoveNoOverwrite ACK + concurrent settings_changed persists Moved and skips RecordIssue.
    val ackEvents = mutableListOf<String>()
    val movingJob = uploadRecord(phase = "moving")
    AndroidSyncEngineClient.openSession(publishConfig()).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "failed") {
          assertEquals("settings_changed", step.getString("code"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        ackEvents.add(type)
        val outcome = when (type) {
          "load_candidates" -> JSONObject().put("type", "candidates").put(
            "jobs",
            JSONArray().put(AndroidSyncEngineClient.uploadToJson(movingJob)),
          )
          "load_job" -> JSONObject().put("type", "job_loaded")
            .put("job", AndroidSyncEngineClient.uploadToJson(movingJob)).put("publication_path", movingJob.relativePath)
          "inspect_remote" -> {
            val state = if (cmd.getString("path") == movingJob.relativePath) "missing" else "match"
            JSONObject().put("type", "remote_inspected").put("state", state)
          }
          "check_context" -> {
            if (ackEvents.contains("advance_job_phase")) JSONObject().put("type", "failed").put("code", "settings_changed")
            else JSONObject().put("type", "ok")
          }
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertTrue(ackEvents.contains("advance_job_phase"))
    assertFalse(ackEvents.contains("record_issue"))
  }

  @Test
  fun cloudReview_skipKeepBothTurkishUtf8AndValidateFailure() {
    // 1. Skip
    var skippedFlag = false
    AndroidSyncEngineClient.openSession(
      JSONObject().put("session", "cloud_review").put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
        .put("job_id", jobId).put("action", "skip"),
    ).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "finished") {
          assertTrue(step.getJSONObject("result").getBoolean("skipped"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        if (type == "record_issue") skippedFlag = cmd.getBoolean("skipped")
        val outcome = when (type) {
          "load_job" -> JSONObject().put("type", "job_loaded")
            .put("job", AndroidSyncEngineClient.uploadToJson(uploadRecord(phase = "uploaded", issue = "conflict")))
            .put("publication_path", "Files/photo.jpg")
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertTrue(skippedFlag)

    // 2. KeepBoth with long Turkish UTF-8 filename (<= 255 UTF-8 bytes, ChoosePublicationPath before ClearJobIssue).
    val longName = "ğüşıöç".repeat(20) + ".jpg"
    val longPath = "Files/$longName"
    val order = mutableListOf<String>()
    var chosenPath = ""
    AndroidSyncEngineClient.openSession(
      JSONObject().put("session", "cloud_review").put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
        .put("job_id", jobId).put("action", "keep_both")
        .put("utc_timestamp", "20261226-120000").put("nonce8", "deadbeef"),
    ).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") != "command") break
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        order.add(type)
        if (type == "choose_publication_path") chosenPath = cmd.getString("path")
        val outcome = when (type) {
          "load_job" -> JSONObject().put("type", "job_loaded")
            .put("job", AndroidSyncEngineClient.uploadToJson(uploadRecord(phase = "uploaded", path = longPath, issue = "conflict")))
            .put("publication_path", longPath)
          "inspect_remote" -> {
            val p = cmd.getString("path")
            val state = if (p == "Files/.kloda-upload-$jobId" || p == longPath) "match" else "missing"
            JSONObject().put("type", "remote_inspected").put("state", state)
          }
          "clear_job_issue" -> JSONObject().put("type", "failed").put("code", "cancelled")
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    val segment = chosenPath.substringAfterLast('/')
    assertTrue(segment.toByteArray(Charsets.UTF_8).size <= 255)
    assertTrue(segment.endsWith(".jpg"))
    assertTrue(order.indexOf("choose_publication_path") < order.indexOf("clear_job_issue"))

    // 3. ValidateReviewSource failure emits RecordIssue and ReleaseJobLock.
    val events = mutableListOf<String>()
    AndroidSyncEngineClient.openSession(
      JSONObject().put("session", "cloud_review").put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
        .put("job_id", jobId).put("action", "recheck"),
    ).use { s ->
      while (true) {
        val step = s.nextAction()
        if (step.getString("status") == "failed") {
          assertEquals("source_changed", step.getString("code"))
          break
        }
        val cmd = step.getJSONObject("command")
        val type = cmd.getString("type")
        events.add(type)
        val outcome = when (type) {
          "load_job" -> JSONObject().put("type", "job_loaded")
            .put("job", AndroidSyncEngineClient.uploadToJson(uploadRecord(phase = "uploaded", issue = "conflict")))
            .put("publication_path", "Files/photo.jpg")
          "validate_review_source" -> JSONObject().put("type", "failed").put("code", "source_changed")
          else -> JSONObject().put("type", "ok")
        }
        s.reportOutcome(step.getLong("command_id"), outcome)
      }
    }
    assertTrue(events.contains("record_issue"))
    assertTrue(events.contains("release_job_lock"))
  }

  @Test
  fun parallelExecutor_emptyBatchAndCaseInsensitiveKeys() {
    AndroidWebDavParallelExecutor(3).awaitAll()

    val pool = AndroidWebDavParallelExecutor(3)
    val active = AtomicInteger(0)
    val overlap = AtomicBoolean(false)
    for (name in listOf("IMG_0001.JPG", "img_0001.jpg", "Img_0001.JpG")) {
      pool.submit(conflictKey = name, heavy = false) {
        if (active.incrementAndGet() > 1) overlap.set(true)
        Thread.sleep(30)
        active.decrementAndGet()
      }
    }
    pool.awaitAll()
    assertFalse(overlap.get())
  }

  @Test
  fun helpers_temporaryPathClassifyAndRecoveryCatalog() {
    val id = "11111111-1111-4111-8111-111111111111"
    assertEquals("Photos/.kloda-upload-$id", AndroidSyncEngineClient.temporaryPath("Photos/a.jpg", id))
    assertTrue(AndroidSyncEngineClient.classifyError("connection_unavailable").isFatalInPool)
    assertFalse(AndroidSyncEngineClient.classifyError("conflict").isFatalInPool)
    assertTrue(AndroidSyncEngineClient.shouldWriteRecoveryCatalog(null, true))
    assertTrue(AndroidSyncEngineClient.shouldWriteRecoveryCatalog("review_required", true))
    assertFalse(AndroidSyncEngineClient.shouldWriteRecoveryCatalog("connection_unavailable", true))
    assertFalse(AndroidSyncEngineClient.shouldWriteRecoveryCatalog(null, false))
  }
}
