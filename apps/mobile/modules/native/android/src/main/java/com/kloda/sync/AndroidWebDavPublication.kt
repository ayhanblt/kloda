package com.kloda.sync

import org.json.JSONObject

internal class AndroidWebDavPublication(
  private val journal: AndroidWebDavJournal,
  private val inspect: (String, WebDavUpload) -> String,
  private val upload: (String, WebDavUpload) -> Unit,
  private val move: (String, String) -> Unit,
  private val check: () -> Unit,
  private val complete: (WebDavUpload) -> Unit,
) {
  companion object {
    private val lock = Any()
    private val active = mutableSetOf<String>()

    fun tryAcquireJob(id: String): Boolean = synchronized(lock) { active.add(id) }

    fun releaseJob(id: String) {
      synchronized(lock) { active.remove(id) }
    }

    fun <T> withJob(id: String, action: () -> T): T {
      if (!tryAcquireJob(id)) throw FilesFailure("backup_busy")
      try {
        return action()
      } finally {
        releaseJob(id)
      }
    }

    fun temporary(value: WebDavUpload): String =
      AndroidSyncEngineClient.temporaryPath(value.relativePath, value.id)
  }

  fun execute(id: String): Boolean {
    val config = JSONObject()
      .put("session", "cloud_execute")
      .put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
      .put("job_id", id)
    return drive(id, config, validate = null, isReview = false)
  }

  fun review(id: String, action: String, validate: (WebDavUpload) -> Unit): Boolean {
    val config = JSONObject()
      .put("session", "cloud_review")
      .put("family", AndroidSyncEngineClient.FAMILY_CLOUD_DAV)
      .put("job_id", id)
      .put("action", action)
    if (action == "keep_both") {
      config.put("utc_timestamp", AndroidSyncEngineClient.utcTimestampNow())
      config.put("nonce8", AndroidSyncEngineClient.nonce8())
    }
    return drive(id, config, validate = validate, isReview = true)
  }

  private fun drive(
    id: String,
    config: JSONObject,
    validate: ((WebDavUpload) -> Unit)?,
    isReview: Boolean,
  ): Boolean {
    var holdsLock = false
    var currentJob: WebDavUpload? = null
    try {
      AndroidSyncEngineClient.openSession(config).use { session ->
        while (true) {
          val step = session.nextAction()
          when (step.getString("status")) {
            "finished" -> {
              val result = step.getJSONObject("result")
              return if (isReview) result.getBoolean("executed") else result.getBoolean("executed")
            }
            "failed" -> throw FilesFailure(step.getString("code"))
            "command" -> {
              val commandId = step.getLong("command_id")
              val command = step.getJSONObject("command")
              val type = command.getString("type")
              val outcome = runCatching {
                when (type) {
                  "acquire_job_lock" -> {
                    val jobId = command.getString("job_id")
                    if (!tryAcquireJob(jobId)) throw FilesFailure("backup_busy")
                    holdsLock = true
                    JSONObject().put("type", "ok")
                  }
                  "release_job_lock" -> {
                    val jobId = command.getString("job_id")
                    if (holdsLock) {
                      releaseJob(jobId)
                      holdsLock = false
                    }
                    JSONObject().put("type", "ok")
                  }
                  "check_context" -> {
                    check()
                    JSONObject().put("type", "ok")
                  }
                  "load_job" -> {
                    val found = journal.find(command.getString("job_id"))
                    currentJob = found
                    val path = found?.let { journal.publications.read(it) }
                    JSONObject()
                      .put("type", "job_loaded")
                      .put("job", found?.let(AndroidSyncEngineClient::uploadToJson) ?: JSONObject.NULL)
                      .put("publication_path", path ?: JSONObject.NULL)
                  }
                  "validate_review_source" -> {
                    val target = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    validate?.invoke(target)
                    JSONObject().put("type", "ok")
                  }
                  "validate_source" -> JSONObject().put("type", "ok")
                  "inspect_remote" -> {
                    val path = command.getString("path")
                    val target = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    val state = inspect(path, target)
                    JSONObject().put("type", "remote_inspected").put("state", state)
                  }
                  "upload_temp" -> {
                    val tempPath = command.getString("temp_path")
                    val target = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    upload(tempPath, target)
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
                    move(command.getString("temp_path"), command.getString("destination_path"))
                    JSONObject().put("type", "ok")
                  }
                  "choose_publication_path" -> {
                    val jobId = command.getString("job_id")
                    val existing = currentJob?.takeIf { it.id == jobId } ?: journal.find(jobId)
                      ?: throw FilesFailure("outcome_unknown")
                    journal.publications.choose(existing, command.getString("path"))
                    JSONObject().put("type", "ok")
                  }
                  "clear_job_issue" -> {
                    val jobId = command.getString("job_id")
                    val existing = currentJob?.takeIf { it.id == jobId } ?: journal.find(jobId)
                      ?: throw FilesFailure("outcome_unknown")
                    journal.publications.clearIssue(existing)
                    currentJob = existing.copy(issue = null)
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
                  "complete_job" -> {
                    val target = AndroidSyncEngineClient.uploadFromJson(command.getJSONObject("job"))
                    complete(target)
                    currentJob = target.copy(phase = "completed", issue = null)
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
      if (holdsLock) {
        releaseJob(id)
      }
    }
  }
}
