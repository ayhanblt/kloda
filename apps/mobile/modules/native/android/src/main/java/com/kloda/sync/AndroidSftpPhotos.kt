package com.kloda.sync

import android.content.Context
import android.os.Looper
import java.io.ByteArrayInputStream

internal class AndroidSftpPhotos(private val app: Context, private val journal: AndroidSftpJournal,
  private val profiles: AndroidSftpProfiles, private val lan: AndroidSftpLan, private val track: (SftpUpload) -> Unit = {},
  private val onItemDone: (Long) -> Unit = {}) {
  fun run(cancelled: () -> Boolean, fastCancelled: () -> Boolean = cancelled) {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SftpFailure("worker_required")
    val sources = AndroidSftpSources.capture(app, journal)
    val captured = profiles.capture() ?: throw SftpFailure("profile_missing")
    val check = {
      if (cancelled() || !profiles.current(captured)) throw SftpFailure("context_changed")
      sources.check(app, journal)
    }
    val photos = AndroidPhotosSources(app)
    val state = AndroidSftpPhotosState(journal)
    val snapshots = AndroidFilesSnapshots(app, sftp = true, checkPaused = check)
    val publisher = AndroidSftpPublisher(app, journal, profiles, lan, snapshots, check)
    val device = journal.installation()
    val seen = mutableSetOf<String>()
    for ((source, tree) in sources.sources.sources.filterValues { AndroidPhotosSources.isPhotos(it) }) {
      check()
      for (file in photos.scan(tree, sinceMs = sources.sources.backupSince)) {
        check()
        if (!seen.add(file.reference)) continue
        val metadata = photos.metadata(tree, file.reference, device, state::identity)
        if (metadata.name != file.relativePath) throw SftpFailure("source_changed")
        val revisionKey = AndroidPhotosSources.revisionKey(file.revision, metadata)
        val reliable = AndroidPhotosSources.isReliableRevision(file.revision)
        if (reliable) {
          val cached = journal.completedForUnchangedRevision(
            captured.profile.target, device, source, file.reference, "photo_manifest", revisionKey, file.size,
            pendingReferencePrefix = "${metadata.assetId}:")
          if (cached != null) {
            check(); track(cached); onItemDone(file.size); continue
          }
        }
        snapshots.openSourceForUpload(tree, file.reference).use { prepared ->
          if (metadata.name != file.relativePath || prepared.digest.size != file.size) {
            if (prepared.isStaged) snapshots.discard(FilesSnapshot(prepared.id, prepared.digest))
            throw SftpFailure("source_changed")
          }
          val current = {
            check()
            if (photos.metadata(tree, file.reference, device, state::identity) != metadata) throw SftpFailure("source_changed")
            check(); true
          }
          val validate = {
            current()
            snapshots.verifySourceUnchanged(tree, file.reference, prepared.digest, prepared.stat)
            current()
          }
          val path = "Photos/${metadata.name}"
          val job = SftpUpload(prepared.id, device, captured.profile.target, captured.context, source, "${metadata.assetId}:original",
            prepared.digest.sha256, path, prepared.id + ".snapshot", prepared.digest.sha256, prepared.digest.size, "photo_resource",
            metadata.assetId, metadata.name, "${metadata.assetId}/original", metadata.mimeType)
          val completed = try {
            publisher.publish(job, prepared.descriptor, completedSource = validate, currentSource = { !fastCancelled() })
          } finally {
            if (prepared.isStaged) snapshots.discard(FilesSnapshot(prepared.id, prepared.digest))
          }
          track(completed)
          val resource = SftpPhotoResource(completed.relativePath, "original", metadata.name, metadata.mimeType, prepared.digest.sha256, prepared.digest.size)
          val draft = SftpPhotoManifest(device, metadata.assetId, 1, listOf(resource), metadata.albums, metadata.favorite)
          val signature = AndroidFilesSnapshots.digest(ByteArrayInputStream(SftpPhotoManifestCodec.encode(draft))).sha256
          val revision = state.revision("${captured.profile.target.archiveId()}:${metadata.assetId}", signature)
          val manifest = draft.copy(revision = revision)
          SftpPhotoManifestCodec.requireReceipts(manifest, captured.profile.target, journal, source)
          val bytes = SftpPhotoManifestCodec.encode(manifest)
          val snapshot = snapshots.stageMetadata(bytes)
          try {
            val manifestJob = SftpUpload(snapshot.id, device, captured.profile.target, captured.context, source, "${metadata.assetId}:manifest",
              revision.toString(), "Photos/.manifests/${manifest.filename}", snapshot.id + ".snapshot", snapshot.digest.sha256, snapshot.digest.size,
              "photo_manifest", metadata.assetId)
            snapshots.open(snapshot.id, snapshot.digest.size).use { descriptor ->
              val manifestReceipt = publisher.publish(manifestJob, descriptor, completedSource = {
                SftpPhotoManifestCodec.requireReceipts(manifest, captured.profile.target, journal, source)
                SftpPhotoManifestCodec.resourceReceipt(resource, manifest, captured.profile.target, journal, source) ?: throw SftpFailure("manifest_invalid")
                validate()
              }, currentSource = { !fastCancelled() })
              track(manifestReceipt)
              if (reliable) journal.recordCompletedRevision(manifestReceipt, revisionKey, cacheReference = file.reference, cacheSize = file.size)
            }
            onItemDone(file.size)
          } finally {
            snapshots.discard(snapshot)
          }
        }
      }
    }
  }
}
