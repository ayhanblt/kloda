package com.kloda.sync

import android.Manifest
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal data class PhotoSourceMetadata(val sourceDeviceId: String, val assetId: String, val name: String,
  val mimeType: String, val albums: List<PhotoAlbum>, val favorite: Boolean?)

internal class AndroidPhotosSources(private val context: Context) {
  companion object {
    const val library = "photos:library"
    private const val albumPrefix = "photos:album:"
    fun isPhotos(reference: String): Boolean = reference.startsWith("photos:")
    fun isReliableRevision(revision: String): Boolean =
      revision.substringAfterLast(':', "").toLongOrNull()?.let { it > 0L } == true
    fun effectiveTimestampMs(dateTakenMs: Long?, dateModifiedSec: Long?, dateAddedSec: Long?): Long? {
      val taken = dateTakenMs?.takeIf { it > 0L }
      if (taken != null) return taken
      val modified = dateModifiedSec?.takeIf { it > 0L }?.let { if (it <= Long.MAX_VALUE / 1000L) it * 1000L else Long.MAX_VALUE }
      if (modified != null) return modified
      return dateAddedSec?.takeIf { it > 0L }?.let { if (it <= Long.MAX_VALUE / 1000L) it * 1000L else Long.MAX_VALUE }
    }
    fun matchesBackupSince(dateTakenMs: Long?, dateModifiedSec: Long?, dateAddedSec: Long?, sinceMs: Long?): Boolean {
      if (sinceMs == null) return true
      val effective = effectiveTimestampMs(dateTakenMs, dateModifiedSec, dateAddedSec) ?: return true
      return effective >= sinceMs
    }
    fun revisionKey(fileRevision: String, metadata: PhotoSourceMetadata): String {
      val digest = java.security.MessageDigest.getInstance("SHA-256")
      fun feed(value: String) {
        val bytes = value.toByteArray(Charsets.UTF_8)
        digest.update(bytes.size.toString().toByteArray(Charsets.UTF_8))
        digest.update(':'.code.toByte())
        digest.update(bytes)
        digest.update('\n'.code.toByte())
      }
      feed(metadata.name)
      feed(metadata.mimeType)
      feed(metadata.favorite?.toString() ?: "null")
      feed(metadata.albums.size.toString())
      metadata.albums.forEach { album ->
        feed(album.id)
        feed(album.name)
      }
      val sig = digest.digest().joinToString("") { "%02x".format(it) }
      return "$fileRevision:$sig"
    }
    fun requiredPermissions(sdk: Int): Array<String> = buildList {
      if (sdk >= 33) {
        add(Manifest.permission.READ_MEDIA_IMAGES); add(Manifest.permission.READ_MEDIA_VIDEO)
      } else add(Manifest.permission.READ_EXTERNAL_STORAGE)
      if (sdk >= 29) add(Manifest.permission.ACCESS_MEDIA_LOCATION)
    }.toTypedArray()
    fun requestPermissions(sdk: Int): Array<String> = requiredPermissions(sdk) +
      if (sdk >= 34) arrayOf(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) else emptyArray()
    // Selected-only access cannot prove a complete library or album; never turn it into one.
    inline fun hasFullAccess(sdk: Int, granted: (String) -> Boolean): Boolean {
      val media = if (sdk >= 33) granted(Manifest.permission.READ_MEDIA_IMAGES) && granted(Manifest.permission.READ_MEDIA_VIDEO)
        else granted(Manifest.permission.READ_EXTERNAL_STORAGE)
      return media && (sdk < 29 || granted(Manifest.permission.ACCESS_MEDIA_LOCATION))
    }
    fun albumReferenceFor(id: String): String {
      val fields = id.split(':', limit = 2)
      if (fields.size != 2 || fields.any { it.isEmpty() }) throw FilesFailure("source_changed")
      return "$albumPrefix$id"
    }
    private fun albumReference(id: String): String = albumReferenceFor(id)
  }

  private val preferences get() = context.getSharedPreferences("kloda-sync", 0)
  private val collections = listOf(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, MediaStore.Video.Media.EXTERNAL_CONTENT_URI)
  fun hasAccess(): Boolean = hasFullAccess(Build.VERSION.SDK_INT) { context.checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED }
  private fun checkPermission() { if (!hasAccess()) throw FilesFailure("source_permission_lost") }
  internal fun albumScope(source: String): Pair<String?, Array<String>?> {
    if (source == library) return null to null
    if (!source.startsWith(albumPrefix)) throw FilesFailure("source_permission_lost")
    val id = source.removePrefix(albumPrefix)
    albumReference(id)
    val (volume, folder) = id.split(':', limit = 2).map(Uri::decode)
    return if (Build.VERSION.SDK_INT >= 29) {
      "${MediaStore.MediaColumns.VOLUME_NAME}=? AND ${MediaStore.MediaColumns.RELATIVE_PATH}=?" to arrayOf(volume, folder)
    } else {
      if (volume != "legacy") throw FilesFailure("source_permission_lost")
      val escaped = folder.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
      "${MediaStore.MediaColumns.DATA} LIKE ? ESCAPE '\\' AND ${MediaStore.MediaColumns.DATA} NOT LIKE ? ESCAPE '\\'" to
        arrayOf("$escaped/%", "$escaped/%/%")
    }
  }

  private fun folderColumns(): Array<String> = if (Build.VERSION.SDK_INT >= 29)
    arrayOf(MediaStore.MediaColumns.VOLUME_NAME, MediaStore.MediaColumns.RELATIVE_PATH)
  else arrayOf(MediaStore.MediaColumns.DATA)

  private fun albumId(cursor: Cursor): String? {
    val volume = if (Build.VERSION.SDK_INT >= 29) cursor.getString(0) else "legacy"
    val folder = if (Build.VERSION.SDK_INT >= 29) cursor.getString(1) else cursor.getString(0)?.substringBeforeLast('/', "")
    if (volume.isNullOrEmpty() || folder.isNullOrEmpty()) return null
    return "${Uri.encode(volume)}:${Uri.encode(folder)}"
  }

  fun load(): List<Map<String, String>> = synchronized(AndroidSyncJournal.sourceLock) {
    val sources = JSONArray(preferences.getString("photoSources", "[]"))
    List(sources.length()) { index ->
      val source = sources.getJSONObject(index)
      mapOf("displayName" to source.getString("displayName"), "id" to source.getString("id"),
        "kind" to "photos", "reference" to source.getString("reference"))
    }
  }

  fun selectLibrary(): Map<String, String> = save(library, "Photos")
  fun selectAlbum(id: String): Map<String, String>? {
    val reference = albumReference(id)
    val album = albums().firstOrNull { it["id"] == id } ?: return null
    return save(reference, album.getValue("displayName") as String)
  }

  private fun save(reference: String, name: String): Map<String, String> = synchronized(AndroidSyncJournal.sourceLock) {
    checkPermission()
    val sources = load()
    sources.firstOrNull { it["reference"] == reference } ?: run {
      val source = mapOf("displayName" to name, "id" to UUID.randomUUID().toString(), "kind" to "photos", "reference" to reference)
      val values = JSONArray().apply { sources.forEach { put(JSONObject(it)) }; put(JSONObject(source)) }
      if (!FilesRunContext.stamp(preferences.edit().putString("photoSources", values.toString())).commit()) throw FilesFailure("storage_failure")
      source
    }
  }

  fun remove(id: String) = synchronized(AndroidSyncJournal.sourceLock) {
    val sources = load()
    val remaining = JSONArray().apply { sources.filter { it["id"] != id }.forEach { put(JSONObject(it)) } }
    if (sources.any { it["id"] == id } && !FilesRunContext.stamp(preferences.edit().putString("photoSources", remaining.toString())).commit()) throw FilesFailure("storage_failure")
    AndroidSyncJournal(context).use { it.removeSource(id) }
  }

  private data class BucketAccumulator(
    val id: String,
    var displayName: String,
    var relativePath: String,
    var itemCount: Int = 0,
    var totalBytes: Long = 0L,
    var latestModified: Long = -1L,
    var coverRowId: Long = -1L,
    var coverAssetId: String = ""
  )

  fun listMediaBuckets(): List<Map<String, Any>> = albums()

  fun albums(): List<Map<String, Any>> {
    checkPermission()
    val buckets = linkedMapOf<String, BucketAccumulator>()
    val extraColumns = arrayOf(
      MediaStore.Images.Media.BUCKET_DISPLAY_NAME,
      MediaStore.MediaColumns._ID,
      MediaStore.MediaColumns.SIZE,
      MediaStore.MediaColumns.DATE_MODIFIED
    )
    val projection = folderColumns() + extraColumns
    val folderCount = folderColumns().size
    val nameIndex = folderCount
    val idIndex = folderCount + 1
    val sizeIndex = folderCount + 2
    val modifiedIndex = folderCount + 3
    for (collection in collections) {
      query(collection, projection, null, null, null).use { cursor ->
        while (cursor.moveToNext()) {
          checkPermission()
          val id = albumId(cursor) ?: continue
          val name = cursor.getString(nameIndex)
          if (name.isNullOrBlank()) continue
          val folder = if (Build.VERSION.SDK_INT >= 29) cursor.getString(1).orEmpty()
          else cursor.getString(0)?.substringBeforeLast('/', "").orEmpty()
          val rowId = cursor.getLong(idIndex)
          val size = if (cursor.isNull(sizeIndex)) 0L else maxOf(0L, cursor.getLong(sizeIndex))
          val modified = if (cursor.isNull(modifiedIndex)) 0L else maxOf(0L, cursor.getLong(modifiedIndex))
          val entry = buckets.getOrPut(id) { BucketAccumulator(id, name, folder) }
          entry.displayName = name
          if (entry.relativePath.isEmpty() && folder.isNotEmpty()) entry.relativePath = folder
          entry.itemCount += 1
          entry.totalBytes += size
          if (modified > entry.latestModified || (modified == entry.latestModified && rowId > entry.coverRowId)) {
            entry.latestModified = modified
            entry.coverRowId = rowId
            entry.coverAssetId = ContentUris.withAppendedId(collection, rowId).toString()
          }
        }
      }
    }
    checkPermission()
    return buckets.values
      .sortedBy { it.displayName }
      .map { bucket ->
        mapOf(
          "id" to bucket.id,
          "displayName" to bucket.displayName,
          "relativePath" to bucket.relativePath,
          "itemCount" to bucket.itemCount,
          "totalBytes" to bucket.totalBytes,
          "latestModified" to maxOf(0L, bucket.latestModified),
          "coverAssetId" to bucket.coverAssetId
        )
      }
  }

  fun scan(source: String, cancellation: CancellationSignal? = null, sinceMs: Long? = null): Sequence<QueuedSourceFile> = sequence {
    checkPermission()
    val (selection, args) = albumScope(source)
    for (collection in collections) {
      query(collection, arrayOf(MediaStore.MediaColumns._ID, MediaStore.MediaColumns.DISPLAY_NAME,
        MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED, "datetaken",
        MediaStore.MediaColumns.DATE_ADDED),
        selection, args, cancellation).use { cursor ->
        while (cursor.moveToNext()) {
          cancellation?.throwIfCanceled(); checkPermission()
          val name = cursor.getString(1)
          if (name.isNullOrEmpty() || name == "." || name == ".." || name.any { it == '/' || it == '\\' || it.isISOControl() }) {
            throw FilesFailure("backup_path_rejected")
          }
          val size = cursor.getLong(2)
          if (size < 0) throw FilesFailure("source_changed")
          val dateModified = if (cursor.isNull(3)) null else cursor.getLong(3)
          val dateTaken = if (cursor.isNull(4)) null else cursor.getLong(4)
          val dateAdded = if (cursor.isNull(5)) null else cursor.getLong(5)
          if (!matchesBackupSince(dateTaken, dateModified, dateAdded, sinceMs)) continue
          yield(QueuedSourceFile(ContentUris.withAppendedId(collection, cursor.getLong(0)).toString(), name,
            "$size:${dateModified ?: 0L}", size))
        }
      }
    }
    checkPermission()
  }

  fun metadata(source: String, reference: String, journal: AndroidPhotoManifestJournal): PhotoSourceMetadata =
    metadata(source, reference, journal.sourceDeviceId(), journal::identity)

  fun metadata(source: String, reference: String, device: String, identity: (String, String) -> String): PhotoSourceMetadata {
    checkedMedia(source, reference)
    val projection = folderColumns() + arrayOf(MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.MIME_TYPE,
      MediaStore.Images.Media.BUCKET_DISPLAY_NAME, MediaStore.MediaColumns.DATE_ADDED) +
      if (Build.VERSION.SDK_INT >= 30) arrayOf(MediaStore.MediaColumns.GENERATION_ADDED, MediaStore.MediaColumns.IS_FAVORITE) else emptyArray()
    val result = query(Uri.parse(reference), projection, null, null, null).use { cursor ->
      if (!cursor.moveToFirst()) throw FilesFailure("source_changed")
      fun text(column: String): String? = cursor.getString(cursor.getColumnIndexOrThrow(column))
      fun number(column: String): Long = cursor.getLong(cursor.getColumnIndexOrThrow(column))
      val name = text(MediaStore.MediaColumns.DISPLAY_NAME) ?: throw FilesFailure("source_changed")
      val mime = text(MediaStore.MediaColumns.MIME_TYPE) ?: throw FilesFailure("source_changed")
      if (!PhotoManifestCodec.validName(name)) throw FilesFailure("backup_path_rejected")
      val folder = albumId(cursor)
      val albums = if (folder == null) emptyList() else {
        val title = text(MediaStore.Images.Media.BUCKET_DISPLAY_NAME) ?: throw FilesFailure("source_changed")
        if (!PhotoManifestCodec.validName(title)) throw FilesFailure("backup_path_rejected")
        listOf(PhotoAlbum(identity("album", folder), title))
      }
      val birth = number(MediaStore.MediaColumns.DATE_ADDED).toString() +
        if (Build.VERSION.SDK_INT >= 30) ":${number(MediaStore.MediaColumns.GENERATION_ADDED)}" else ""
      val volume = if (Build.VERSION.SDK_INT >= 29) text(MediaStore.MediaColumns.VOLUME_NAME) ?: throw FilesFailure("source_changed") else "legacy"
      val version = if (Build.VERSION.SDK_INT >= 29) MediaStore.getVersion(context, volume) else MediaStore.getVersion(context)
      val favorite = if (Build.VERSION.SDK_INT >= 30) when (number(MediaStore.MediaColumns.IS_FAVORITE)) {
        0L -> false; 1L -> true; else -> throw FilesFailure("source_changed")
      } else null
      // Local database birth/version avoids treating a reused MediaStore row ID as a portable identity.
      PhotoSourceMetadata(device, identity("asset", "$version|$volume|$reference|$birth"),
        name, mime, albums, favorite)
    }
    checkPermission()
    return result
  }

  fun checkedMedia(source: String, reference: String): Uri {
    checkPermission()
    val (scope, scopeArgs) = albumScope(source)
    val uri = Uri.parse(reference)
    val collection = collections.firstOrNull { candidate ->
      uri.scheme == "content" && uri.authority == candidate.authority && uri.query == null && uri.fragment == null &&
        uri.pathSegments.size == candidate.pathSegments.size + 1 && candidate.pathSegments.indices.all { uri.pathSegments[it] == candidate.pathSegments[it] } &&
        uri.lastPathSegment?.toLongOrNull()?.let { it >= 0 } == true
    } ?: throw FilesFailure("source_permission_lost")
    val selection = "${MediaStore.MediaColumns._ID}=?" + if (scope != null) " AND ($scope)" else ""
    val args = arrayOf(uri.lastPathSegment!!) + (scopeArgs ?: emptyArray())
    query(collection, arrayOf(MediaStore.MediaColumns._ID), selection, args, null).use {
      if (!it.moveToFirst()) throw FilesFailure("source_changed")
    }
    checkPermission()
    return if (Build.VERSION.SDK_INT >= 29) MediaStore.setRequireOriginal(uri) else uri
  }

  private fun query(uri: Uri, projection: Array<String>, selection: String?, args: Array<String>?, cancellation: CancellationSignal?): Cursor {
    val visible = buildString {
      selection?.let { append("($it)") }
      if (Build.VERSION.SDK_INT >= 29) {
        if (isNotEmpty()) append(" AND ")
        append("${MediaStore.MediaColumns.IS_PENDING}=0")
      }
      if (Build.VERSION.SDK_INT >= 30) {
        if (isNotEmpty()) append(" AND ")
        append("${MediaStore.MediaColumns.IS_TRASHED}=0")
      }
    }.ifEmpty { null }
    try {
      return context.contentResolver.query(uri, projection, visible, args, null, cancellation) ?: throw FilesFailure("source_changed")
    } catch (_: SecurityException) { throw FilesFailure("source_permission_lost") }
  }
}
