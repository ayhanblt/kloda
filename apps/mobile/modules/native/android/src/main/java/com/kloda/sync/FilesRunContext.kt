package com.kloda.sync

import android.content.Context
import android.content.SharedPreferences
import org.json.JSONArray
import java.security.MessageDigest
import java.util.UUID

internal data class FilesRunContext(val binding: String, val sources: Map<String, String>, val backupSince: Long? = null) {
  fun check(context: Context) {
    if (capture(context).binding != binding) throw FilesFailure("settings_changed")
  }

  fun totalSourceBytes(context: Context): Long {
    var total = 0L
    val scanner = AndroidSafSourceScanner(context.contentResolver)
    for ((sourceId, tree) in sources.filterValues { !AndroidPhotosSources.isPhotos(it) }) {
      val exclusions = AndroidDirectoryBrowser.exclusionsFor(context, sourceId)
      runCatching { for (file in scanner.scan(tree, excludedPaths = exclusions, sinceMs = backupSince)) total += maxOf(0L, file.size) }
    }
    val photos = AndroidPhotosSources(context)
    val seen = mutableSetOf<String>()
    for (tree in sources.values.filter { AndroidPhotosSources.isPhotos(it) }) {
      runCatching {
        for (file in photos.scan(tree, sinceMs = backupSince)) {
          if (seen.add(file.reference)) total += maxOf(0L, file.size)
        }
      }
    }
    return total
  }

  companion object {
    fun backupSince(preferences: SharedPreferences): Long? =
      (preferences.all["backupSince"] as? Long)?.takeIf { it > 0L }

    // The revision and changed values share one preferences commit, including change-away/back.
    fun stamp(editor: SharedPreferences.Editor): SharedPreferences.Editor =
      editor.putString("filesContextRevision", UUID.randomUUID().toString()).putString("backupContextRevision", UUID.randomUUID().toString())

    fun invalidate(context: Context) = synchronized(AndroidSyncJournal.sourceLock) {
      if (!context.getSharedPreferences("kloda-sync", 0).edit().putString("filesContextRevision", UUID.randomUUID().toString()).commit()) throw FilesFailure("storage_failure")
    }

    fun webdav(context: Context): FilesRunContext {
      val values = context.getSharedPreferences("kloda-sync", 0).all.toMutableMap()
      values["filesContextRevision"] = values["backupContextRevision"] ?: "legacy"
      return from(values)
    }

    fun capture(context: Context): FilesRunContext = from(context.getSharedPreferences("kloda-sync", 0).all)

    fun from(values: Map<String, *>): FilesRunContext {
      val sources = sortedMapOf<String, String>()
      for (key in listOf("directorySources", "photoSources")) {
        val raw = values[key]
        if (raw != null && raw !is String) throw FilesFailure("queue_unavailable")
        val rows = JSONArray(raw as? String ?: "[]")
        repeat(rows.length()) {
          val row = rows.getJSONObject(it)
          val id = row.get("id") as? String ?: throw FilesFailure("queue_unavailable")
          val reference = row.get("reference") as? String ?: throw FilesFailure("queue_unavailable")
          if (id.isEmpty() || reference.isEmpty() || sources.put(id, reference) != null) throw FilesFailure("queue_unavailable")
        }
      }
      val interval = values["intervalHours"] ?: 12
      val time = values["localTime"] ?: "12:00"
      val revision = values["filesContextRevision"] ?: "legacy"
      if (revision !is String || interval !in listOf(12, 24) || time !is String || !Regex("^([01]\\d|2[0-3]):[0-5]\\d$").matches(time)) {
        throw FilesFailure("queue_unavailable")
      }
      val mode = values["backupMode"] ?: if (values.containsKey("intervalHours")) "scheduled" else "live"
      if (mode !in listOf("live", "scheduled")) throw FilesFailure("queue_unavailable")
      val rawBackupSince = values["backupSince"]
      val backupSince = when (rawBackupSince) {
        null -> null
        is Long -> if (rawBackupSince > 0L) rawBackupSince else throw FilesFailure("queue_unavailable")
        else -> throw FilesFailure("queue_unavailable")
      }
      val exclusions = AndroidDirectoryBrowser.canonicalExclusions(values["directoryExclusions"])
      val canonical = JSONArray().put(revision)
        .put(interval).put(time).put(JSONArray().apply {
          sources.forEach { (id, reference) -> put(JSONArray().put(id).put(reference)) }
        }).apply {
          if (values.containsKey("backupMode")) put(mode)
          if (exclusions.length() > 0) put(exclusions)
          if (backupSince != null) put(backupSince)
        }.toString()
      val hash = MessageDigest.getInstance("SHA-256").digest(canonical.toByteArray(Charsets.UTF_8))
        .joinToString("") { "%02x".format(it) }
      return FilesRunContext(hash, sources.toMap(), backupSince)
    }
  }
}
