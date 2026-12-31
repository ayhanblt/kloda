package com.kloda.sync

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import java.io.File

internal data class QueuedSourceFile(val reference: String, val relativePath: String, val revision: String, val size: Long)
internal data class FilesJob(
  val id: String, val recordId: String, val sourceId: String, val reference: String, val treeReference: String,
  val name: String, val wireSourceId: String, val sha256: String, val size: Long, val operationId: String?,
  val offset: Long, val state: String, val errorCode: String?, val rebackupOf: String? = null
)

internal class AndroidSyncJournal(context: Context, databaseName: String = "kloda-sync.sqlite", private val deviceLocal: Boolean = false) : SQLiteOpenHelper(context, databaseName, null, 7) {
  companion object {
    val sourceLock = Any()
    fun webdav(context: Context) = AndroidSyncJournal(context, File(context.noBackupFilesDir, "kloda-webdav.sqlite").absolutePath, deviceLocal = true)
  }
  init { setWriteAheadLoggingEnabled(true) }

  override fun onConfigure(database: SQLiteDatabase) {
    database.execSQL("PRAGMA synchronous=NORMAL")
    if (deviceLocal) database.setForeignKeyConstraintsEnabled(true)
  }
  override fun onCreate(database: SQLiteDatabase) {
    database.execSQL("""CREATE TABLE queued_source_file (
      source_id TEXT NOT NULL, reference TEXT NOT NULL, relative_path TEXT NOT NULL,
      revision TEXT NOT NULL, size_bytes INTEGER NOT NULL, status TEXT NOT NULL,
      available INTEGER NOT NULL DEFAULT 1, tree_reference TEXT NOT NULL DEFAULT '',
      PRIMARY KEY (source_id, reference))""")
    createTransfers(database)
    createDisposition(database)
    AndroidFilesRunJournal.create(database)
    AndroidScheduleJournal.create(database)
    createCompletedRevisionCache(database)
  }

  override fun onUpgrade(database: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    if (oldVersion == 1) {
      database.execSQL("ALTER TABLE queued_source_file ADD COLUMN available INTEGER NOT NULL DEFAULT 1")
      database.execSQL("ALTER TABLE queued_source_file ADD COLUMN tree_reference TEXT NOT NULL DEFAULT ''")
      createTransfers(database)
    }
    if (oldVersion == 2) {
    database.execSQL("DROP TRIGGER retain_files_job")
    database.execSQL("DROP TRIGGER immutable_files_job")
    database.execSQL("ALTER TABLE files_job RENAME TO legacy_files_job")
    createTransfers(database)
    database.execSQL("INSERT INTO files_job SELECT *,'' FROM legacy_files_job")
    database.execSQL("DROP TABLE legacy_files_job")
    }
    if (oldVersion < 3) createDisposition(database)
    if (oldVersion < 4) AndroidFilesRunJournal.create(database)
    else if (oldVersion < 5) AndroidFilesRunJournal.upgradeContext(database)
    if (oldVersion < 6) AndroidScheduleJournal.create(database)
    if (oldVersion < 7) createCompletedRevisionCache(database)
  }

  private fun createCompletedRevisionCache(database: SQLiteDatabase) {
    database.execSQL("""CREATE TABLE IF NOT EXISTS completed_revision_cache (
      record_id TEXT NOT NULL, source_id TEXT NOT NULL, reference TEXT NOT NULL, tree_reference TEXT NOT NULL,
      revision TEXT NOT NULL, size_bytes INTEGER NOT NULL, job_id TEXT NOT NULL,
      PRIMARY KEY (record_id, source_id, reference, tree_reference))""")
  }

  private fun createTransfers(database: SQLiteDatabase) {
    database.execSQL("""CREATE TABLE files_job (
      id TEXT PRIMARY KEY, record_id TEXT NOT NULL, source_id TEXT NOT NULL,
      reference TEXT NOT NULL, tree_reference TEXT NOT NULL, name TEXT NOT NULL,
      wire_source_id TEXT NOT NULL, sha256 TEXT NOT NULL, size_bytes INTEGER NOT NULL CHECK(size_bytes>=0),
      operation_id TEXT, acknowledged_bytes INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged_bytes>=0 AND acknowledged_bytes<=size_bytes),
      state TEXT NOT NULL, error_code TEXT, rebackup_of TEXT NOT NULL DEFAULT '',
      UNIQUE(record_id,source_id,reference,tree_reference,name,sha256,size_bytes,rebackup_of))""")
    database.execSQL("""CREATE TRIGGER retain_files_job BEFORE DELETE ON files_job
      BEGIN SELECT RAISE(ABORT,'retained'); END""")
    database.execSQL("""CREATE TRIGGER immutable_files_job BEFORE UPDATE ON files_job
      WHEN NEW.id IS NOT OLD.id OR NEW.record_id IS NOT OLD.record_id OR NEW.source_id IS NOT OLD.source_id
      OR NEW.reference IS NOT OLD.reference OR NEW.tree_reference IS NOT OLD.tree_reference OR NEW.name IS NOT OLD.name
      OR NEW.rebackup_of IS NOT OLD.rebackup_of OR NEW.wire_source_id IS NOT OLD.wire_source_id OR NEW.sha256 IS NOT OLD.sha256 OR NEW.size_bytes IS NOT OLD.size_bytes
      OR (OLD.operation_id IS NOT NULL AND NEW.operation_id IS NOT OLD.operation_id)
      OR NEW.acknowledged_bytes<OLD.acknowledged_bytes OR (OLD.state='completed' AND NEW.state!='completed')
      BEGIN SELECT RAISE(ABORT,'binding'); END""")
  }

  private fun createDisposition(database: SQLiteDatabase) {
    database.execSQL("CREATE TABLE owner_deleted (job TEXT PRIMARY KEY REFERENCES files_job(id))")
  }

  fun reconcileSourceFiles(sourceId: String, treeReference: String, files: Sequence<QueuedSourceFile>, filtered: Boolean = false): Int = synchronized(sourceLock) {
    val database = writableDatabase
    database.beginTransaction()
    try {
      database.execSQL("UPDATE queued_source_file SET available=0 WHERE source_id=?", arrayOf(sourceId))
      var count = 0
      files.forEach { file ->
        val values = ContentValues().apply {
          put("source_id", sourceId); put("reference", file.reference); put("relative_path", file.relativePath)
          put("revision", file.revision); put("size_bytes", file.size); put("available", 1); put("tree_reference", treeReference)
        }
        if (database.update("queued_source_file", values, "source_id=? AND reference=?", arrayOf(sourceId, file.reference)) == 0) {
          values.put("status", "queued")
          database.insertOrThrow("queued_source_file", null, values)
        }
        count++
      }
      if (!filtered) {
        database.execSQL("""UPDATE files_job SET state='blocked',error_code='source_changed'
          WHERE source_id=? AND state NOT IN ('completed','skipped') AND NOT EXISTS(SELECT 1 FROM queued_source_file q
          WHERE q.source_id=files_job.source_id AND q.reference=files_job.reference AND q.available=1
          AND q.tree_reference=files_job.tree_reference)""", arrayOf(sourceId))
      }
      database.setTransactionSuccessful()
      count
    } finally { database.endTransaction() }
  }

  fun removeSource(sourceId: String) = synchronized(sourceLock) {
    val database = writableDatabase
    database.beginTransaction()
    try {
      database.execSQL("UPDATE queued_source_file SET available=0 WHERE source_id=?", arrayOf(sourceId))
      database.execSQL("UPDATE files_job SET state='skipped',error_code='source_permission_lost' WHERE source_id=? AND state NOT IN ('completed','skipped')", arrayOf(sourceId))
      database.setTransactionSuccessful()
    } finally { database.endTransaction() }
  }

  fun settleRemovedSources(activeSourceIds: Set<String>) = synchronized(sourceLock) {
    val rows = readableDatabase.rawQuery(
      "SELECT id, source_id FROM files_job WHERE state NOT IN ('completed','skipped')", null
    ).use { cursor -> buildList { while (cursor.moveToNext()) add(cursor.getString(0) to cursor.getString(1)) } }
    val orphaned = rows.filter { (_, sid) -> sid !in activeSourceIds }.map { it.first }
    if (orphaned.isEmpty()) return@synchronized
    writableDatabase.beginTransaction()
    try {
      for (id in orphaned) {
        writableDatabase.update("files_job", ContentValues().apply {
          put("state", "skipped")
          put("error_code", "source_permission_lost")
        }, "id=? AND state NOT IN ('completed','skipped')", arrayOf(id))
      }
      writableDatabase.setTransactionSuccessful()
    } finally { writableDatabase.endTransaction() }
  }

  fun sourceFiles(sourceId: String, after: String?): List<QueuedSourceFile> = readableDatabase.rawQuery(
    "SELECT reference,relative_path,revision,size_bytes FROM queued_source_file WHERE source_id=? AND available=1 AND reference>? ORDER BY reference LIMIT 32",
    arrayOf(sourceId, after.orEmpty())
  ).use { cursor -> buildList {
    while (cursor.moveToNext()) add(QueuedSourceFile(cursor.getString(0), cursor.getString(1), cursor.getString(2), cursor.getLong(3)))
  } }

  fun sourceAvailable(job: FilesJob): Boolean = readableDatabase.rawQuery(
    "SELECT 1 FROM queued_source_file WHERE source_id=? AND reference=? AND tree_reference=? AND available=1",
    arrayOf(job.sourceId, job.reference, job.treeReference)
  ).use { it.moveToFirst() }

  fun version(record: String, source: String, file: QueuedSourceFile, tree: String, hash: String, size: Long): FilesJob? = readableDatabase.rawQuery(
    "SELECT * FROM files_job WHERE record_id=? AND reference=? AND tree_reference=? AND name=? AND sha256=? AND size_bytes=? ORDER BY rowid DESC LIMIT 1",
    arrayOf(record, file.reference, tree, file.relativePath.substringAfterLast('/'), hash, size.toString())
  ).use { if (it.moveToFirst()) decode(it) else null }

  fun hasCandidateVersion(record: String, file: QueuedSourceFile, tree: String): Boolean = readableDatabase.rawQuery(
    "SELECT 1 FROM files_job WHERE record_id=? AND reference=? AND tree_reference=? AND name=? AND size_bytes=? LIMIT 1",
    arrayOf(record, file.reference, tree, file.relativePath.substringAfterLast('/'), file.size.toString())
  ).use { it.moveToFirst() }

  fun recordCompletedRevision(job: FilesJob, revision: String) {
    if (job.state != "completed" || !AndroidPhotosSources.isReliableRevision(revision)) return
    val values = ContentValues().apply {
      put("record_id", job.recordId); put("source_id", job.sourceId); put("reference", job.reference)
      put("tree_reference", job.treeReference); put("revision", revision); put("size_bytes", job.size)
      put("job_id", job.id)
    }
    writableDatabase.insertWithOnConflict("completed_revision_cache", null, values, SQLiteDatabase.CONFLICT_REPLACE)
  }

  fun completedForUnchangedRevision(record: String, source: String, file: QueuedSourceFile, tree: String): FilesJob? {
    if (!AndroidPhotosSources.isReliableRevision(file.revision)) return null
    return readableDatabase.rawQuery(
      """SELECT f.* FROM completed_revision_cache c
        JOIN files_job f ON f.id = c.job_id
        WHERE c.record_id=? AND c.source_id=? AND c.reference=? AND c.tree_reference=?
        AND c.revision=? AND c.size_bytes=? AND f.state='completed' AND f.name=?
        LIMIT 1""",
      arrayOf(record, source, file.reference, tree, file.revision, file.size.toString(), file.relativePath.substringAfterLast('/'))
    ).use { if (it.moveToFirst()) decode(it) else null }
  }

  fun find(id: String): FilesJob? = readableDatabase.rawQuery("SELECT * FROM files_job WHERE id=?", arrayOf(id)).use {
    if (it.moveToFirst()) decode(it) else null
  }

  fun parent(job: FilesJob): FilesJob? = readableDatabase.rawQuery("""SELECT * FROM files_job WHERE wire_source_id=?
    AND reference=? AND tree_reference=? AND name=? AND sha256=? AND size_bytes=? AND operation_id IS NOT NULL
    ORDER BY rowid DESC LIMIT 2""", arrayOf(job.wireSourceId, job.reference, job.treeReference, job.name, job.sha256, job.size.toString())
  ).use { cursor ->
    if (!cursor.moveToFirst()) null else decode(cursor).also {
      if (cursor.moveToNext()) throw FilesFailure("source_identity_unknown")
    }
  }

  fun deleted(id: String): Boolean = readableDatabase.rawQuery("SELECT 1 FROM owner_deleted WHERE job=?", arrayOf(id)).use { it.moveToFirst() }

  fun clearDeleted(id: String) { writableDatabase.delete("owner_deleted", "job=?", arrayOf(id)) }

  fun markDeleted(id: String) { writableDatabase.execSQL("INSERT OR IGNORE INTO owner_deleted(job) SELECT id FROM files_job WHERE id=?", arrayOf(id)) }

  fun wireSource(record: String, file: QueuedSourceFile, tree: String): String {
    val bindings = readableDatabase.rawQuery("""SELECT record_id,wire_source_id FROM files_job
      WHERE reference=? AND tree_reference=? AND name=? ORDER BY (record_id=?) DESC,rowid""",
      arrayOf(file.reference, tree, file.relativePath.substringAfterLast('/'), record)).use { cursor -> buildList {
      while (cursor.moveToNext()) add(cursor.getString(0) to cursor.getString(1))
    } }
    val current = bindings.firstOrNull { it.first == record }?.second
    if (current != null) return current
    val wires = bindings.map { it.second }.distinct()
    if (wires.size > 1) throw FilesFailure("source_identity_unknown")
    return wires.singleOrNull() ?: AndroidFilesSnapshots.randomId()
  }

  fun retainsSnapshot(id: String): Boolean = readableDatabase.rawQuery(
    "SELECT 1 FROM files_job WHERE id=?", arrayOf(id)
  ).use { it.moveToFirst() }

  fun snapshotCompleted(id: String): Boolean = readableDatabase.rawQuery(
    "SELECT 1 FROM files_job WHERE id=? AND state IN ('completed','skipped')", arrayOf(id)
  ).use { it.moveToFirst() }

  fun insert(job: FilesJob) {
    writableDatabase.insertOrThrow("files_job", null, ContentValues().apply {
      put("id", job.id); put("record_id", job.recordId); put("source_id", job.sourceId); put("reference", job.reference)
      put("tree_reference", job.treeReference); put("name", job.name); put("wire_source_id", job.wireSourceId)
      put("sha256", job.sha256); put("size_bytes", job.size); put("state", "queued"); put("rebackup_of", job.rebackupOf.orEmpty())
    })
  }

  fun jobs(record: String, source: String, after: String?): List<FilesJob> = readableDatabase.rawQuery(
    "SELECT * FROM files_job WHERE record_id=? AND source_id=? AND state NOT IN ('completed','skipped') AND NOT EXISTS(SELECT 1 FROM owner_deleted d WHERE d.job=files_job.id) AND id>? ORDER BY id LIMIT 32",
    arrayOf(record, source, after.orEmpty())
  ).use { cursor -> buildList { while (cursor.moveToNext()) add(decode(cursor)) } }

  fun skipBlocked(id: String): FilesJob = synchronized(sourceLock) {
    val existing = find(id) ?: throw FilesFailure("invalid_request")
    if (existing.state != "blocked") throw FilesFailure("invalid_request")
    writableDatabase.update("files_job", ContentValues().apply {
      put("state", "skipped")
    }, "id=? AND state='blocked'", arrayOf(id))
    find(id) ?: throw FilesFailure("storage_failure")
  }

  fun requeueBlocked(id: String): FilesJob = synchronized(sourceLock) {
    val existing = find(id) ?: throw FilesFailure("invalid_request")
    if (existing.state != "blocked") throw FilesFailure("invalid_request")
    writableDatabase.update("files_job", ContentValues().apply {
      put("state", "queued")
      putNull("error_code")
    }, "id=? AND state='blocked'", arrayOf(id))
    find(id) ?: throw FilesFailure("storage_failure")
  }

  fun update(id: String, state: String, code: String? = null, operation: String? = null, offset: Long? = null) {
    writableDatabase.update("files_job", ContentValues().apply {
      put("state", state); if (code == null) putNull("error_code") else put("error_code", code)
      if (operation != null) put("operation_id", operation)
      if (offset != null) put("acknowledged_bytes", offset)
    }, "id=? AND state!='completed'", arrayOf(id))
  }

  fun interrupt(record: String, code: String) {
    writableDatabase.execSQL("UPDATE files_job SET state='paused',error_code=? WHERE record_id=? AND state IN ('queued','preparing','uploading','finalizing')", arrayOf(code, record))
  }

  fun blockSource(source: String, code: String) {
    writableDatabase.execSQL("UPDATE files_job SET state='blocked',error_code=? WHERE source_id=? AND state NOT IN ('completed','skipped')", arrayOf(code, source))
  }
  fun status(running: Boolean, errorCode: String?, recordId: String? = null, filterByRecord: Boolean = false): Map<String, Any> {
    if (filterByRecord && recordId.isNullOrEmpty()) {
      return buildMap {
        put("running", running)
        put("jobs", emptyList<Map<String, Any>>())
        put("totalJobs", "0")
        put("completedJobs", "0")
        put("acknowledgedBytes", "0")
        put("totalBytes", "0")
        put("hasMore", false)
        if (running) errorCode?.let { put("errorCode", it) }
      }
    }
    val database = readableDatabase
    val countArgs = if (filterByRecord) arrayOf(recordId!!) else null
    val whereSql = if (filterByRecord) " WHERE record_id=?" else ""
    val aggregateSql = """SELECT
      COALESCE(SUM(CASE WHEN state!='skipped' THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN state='completed' AND NOT EXISTS (SELECT 1 FROM owner_deleted d WHERE d.job=files_job.id) THEN 1 ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN state!='skipped' THEN acknowledged_bytes ELSE 0 END), 0),
      COALESCE(SUM(CASE WHEN state!='skipped' THEN size_bytes ELSE 0 END), 0)
      FROM files_job$whereSql"""
    val jobsSql = if (filterByRecord) {
      "SELECT * FROM files_job WHERE record_id=? AND state!='skipped' ORDER BY (state='completed'), CASE WHEN state='completed' THEN -rowid ELSE rowid END LIMIT 100"
    } else {
      "SELECT * FROM files_job WHERE state!='skipped' ORDER BY (state='completed'), CASE WHEN state='completed' THEN -rowid ELSE rowid END LIMIT 100"
    }
    var count = 0L
    var completedCount = 0L
    var acknowledgedBytes = 0L
    var totalBytes = 0L
    database.rawQuery(aggregateSql, countArgs).use {
      if (it.moveToFirst()) {
        count = it.getLong(0)
        completedCount = it.getLong(1)
        acknowledgedBytes = it.getLong(2)
        totalBytes = it.getLong(3)
      }
    }
    val pendingSql = if (filterByRecord) {
      """SELECT COALESCE(SUM(q.size_bytes), 0) FROM queued_source_file q
        WHERE q.available=1 AND q.size_bytes>0 AND NOT EXISTS (
          SELECT 1 FROM files_job f
          WHERE f.record_id=? AND f.source_id=q.source_id AND f.reference=q.reference
            AND f.tree_reference=q.tree_reference AND f.size_bytes=q.size_bytes
        )"""
    } else {
      """SELECT COALESCE(SUM(q.size_bytes), 0) FROM queued_source_file q
        WHERE q.available=1 AND q.size_bytes>0 AND NOT EXISTS (
          SELECT 1 FROM files_job f
          WHERE f.source_id=q.source_id AND f.reference=q.reference
            AND f.tree_reference=q.tree_reference AND f.size_bytes=q.size_bytes
        )"""
    }
    val pendingBytes = if (!running) 0L else database.rawQuery(pendingSql, countArgs).use {
      if (it.moveToFirst()) it.getLong(0) else 0L
    }
    val jobs = database.rawQuery(jobsSql, countArgs).use { cursor ->
      buildList { while (cursor.moveToNext()) {
        val job = decode(cursor)
        add(buildMap<String, Any> {
          put("id", job.id); put("recordId", job.recordId); put("sourceId", job.sourceId); put("name", job.name)
          put("state", if (deleted(job.id)) "owner_deleted" else if (!running && job.state in setOf("uploading", "finalizing", "preparing")) "paused" else job.state)
          put("acknowledgedBytes", job.offset.toString()); put("totalBytes", job.size.toString())
          if (deleted(job.id)) put("errorCode", "owner_deleted") else job.errorCode?.let { put("errorCode", it) }
        })
      } }
    }
    return buildMap {
      put("running", running); put("jobs", jobs); put("totalJobs", count.toString())
      put("completedJobs", completedCount.toString())
      put("acknowledgedBytes", acknowledgedBytes.toString())
      put("totalBytes", (totalBytes + pendingBytes).toString())
      put("hasMore", count > jobs.size)
      errorCode?.let { put("errorCode", it) }
    }
  }

  internal fun decode(cursor: Cursor): FilesJob {
    fun text(name: String) = cursor.getString(cursor.getColumnIndexOrThrow(name))
    fun number(name: String) = cursor.getLong(cursor.getColumnIndexOrThrow(name))
    return FilesJob(text("id"), text("record_id"), text("source_id"), text("reference"), text("tree_reference"), text("name"),
      text("wire_source_id"), text("sha256"), number("size_bytes"), text("operation_id"), number("acknowledged_bytes"), text("state"), text("error_code"), text("rebackup_of").ifEmpty { null })
  }
}
