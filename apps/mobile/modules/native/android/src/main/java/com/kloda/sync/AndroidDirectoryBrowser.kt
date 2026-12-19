package com.kloda.sync

import android.content.Context
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import org.json.JSONArray
import org.json.JSONObject
import java.util.ArrayDeque

internal object AndroidDirectoryBrowser {
  private const val PREFS_NAME = "kloda-sync"
  private const val EXCLUSIONS_KEY = "directoryExclusions"
  private const val MAX_PATH_BYTES = 4096
  private const val MAX_SUMMARY_ITEMS = 2000
  private const val MAX_DEPTH = 256

  internal data class DirectoryEntry(
    val name: String,
    val relativePath: String,
    val isDirectory: Boolean,
    val sizeBytes: Long,
    val lastModified: Long,
    val mimeType: String
  ) {
    fun toMap(): Map<String, Any> = mapOf(
      "name" to name,
      "relativePath" to relativePath,
      "isDirectory" to isDirectory,
      "sizeBytes" to sizeBytes,
      "lastModified" to lastModified,
      "mimeType" to mimeType
    )
  }

  internal fun normalizeRelativePath(raw: String): String {
    if (raw.any { it == '\\' || it.isISOControl() }) throw FilesFailure("backup_path_rejected")
    val trimmed = raw.trim('/')
    if (trimmed.isEmpty()) throw FilesFailure("backup_path_rejected")
    if (trimmed.toByteArray(Charsets.UTF_8).size > MAX_PATH_BYTES) throw FilesFailure("backup_path_rejected")
    val segments = trimmed.split('/')
    for (segment in segments) {
      if (segment.isEmpty() || segment == "." || segment == "..") {
        throw FilesFailure("backup_path_rejected")
      }
    }
    return segments.joinToString("/")
  }

  internal fun normalizeBrowsePath(raw: String): String {
    if (raw.isEmpty()) return ""
    if (raw.any { it == '\\' || it.isISOControl() }) throw FilesFailure("backup_path_rejected")
    val trimmed = raw.trim('/')
    if (trimmed.isEmpty()) return ""
    return normalizeRelativePath(trimmed)
  }

  internal fun isExcluded(relativePath: String, excludedPaths: Set<String>): Boolean {
    if (excludedPaths.isEmpty()) return false
    return relativePath in excludedPaths || excludedPaths.any { relativePath.startsWith("$it/") }
  }

  internal fun normalizeExclusionList(paths: List<String>): List<String> =
    paths.map { normalizeRelativePath(it) }.toSortedSet().toList()

  internal fun sortEntries(entries: List<DirectoryEntry>): List<DirectoryEntry> =
    entries.sortedWith(compareBy<DirectoryEntry>({ !it.isDirectory }, { it.name.lowercase() }, { it.name }))

  internal fun exclusionsFromJson(raw: String?, sourceId: String): List<String> {
    if (raw.isNullOrBlank()) return emptyList()
    val root = runCatching { JSONObject(raw) }.getOrNull() ?: return emptyList()
    val list = root.optJSONArray(sourceId) ?: return emptyList()
    val out = mutableListOf<String>()
    repeat(list.length()) { index ->
      val value = list.optString(index, "")
      if (value.isNotEmpty()) out.add(value)
    }
    return out.toSortedSet().toList()
  }

  internal fun canonicalExclusions(raw: Any?): JSONArray {
    if (raw == null) return JSONArray()
    if (raw !is String) throw FilesFailure("queue_unavailable")
    if (raw.isBlank()) return JSONArray()
    val root = runCatching { JSONObject(raw) }.getOrNull() ?: throw FilesFailure("queue_unavailable")
    val keys = root.keys().asSequence().toList().sorted()
    return JSONArray().apply {
      for (key in keys) {
        val arr = root.optJSONArray(key) ?: continue
        if (arr.length() == 0) continue
        val paths = mutableSetOf<String>()
        repeat(arr.length()) { idx ->
          val item = arr.opt(idx)
          if (item is String && item.isNotEmpty()) paths.add(item)
        }
        if (paths.isNotEmpty()) {
          put(JSONArray().put(key).put(JSONArray().apply { paths.sorted().forEach { put(it) } }))
        }
      }
    }
  }

  fun exclusionsFor(context: Context, sourceId: String): Set<String> =
    getExclusions(context, sourceId).toSet()

  fun getExclusions(context: Context, sourceId: String): List<String> =
    synchronized(AndroidSyncJournal.sourceLock) {
      val prefs = context.getSharedPreferences(PREFS_NAME, 0)
      exclusionsFromJson(prefs.getString(EXCLUSIONS_KEY, null), sourceId)
    }

  fun setExclusions(context: Context, sourceId: String, paths: List<String>): List<String> {
    if (sourceId.isEmpty()) throw FilesFailure("invalid_request")
    val normalized = normalizeExclusionList(paths)
    return synchronized(AndroidSyncJournal.sourceLock) {
      val prefs = context.getSharedPreferences(PREFS_NAME, 0)
      val root = runCatching { JSONObject(prefs.getString(EXCLUSIONS_KEY, null) ?: "{}") }.getOrElse { JSONObject() }
      if (normalized.isEmpty()) {
        root.remove(sourceId)
      } else {
        root.put(sourceId, JSONArray().apply { normalized.forEach { put(it) } })
      }
      val serialized = root.toString()
      if (!FilesRunContext.stamp(prefs.edit().putString(EXCLUSIONS_KEY, serialized)).commit()) {
        throw FilesFailure("storage_failure")
      }
      normalized
    }
  }

  fun removeExclusions(context: Context, sourceId: String) =
    synchronized(AndroidSyncJournal.sourceLock) {
      val prefs = context.getSharedPreferences(PREFS_NAME, 0)
      val raw = prefs.getString(EXCLUSIONS_KEY, null) ?: return@synchronized
      val root = runCatching { JSONObject(raw) }.getOrNull() ?: return@synchronized
      if (!root.has(sourceId)) return@synchronized
      root.remove(sourceId)
      if (!FilesRunContext.stamp(prefs.edit().putString(EXCLUSIONS_KEY, root.toString())).commit()) {
        throw FilesFailure("storage_failure")
      }
    }

  private fun sourceTreeReference(context: Context, sourceId: String): String {
    val prefs = context.getSharedPreferences(PREFS_NAME, 0)
    val sources = JSONArray(prefs.getString("directorySources", "[]"))
    repeat(sources.length()) { index ->
      val row = sources.getJSONObject(index)
      if (row.getString("id") == sourceId) return row.getString("reference")
    }
    throw FilesFailure("source_changed")
  }

  private fun resolveDocumentId(
    scanner: AndroidSafSourceScanner,
    context: Context,
    treeUri: Uri,
    normalizedPath: String
  ): String {
    var currentId = DocumentsContract.getTreeDocumentId(treeUri)
    if (normalizedPath.isEmpty()) return currentId
    val resolver = context.contentResolver
    val segments = normalizedPath.split('/')
    for (segment in segments) {
      val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, currentId)
      var foundId: String? = null
      resolver.query(
        childrenUri,
        arrayOf(
          DocumentsContract.Document.COLUMN_DOCUMENT_ID,
          DocumentsContract.Document.COLUMN_DISPLAY_NAME,
          DocumentsContract.Document.COLUMN_MIME_TYPE
        ),
        null,
        null,
        null
      )?.use { cursor ->
        val idIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
        val nameIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
        val mimeIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
        while (cursor.moveToNext()) {
          val name = cursor.getString(nameIndex) ?: continue
          if (name == segment && cursor.getString(mimeIndex) == DocumentsContract.Document.MIME_TYPE_DIR) {
            foundId = cursor.getString(idIndex)
            break
          }
        }
      } ?: throw FilesFailure("source_changed")
      val nextId = foundId ?: throw FilesFailure("not_found")
      val childUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, nextId).toString()
      if (Build.VERSION.SDK_INT >= 29) scanner.checkedDocument(treeUri.toString(), childUri)
      currentId = nextId
    }
    return currentId
  }

  fun listDirectory(context: Context, sourceId: String, relativePath: String): List<Map<String, Any>> {
    val normalized = normalizeBrowsePath(relativePath)
    val treeRef = sourceTreeReference(context, sourceId)
    val scanner = AndroidSafSourceScanner(context.contentResolver)
    val treeUri = scanner.permittedTree(treeRef)
    val parentDocId = resolveDocumentId(scanner, context, treeUri, normalized)
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val entries = mutableListOf<DirectoryEntry>()
    context.contentResolver.query(
      childrenUri,
      arrayOf(
        DocumentsContract.Document.COLUMN_DISPLAY_NAME,
        DocumentsContract.Document.COLUMN_DOCUMENT_ID,
        DocumentsContract.Document.COLUMN_MIME_TYPE,
        DocumentsContract.Document.COLUMN_SIZE,
        DocumentsContract.Document.COLUMN_LAST_MODIFIED
      ),
      null,
      null,
      null
    )?.use { cursor ->
      val nameIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
      val idIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
      val mimeIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
      val sizeIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_SIZE)
      val modifiedIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
      while (cursor.moveToNext()) {
        val name = cursor.getString(nameIndex)
        val childId = cursor.getString(idIndex)
        if (name.isNullOrEmpty() || childId.isNullOrEmpty() || name == "." || name == ".." ||
          name.any { it == '/' || it == '\\' || it.isISOControl() }) {
          continue
        }
        val mime = cursor.getString(mimeIndex) ?: "application/octet-stream"
        val isDirectory = mime == DocumentsContract.Document.MIME_TYPE_DIR
        val childUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, childId).toString()
        if (Build.VERSION.SDK_INT >= 29) scanner.checkedDocument(treeRef, childUri)
        val size = if (isDirectory || cursor.isNull(sizeIndex)) 0L else maxOf(0L, cursor.getLong(sizeIndex))
        val modified = if (cursor.isNull(modifiedIndex)) 0L else maxOf(0L, cursor.getLong(modifiedIndex))
        val entryPath = if (normalized.isEmpty()) name else "$normalized/$name"
        entries.add(DirectoryEntry(name, entryPath, isDirectory, size, modified, mime))
      }
    } ?: throw FilesFailure("source_changed")
    return sortEntries(entries).map { it.toMap() }
  }

  fun getDirectorySummary(context: Context, sourceId: String, relativePath: String): Map<String, Any> {
    val normalized = normalizeBrowsePath(relativePath)
    val treeRef = sourceTreeReference(context, sourceId)
    val scanner = AndroidSafSourceScanner(context.contentResolver)
    val treeUri = scanner.permittedTree(treeRef)
    val startDocId = resolveDocumentId(scanner, context, treeUri, normalized)
    var itemCount = 0
    var totalBytes = 0L
    var truncated = false
    val visited = mutableSetOf<String>()
    val queue = ArrayDeque<Pair<String, Int>>()
    queue.add(startDocId to 0)
    while (queue.isNotEmpty() && !truncated) {
      val (docId, depth) = queue.removeFirst()
      if (!visited.add(docId) || depth >= MAX_DEPTH) continue
      val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, docId)
      context.contentResolver.query(
        childrenUri,
        arrayOf(
          DocumentsContract.Document.COLUMN_DOCUMENT_ID,
          DocumentsContract.Document.COLUMN_MIME_TYPE,
          DocumentsContract.Document.COLUMN_SIZE
        ),
        null,
        null,
        null
      )?.use { cursor ->
        val idIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
        val mimeIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_MIME_TYPE)
        val sizeIndex = cursor.getColumnIndexOrThrow(DocumentsContract.Document.COLUMN_SIZE)
        while (cursor.moveToNext()) {
          val childId = cursor.getString(idIndex) ?: continue
          val isDir = cursor.getString(mimeIndex) == DocumentsContract.Document.MIME_TYPE_DIR
          if (isDir) {
            queue.add(childId to depth + 1)
          } else {
            if (itemCount >= MAX_SUMMARY_ITEMS) {
              truncated = true
              break
            }
            itemCount += 1
            if (!cursor.isNull(sizeIndex)) totalBytes += maxOf(0L, cursor.getLong(sizeIndex))
          }
        }
      } ?: throw FilesFailure("source_changed")
    }
    return mapOf(
      "itemCount" to itemCount,
      "totalBytes" to totalBytes,
      "truncated" to truncated
    )
  }
}
