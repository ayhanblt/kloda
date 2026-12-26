package com.kloda.sync

import android.content.Context
import java.io.ByteArrayInputStream

internal class AndroidWebDavPhotosRunner(private val context: Context, private val publisher: AndroidWebDavPublisher,
  private val onItemDone: (Long) -> Unit = {}) {
  private val photos = AndroidPhotosSources(context)
  var errorCode: String? = null
    private set
  fun run(sources: Map<String, String>) {
    AndroidPhotoManifestJournal(context).use { identities ->
      val seen = mutableSetOf<String>()
      for ((source, tree) in sources.filterValues { AndroidPhotosSources.isPhotos(it) }) {
        publisher.check()
        try {
          for (file in photos.scan(tree)) {
            publisher.check()
            if (!seen.add(file.reference)) continue
            try { publish(source, tree, file, identities) }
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
  }
  private fun publish(source: String, tree: String, file: QueuedSourceFile, identities: AndroidPhotoManifestJournal) {
    val metadata = photos.metadata(tree, file.reference, identities)
    if (metadata.name != file.relativePath) throw FilesFailure("source_changed")
    val target = publisher.target
    val revisionKey = AndroidPhotosSources.revisionKey(file.revision, metadata)
    val manifestIdentity = "photos:${metadata.sourceDeviceId}:${metadata.assetId}:manifest"
    val reliable = AndroidPhotosSources.isReliableRevision(file.revision)
    if (reliable) {
      val cached = publisher.journal.completedForUnchangedRevision(
        target, source, file.reference, revisionKey, file.size,
        sourceIdentity = manifestIdentity, extraPendingReferences = listOf("Photos/${metadata.name}"))
      if (cached != null) {
        publisher.trackCompleted(cached)
        onItemDone(file.size)
        return
      }
    }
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
