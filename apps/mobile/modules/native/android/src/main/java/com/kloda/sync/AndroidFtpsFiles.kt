package com.kloda.sync

import android.content.Context
import android.os.Looper

internal class AndroidFtpsFiles(private val app: Context, private val journal: AndroidFtpsJournal,
  private val profiles: AndroidFtpsProfiles, private val lan: AndroidFtpsLan, private val track: (FtpsUpload) -> Unit = {},
  private val onItemDone: (Long) -> Unit = {}) {
  fun run(cancelled: () -> Boolean, fastCancelled: () -> Boolean = cancelled) { execute(null, null, cancelled, fastCancelled) }
  fun keepBoth(original: String, request: java.util.UUID, cancelled: () -> Boolean): FtpsUpload =
    execute(original, request, cancelled, cancelled) ?: throw FtpsFailure("source_unavailable")
  private fun execute(original: String?, request: java.util.UUID?, cancelled: () -> Boolean, fastCancelled: () -> Boolean): FtpsUpload? {
    if (Looper.myLooper() == Looper.getMainLooper()) throw FtpsFailure("worker_required")
    val installation = journal.installation()
    val sources = AndroidFtpsSources.capture(app, journal)
    val captured = profiles.capture() ?: throw FtpsFailure("profile_missing")
    val check = {
      if (cancelled() || !profiles.current(captured)) throw FtpsFailure("context_changed")
      sources.check(app, journal)
    }
    val copies = AndroidFtpsCopyRequests(journal)
    val review = original?.let { journal.reviewJob(it, captured.profile.target) }
    if (review != null && review.kind != "file") throw FtpsFailure("manifest_invalid")
    val snapshots = AndroidFilesSnapshots(app, ftps = true, checkPaused = check)
    if (original != null && request != null) copies.result(request, original, captured.profile.target)?.let { prior ->
      check()
      val download = AndroidFtpsDownload(app, journal, profiles, lan, snapshots, check)
      snapshots.discard(download.stage(prior.id)); check(); return prior
    }
    val publisher = AndroidFtpsPublisher(app, journal, profiles, lan, snapshots, check)
    val scanner = AndroidSafSourceScanner(app.contentResolver)
    for ((source, tree) in sources.sources.sources.filterValues { !AndroidPhotosSources.isPhotos(it) }) {
      if (review != null && review.source != source) continue
      check()
      val exclusions = AndroidDirectoryBrowser.exclusionsFor(app, source)
      val sinceMs = if (review == null) sources.sources.backupSince else null
      for (file in scanner.scan(tree, excludedPaths = exclusions, sinceMs = sinceMs)) {
        if (review != null && review.reference != file.reference) continue
        check()
        val base = "Files/${file.relativePath}"
        val reliable = review == null && AndroidPhotosSources.isReliableRevision(file.revision)
        if (reliable) {
          val cached = journal.completedForUnchangedRevision(
            captured.profile.target, installation, source, file.reference, "file", file.revision, file.size, base)
          if (cached != null) {
            check(); track(cached); onItemDone(file.size); continue
          }
        }
        snapshots.openSourceForUpload(tree, file.reference).use { prepared ->
          val path = if (review == null) base else AndroidFtpsCopyRequests.path(base, prepared.digest.sha256, prepared.id)
          val job = FtpsUpload(prepared.id, installation, captured.profile.target, captured.context, source, file.reference,
            prepared.digest.sha256, path, prepared.id + ".snapshot", prepared.digest.sha256,
            prepared.digest.size, "file", null, file.relativePath.substringAfterLast('/'), file.relativePath)
          if (original != null && request != null) { check(); copies.reserve(request, original, job) }
          try {
            // Full source hashing is bounded to preparation and stat/fallback verification at completion.
            val completed = publisher.publish(job, prepared.descriptor, reuseKnown = review == null, completedSource = {
              check(); snapshots.checkAccess(tree, file.reference)
              snapshots.verifySourceUnchanged(tree, file.reference, prepared.digest, prepared.stat)
              check(); true
            }) { !fastCancelled() }
            track(completed)
            if (reliable) journal.recordCompletedRevision(completed, file.revision)
            if (review == null) onItemDone(file.size)
            if (prepared.isStaged && (completed.id != job.id || journal.state(job).completed)) {
              snapshots.discard(FilesSnapshot(prepared.id, prepared.digest))
            }
            if (review != null) return completed
          } catch (error: Throwable) {
            if (prepared.isStaged && runCatching { journal.state(job).completed }.getOrDefault(true)) {
              snapshots.discard(FilesSnapshot(prepared.id, prepared.digest))
            }
            throw error
          }
        }
      }
    }
    return null
  }
}
