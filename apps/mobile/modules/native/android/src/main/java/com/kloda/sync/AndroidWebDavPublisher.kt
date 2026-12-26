package com.kloda.sync

import android.os.ParcelFileDescriptor
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

// The destination's transport comes from outside (ADR0028 §5), so DAV and REST providers share one state machine.
internal class AndroidWebDavPublisher(
  val target: String,
  val binding: String,
  val journal: AndroidWebDavJournal,
  val snapshots: AndroidFilesSnapshots,
  val transport: AndroidBackupTransport,
  val check: () -> Unit,
  private val settle: (WebDavUpload) -> Unit,
  private val track: (WebDavUpload) -> Unit,
) {
  fun cancel() {
    transport.cancel()
    snapshots.cancelRead()
  }

  fun trackCompleted(job: WebDavUpload) {
    track(job)
    check()
  }

  fun publish(
    source: String,
    reference: String,
    path: String,
    revision: String,
    digest: FilesDigest,
    sourceIdentity: String,
    prepare: () -> FilesSnapshot,
    validate: () -> Unit,
    kind: String = "file",
    directDescriptor: ParcelFileDescriptor? = null,
    freshlyPrepared: Boolean = false,
  ): WebDavUpload {
    val config = JSONObject()
      .put("session", "cloud_publish")
      .put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
      .put("target", target)
      .put("binding", binding)
      .put("source", source)
      .put("reference", reference)
      .put("relative_path", path)
      .put("revision", revision)
      .put("sha256", digest.sha256)
      .put("size", digest.size)
      .put("source_identity", sourceIdentity)
      .put("kind", kind)
      .put("freshly_prepared", freshlyPrepared)
      .put("reliable_revision", false)

    var heldLockJobId: String? = null
    var currentJob: WebDavUpload? = null
    try {
      AndroidSyncEngineClient.openSession(config).use { session ->
        while (true) {
          val step = session.nextAction()
          when (step.getString("status")) {
            "finished" -> {
              val result = step.getJSONObject("result")
              return AndroidSyncEngineClient.uploadFromJson(result.getJSONObject("job"))
            }
            "failed" -> throw FilesFailure(step.getString("code"))
            "command" -> {
              val commandId = step.getLong("command_id")
              val command = step.getJSONObject("command")
              val type = command.getString("type")
              val outcome = runCatching {
                when (type) {
                  "check_context" -> {
                    check()
                    JSONObject().put("type", "ok")
                  }
                  "load_candidates" -> {
                    val rows = journal.candidates(
                      command.getString("target"),
                      command.getString("source"),
                      command.getString("reference"),
                    )
                    val arr = JSONArray()
                    for (row in rows) arr.put(AndroidSyncEngineClient.uploadToJson(row))
                    JSONObject().put("type", "candidates").put("jobs", arr)
                  }
                  "prepare_snapshot" -> {
                    val prepared = prepare()
                    JSONObject()
                      .put("type", "prepared_snapshot")
                      .put("job_id", UUID.randomUUID().toString())
                      .put("snapshot_id", prepared.id)
                      .put("sha256", prepared.digest.sha256)
                      .put("size", prepared.digest.size)
                  }
                  "discard_snapshot" -> {
                    snapshots.discard(FilesSnapshot(command.getString("snapshot_id"), FilesDigest("", 0)))
                    JSONObject().put("type", "ok")
                  }
                  "insert_job" -> {
                    val job = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    journal.insert(job)
                    currentJob = job
                    JSONObject().put("type", "ok")
                  }
                  "track_run_job" -> {
                    val jobId = command.getString("job_id")
                    val job = currentJob?.takeIf { it.id == jobId } ?: journal.find(jobId)
                      ?: throw FilesFailure("outcome_unknown")
                    currentJob = job
                    track(job)
                    JSONObject().put("type", "ok")
                  }
                  "validate_source" -> {
                    validate()
                    JSONObject().put("type", "ok")
                  }
                  "acquire_job_lock" -> {
                    val jobId = command.getString("job_id")
                    if (!AndroidWebDavPublication.tryAcquireJob(jobId)) throw FilesFailure("backup_busy")
                    heldLockJobId = jobId
                    JSONObject().put("type", "ok")
                  }
                  "release_job_lock" -> {
                    val jobId = command.getString("job_id")
                    if (heldLockJobId == jobId) {
                      AndroidWebDavPublication.releaseJob(jobId)
                      heldLockJobId = null
                    }
                    JSONObject().put("type", "ok")
                  }
                  "load_job" -> {
                    val found = journal.find(command.getString("job_id"))
                    currentJob = found
                    val dest = found?.let { journal.publications.read(it) }
                    JSONObject()
                      .put("type", "job_loaded")
                      .put("job", found?.let(AndroidSyncEngineClient::uploadToJson) ?: JSONObject.NULL)
                      .put("publication_path", dest ?: JSONObject.NULL)
                  }
                  "inspect_remote" -> {
                    val targetJob = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    val state = transport.inspect(command.getString("path"), targetJob)
                    JSONObject().put("type", "remote_inspected").put("state", state)
                  }
                  "upload_temp" -> {
                    val tempPath = command.getString("temp_path")
                    val targetJob = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    if (directDescriptor != null) {
                      snapshots.withActiveDirect(targetJob.snapshot, directDescriptor) {
                        transport.upload(tempPath, targetJob)
                      }
                    } else {
                      transport.upload(tempPath, targetJob)
                    }
                    JSONObject().put("type", "ok")
                  }
                  "advance_job_phase" -> {
                    val jobId = command.getString("job_id")
                    val toPhase = command.getString("to")
                    val existing = currentJob?.takeIf { it.id == jobId } ?: journal.find(jobId)
                      ?: throw FilesFailure("outcome_unknown")
                    journal.advance(existing, toPhase)
                    currentJob = existing.copy(phase = toPhase, issue = null)
                    JSONObject().put("type", "ok")
                  }
                  "move_no_overwrite" -> {
                    transport.move(command.getString("temp_path"), command.getString("destination_path"))
                    JSONObject().put("type", "ok")
                  }
                  "complete_job" -> {
                    val targetJob = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    settle(targetJob)
                    currentJob = targetJob.copy(phase = "completed", issue = null)
                    JSONObject().put("type", "ok")
                  }
                  "record_issue" -> {
                    val jobId = command.getString("job_id")
                    val code = command.getString("code")
                    val skipped = command.getBoolean("skipped")
                    journal.find(jobId)?.takeIf { it.phase != "completed" && !it.skipped }?.let {
                      journal.issue(it, code, skipped)
                      currentJob = it.copy(issue = code, skipped = skipped)
                    }
                    JSONObject().put("type", "ok")
                  }
                  else -> throw FilesFailure("invalid_request")
                }
              }.getOrElse { error ->
                JSONObject()
                  .put("type", "failed")
                  .put("code", AndroidSyncEngineClient.errorCode(error))
              }
              session.reportOutcome(commandId, outcome)
            }
            else -> throw FilesFailure("outcome_unknown")
          }
        }
      }
    } finally {
      heldLockJobId?.let { AndroidWebDavPublication.releaseJob(it) }
    }
  }
}
