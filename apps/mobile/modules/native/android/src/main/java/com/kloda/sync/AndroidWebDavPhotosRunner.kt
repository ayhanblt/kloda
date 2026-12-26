package com.kloda.sync

import android.content.Context
import java.io.ByteArrayInputStream
import java.util.Locale

internal class AndroidWebDavPhotosRunner(private val context: Context, private val publisher: AndroidWebDavPublisher,
  private val onItemDone: (Long) -> Unit = {}, private val maxConcurrency: Int = 1) {
  private val photos = AndroidPhotosSources(context)
  var errorCode: String? = null
    private set
  fun run(sources: Map<String, String>, sinceMs: Long? = null) {
    AndroidPhotoManifestJournal(context).use { identities ->
      val seen = mutableSetOf<String>()
      for ((source, tree) in sources.filterValues { AndroidPhotosSources.isPhotos(it) }) {
        publisher.check()
        val executor = AndroidWebDavParallelExecutor(maxConcurrency)
        var drained = false
        try {
          for (file in photos.scan(tree, sinceMs = sinceMs)) {
            publisher.check()
            if (!seen.add(file.reference)) continue
            val metadata: PhotoSourceMetadata
            val revisionKey: String
            val manifestIdentity: String
            val reliable = AndroidPhotosSources.isReliableRevision(file.revision)
            val cached: WebDavUpload?
            try {
              metadata = photos.metadata(tree, file.reference, identities)
              if (metadata.name != file.relativePath) throw FilesFailure("source_changed")
              revisionKey = AndroidPhotosSources.revisionKey(file.revision, metadata)
              manifestIdentity = "photos:${metadata.sourceDeviceId}:${metadata.assetId}:manifest"
              cached = if (reliable) {
                publisher.journal.completedForUnchangedRevision(
                  publisher.target, source, file.reference, revisionKey, file.size,
                  sourceIdentity = manifestIdentity, extraPendingReferences = listOf("Photos/${metadata.name}"))
              } else null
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
            executor.submit(
              conflictKey = metadata.name.lowercase(Locale.ROOT),
              heavy = file.size > AndroidWebDavParallelExecutor.HEAVY_THRESHOLD_BYTES,
            ) {
              publishUncached(source, tree, file, identities, metadata, revisionKey, manifestIdentity, reliable)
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
  }
  private fun publishUncached(source: String, tree: String, file: QueuedSourceFile, identities: AndroidPhotoManifestJournal,
    metadata: PhotoSourceMetadata, revisionKey: String, manifestIdentity: String, reliable: Boolean) {
    val target = publisher.target
    publisher.snapshots.openSourceForUpload(tree, file.reference).use { prepared ->
      val digest = prepared.digest
      if (metadata.name != file.relativePath || digest.size != file.size) {
        if (prepared.isStaged) publisher.snapshots.discard(FilesSnapshot(prepared.id, digest))
        throw FilesFailure("source_changed")
      }
      val path = "Photos/${metadata.name}"
      val validate = {
        publisher.check()
        if (photos.metadata(tree, file.reference, identities) != metadata) throw FilesFailure("source_changed")
        publisher.snapshots.verifySourceUnchanged(tree, file.reference, digest, prepared.stat)
        publisher.check()
      }
      var prepareInvoked = false
      val published = try {
        publisher.publish(source, path, path, file.revision, digest, "photos:${metadata.sourceDeviceId}:${metadata.assetId}:original",
          prepare = { prepareInvoked = true; FilesSnapshot(prepared.id, digest) }, validate = validate, kind = "photo_resource",
          directDescriptor = prepared.descriptor, freshlyPrepared = true)
      } finally {
        if (prepared.isStaged && !prepareInvoked) publisher.snapshots.discard(FilesSnapshot(prepared.id, digest))
      }
      val resource = WebDavPhotoResource(publisher.journal.publications.read(published), "original", metadata.name, metadata.mimeType, digest.sha256, digest.size)
      val draft = WebDavPhotoManifest(metadata.sourceDeviceId, metadata.assetId, 1, listOf(resource), metadata.albums, metadata.favorite)
      val signature = AndroidFilesSnapshots.digest(ByteArrayInputStream(WebDavPhotoManifestCodec.encode(draft))).sha256
      val revision = publisher.journal.photoRevision("$target:${metadata.assetId}", signature)
      val manifest = draft.copy(revision = revision)
      WebDavPhotoManifestCodec.requireReceipts(manifest, target, publisher.journal, source)
      val bytes = WebDavPhotoManifestCodec.encode(manifest)
      val hash = AndroidFilesSnapshots.digest(ByteArrayInputStream(bytes))
      val manifestPath = "Photos/.manifests/${manifest.filename}"
      val manifestCompleted = publisher.publish(source, manifestPath, manifestPath, revision.toString(), hash, manifestIdentity,
        { publisher.snapshots.stageMetadata(bytes) }, {
          validate()
          WebDavPhotoManifestCodec.requireReceipts(manifest, target, publisher.journal, source)
          publisher.journal.photoReceipt(target, source, resource.relativePath,
            "photos:${metadata.sourceDeviceId}:${metadata.assetId}:${resource.role}", resource.sha256, resource.size) ?: throw FilesFailure("manifest_invalid")
        }, kind = "photo_manifest", freshlyPrepared = true)
      if (reliable) publisher.journal.recordCompletedRevision(manifestCompleted, revisionKey, cacheReference = file.reference, cacheSize = file.size)
      onItemDone(file.size)
    }
  }
}
