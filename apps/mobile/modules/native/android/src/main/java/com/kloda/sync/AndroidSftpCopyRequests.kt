package com.kloda.sync

import java.util.UUID

// Immutable request-to-copy binding survives a lost UI result or process interruption.
internal class AndroidSftpCopyRequests(private val journal: AndroidSftpJournal) {
  init {
    journal.database.execSQL("CREATE TABLE IF NOT EXISTS sftp_copy_request(request TEXT PRIMARY KEY,original TEXT NOT NULL,job TEXT NOT NULL UNIQUE)")
    journal.database.execSQL("CREATE TRIGGER IF NOT EXISTS immutable_sftp_copy_request BEFORE UPDATE ON sftp_copy_request BEGIN SELECT RAISE(ABORT,'binding'); END")
    journal.database.execSQL("CREATE TRIGGER IF NOT EXISTS retain_sftp_copy_request BEFORE DELETE ON sftp_copy_request BEGIN SELECT RAISE(ABORT,'retained'); END")
  }
  fun result(request: UUID, original: String, target: SftpTarget): SftpUpload? = journal.database.rawQuery(
    "SELECT original,job FROM sftp_copy_request WHERE request=?", arrayOf(request.toString())).use {
    if (!it.moveToFirst()) return@use null
    if (it.getString(0) != original) throw SftpFailure("binding_changed")
    val id = it.getString(1)
    try { journal.ownReceipt(id, target) } catch (_: Exception) { throw SftpFailure("review_required", id) }
  }
  fun reserve(request: UUID, original: String, job: SftpUpload) {
    job.validate()
    val old = journal.reviewJob(original, job.target)
    if (job.installation != journal.installation() || job.context != journal.context() || old.kind != "file" || job.kind != "file" ||
      old.source != job.source || old.reference != job.reference) throw SftpFailure("binding_changed")
    journal.database.execSQL("INSERT INTO sftp_copy_request VALUES(?,?,?)", arrayOf(request.toString(), original, job.id))
  }
  companion object {
    fun path(path: String, hash: String, id: String): String = try {
      AndroidSyncEngineClient.conflictCopyPath(path, hash, id.take(8).lowercase(java.util.Locale.ROOT))
    } catch (error: FilesFailure) {
      throw SftpFailure(error.code)
    }
  }
}
