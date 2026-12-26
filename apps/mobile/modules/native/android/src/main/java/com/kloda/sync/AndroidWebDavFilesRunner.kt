package com.kloda.sync

import android.content.Context

internal class AndroidWebDavFilesRunner(private val context: Context, private val publisher: AndroidWebDavPublisher,
  private val onItemDone: (Long) -> Unit = {}) {
  private val scanner = AndroidSafSourceScanner(context.contentResolver)
  private val snapshots = publisher.snapshots
  private val check = publisher.check
  var errorCode: String? = null
    private set
  fun cancel() = publisher.cancel()
  fun run(sources: Map<String, String>) {
    for ((source, tree) in sources.filterValues { !AndroidPhotosSources.isPhotos(it) }) {
      check()
      try {
        val exclusions = AndroidDirectoryBrowser.exclusionsFor(context, source)
        for (file in scanner.scan(tree, excludedPaths = exclusions)) {
          check()
          try { publish(file, source, tree) }
          catch (error: FilesFailure) {
            if (error.code in setOf("cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full")) throw error
            errorCode = error.code
          }
        }
      } catch (error: FilesFailure) {
        if (error.code in setOf("cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full")) throw error
        errorCode = error.code
      }
    }
  }
  private fun publish(file: QueuedSourceFile, source: String, tree: String) {
    val path = "Files/${file.relativePath}"
    val sourceIdentity = "files:" + AndroidWebDavProfile.encode(java.security.MessageDigest.getInstance("SHA-256").digest(org.json.JSONArray().put(tree).put(file.reference).toString().toByteArray(Charsets.UTF_8)))
    val reliable = AndroidPhotosSources.isReliableRevision(file.revision)
    if (reliable) {
      val cached = publisher.journal.completedForUnchangedRevision(publisher.target, source, file.reference, file.revision, file.size, path, sourceIdentity)
      if (cached != null) {
        publisher.trackCompleted(cached)
        onItemDone(file.size)
        return
      }
    }
    snapshots.openSourceForUpload(tree, file.reference).use { prepared ->
      if (prepared.digest.size != file.size) {
        if (prepared.isStaged) snapshots.discard(FilesSnapshot(prepared.id, prepared.digest))
        throw FilesFailure("source_changed")
      }
      var prepareInvoked = false
      try {
        val completed = publisher.publish(
          source, file.reference, path, file.revision, prepared.digest, sourceIdentity,
          prepare = { prepareInvoked = true; FilesSnapshot(prepared.id, prepared.digest) },
          validate = {
            check(); snapshots.checkAccess(tree, file.reference)
            snapshots.verifySourceUnchanged(tree, file.reference, prepared.digest, prepared.stat)
            check()
          },
          directDescriptor = prepared.descriptor,
          freshlyPrepared = true,
        )
        if (reliable) publisher.journal.recordCompletedRevision(completed, file.revision)
        onItemDone(file.size)
      } finally {
        if (prepared.isStaged && !prepareInvoked) snapshots.discard(FilesSnapshot(prepared.id, prepared.digest))
      }
    }
  }
}
