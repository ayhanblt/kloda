package com.kloda.sync

import android.content.Context
import java.util.Locale

internal class AndroidWebDavFilesRunner(private val context: Context, private val publisher: AndroidWebDavPublisher,
  private val onItemDone: (Long) -> Unit = {}, private val maxConcurrency: Int = 1) {
  private val scanner = AndroidSafSourceScanner(context.contentResolver)
  private val snapshots = publisher.snapshots
  private val check = publisher.check
  var errorCode: String? = null
    private set
  fun cancel() = publisher.cancel()
  fun run(sources: Map<String, String>, sinceMs: Long? = null) {
    for ((source, tree) in sources.filterValues { !AndroidPhotosSources.isPhotos(it) }) {
      check()
      val executor = AndroidWebDavParallelExecutor(maxConcurrency)
      var drained = false
      try {
        val exclusions = AndroidDirectoryBrowser.exclusionsFor(context, source)
        for (file in scanner.scan(tree, excludedPaths = exclusions, sinceMs = sinceMs)) {
          check()
          val path = "Files/${file.relativePath}"
          val sourceIdentity = "files:" + AndroidWebDavProfile.encode(java.security.MessageDigest.getInstance("SHA-256").digest(org.json.JSONArray().put(tree).put(file.reference).toString().toByteArray(Charsets.UTF_8)))
          val reliable = AndroidPhotosSources.isReliableRevision(file.revision)
          if (reliable) {
            val cached = try {
              publisher.journal.completedForUnchangedRevision(publisher.target, source, file.reference, file.revision, file.size, path, sourceIdentity)
            } catch (error: FilesFailure) {
              if (error.code in setOf("cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full")) throw error
              errorCode = error.code
              continue
            }
            if (cached != null) {
              try {
                publisher.trackCompleted(cached)
                onItemDone(file.size)
              } catch (error: FilesFailure) {
                if (error.code in setOf("cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full")) throw error
                errorCode = error.code
              }
              continue
            }
          }
          executor.submit(
            conflictKey = file.relativePath.lowercase(Locale.ROOT),
            heavy = file.size > AndroidWebDavParallelExecutor.HEAVY_THRESHOLD_BYTES,
          ) {
            publishUncached(file, source, tree, path, sourceIdentity, reliable)
          }
        }
        drained = true
        executor.awaitAll()
      } catch (error: FilesFailure) {
        if (error.code in setOf("cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full")) throw error
        errorCode = error.code
      } finally {
        if (!drained) runCatching { executor.awaitAll() }
        executor.errorCode?.let { errorCode = it }
      }
    }
  }
  private fun publishUncached(file: QueuedSourceFile, source: String, tree: String, path: String, sourceIdentity: String, reliable: Boolean) {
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
