package com.kloda.sync

import android.content.Context
import android.database.sqlite.SQLiteException
import android.os.CancellationSignal
import java.util.concurrent.atomic.AtomicBoolean

internal class AndroidFilesQueue(private val context: Context, private val onStopped: (Thread) -> Unit = {}, private val mayRun: () -> Boolean) {
  private val lock = Any()
  private val journal = AndroidSyncJournal(context)
  private val runs = AndroidFilesRunJournal(journal, context)
  private val stopped = AtomicBoolean(true)
  private val snapshots = AndroidFilesSnapshots(context) { checkPaused() }
  private val manifests = AndroidPhotoManifestPublisher(context, journal, snapshots, { checkPaused() }, { sources() })
  @Volatile private var worker: Thread? = null
  @Volatile private var errorCode: String? = null
  @Volatile private var transportMode: String? = null
  @Volatile private var activeRun: String? = null
  @Volatile private var activeRecord: String? = null
  @Volatile private var activeContext: FilesRunContext? = null
  @Volatile private var pauseCode = "paused"
  @Volatile private var scanCancellation: CancellationSignal? = null

  fun start(record: String, owner: Long, rebackup: String? = null, expectedBinding: String? = null): Map<String, Any> = synchronized(lock) {
    if (worker?.isAlive == true) {
      if (activeRecord != record) throw FilesFailure("denied")
      if (rebackup != null) throw FilesFailure("backup_busy")
      return@synchronized status()
    }
    val run = synchronized(AndroidSyncJournal.sourceLock) {
      val snapshot = FilesRunContext.capture(context)
      if (expectedBinding != null && snapshot.binding != expectedBinding) throw FilesFailure("settings_changed")
      runs.begin(record, rebackup, snapshot.binding).also { activeContext = snapshot }
    }
    activeRun = run.id
    stopped.set(false); snapshots.resetCancel(); pauseCode = "paused"; errorCode = null; transportMode = null; activeRecord = record
    if (rebackup == null) runCatching { AndroidBackupScheduler.clearExecutionError(context) }
    val observed = status()
    worker = Thread({ AndroidFilesRunWorker(runs, journal, ::checkPaused, ::failureCode,
      { errorCode = it }, { errorCode }, { stopped.set(true) }) { retained ->
      run(retained.record, owner, retained.rebackup)
    }.execute(run)
      onStopped(Thread.currentThread())
    }, "kloda-files-queue").also { it.start() }
    observed
  }

  fun awaitStopped() {
    val retained = worker
    if (retained != null && retained !== Thread.currentThread()) retained.join()
  }

  fun running(): Boolean = worker?.isAlive == true

  fun clearPeerState() = synchronized(lock) {
    if (worker?.isAlive != true) {
      activeRecord = null
      activeRun = null
      errorCode = null
      transportMode = null
    }
  }

  fun status(): Map<String, Any> {
    val binding = FilesRunContext.capture(context).binding
    runs.invalidate(binding)
    val running = worker?.isAlive == true
    val currentRecord = activeRecord ?: runCatching { AndroidBackupDestinations.currentPairedRecordId(context) }.getOrNull()
    val files = journal.status(running, if (currentRecord != null || running) errorCode else null, currentRecord, filterByRecord = true)
    val photos = manifests.status(currentRecord, filterByRecord = true)
    @Suppress("UNCHECKED_CAST")
    val jobs = (photos + (files["jobs"] as List<Map<String, Any>>)).take(100)
    val (manifestCount, manifestAck, manifestTotal) = manifests.totals(currentRecord, filterByRecord = true)
    val total = (files["totalJobs"] as String).toLong() + manifestCount
    val completedJobs = (files["completedJobs"] as String).toLong()
    val acknowledgedBytes = (files["acknowledgedBytes"] as String).toLong() + manifestAck
    val totalBytes = (files["totalBytes"] as String).toLong() + manifestTotal
    val run = currentRecord?.let { runs.latest(it)?.takeIf { r -> r.visibleFor(binding) }?.view(running) }
    val mode = if (currentRecord != null || running) transportMode else null
    return files + (if (run == null) emptyMap() else mapOf("run" to run)) +
      (if (mode == null) emptyMap() else mapOf("transportMode" to mode)) + mapOf(
      "jobs" to jobs,
      "totalJobs" to total.toString(),
      "completedJobs" to completedJobs.toString(),
      "acknowledgedBytes" to acknowledgedBytes.toString(),
      "totalBytes" to totalBytes.toString(),
      "hasMore" to (total > jobs.size)
    )
  }

  fun requestPause(code: String = "paused") { pauseCode = code; stopped.set(true); scanCancellation?.cancel(); snapshots.cancelRead() }

  fun pause(code: String = "paused"): Map<String, Any> {
    requestPause(code)
    val retained = synchronized(lock) { worker }
    if (retained != null && retained !== Thread.currentThread()) {
      var interrupted = false
      while (retained.isAlive) {
        try { retained.join() } catch (_: InterruptedException) { interrupted = true }
      }
      if (interrupted) Thread.currentThread().interrupt()
    }
    activeRecord?.let { journal.interrupt(it, code) }
    return status()
  }

  fun skipBlocked(jobId: String): Map<String, Any> = synchronized(lock) {
    if (worker?.isAlive == true) throw FilesFailure("backup_busy")
    val job = journal.skipBlocked(jobId)
    runCatching { snapshots.discard(FilesSnapshot(job.id, FilesDigest(job.sha256, job.size))) }
    if (errorCode == job.errorCode) errorCode = null
    status()
  }

  fun retryBlocked(record: String, jobId: String, owner: Long): Map<String, Any> = synchronized(lock) {
    if (worker?.isAlive == true) throw FilesFailure("backup_busy")
    val job = journal.find(jobId) ?: throw FilesFailure("invalid_request")
    if (job.state != "blocked" || job.recordId != record) throw FilesFailure("invalid_request")
    val staleCodes = setOf("source_changed", "snapshot_unavailable", "hash_mismatch", "conflict", "not_found")
    if (job.errorCode in staleCodes || !snapshots.exists(job.id)) {
      journal.skipBlocked(job.id)
      runCatching { snapshots.discard(FilesSnapshot(job.id, FilesDigest(job.sha256, job.size))) }
    } else {
      journal.requeueBlocked(job.id)
    }
    start(record, owner)
  }

  fun close() { try { pause() } finally { try { manifests.close() } finally { journal.close() } } }

  private fun checkPaused() {
    activeContext?.check(context)
    if (stopped.get() || !mayRun()) throw FilesFailure(if (stopped.get()) pauseCode else "paused")
  }

  private fun sources(): Map<String, String> = activeContext?.sources ?: throw FilesFailure("queue_unavailable")

  private fun checkSource(job: FilesJob, allowFiltered: Boolean = false) {
    checkPaused()
    if (sources()[job.sourceId] != job.treeReference) throw FilesFailure("source_permission_lost")
    if (!allowFiltered && !journal.sourceAvailable(job)) throw FilesFailure("source_changed")
    snapshots.checkAccess(job.treeReference, job.reference)
  }

  private fun run(record: String, owner: Long, rebackup: String?) {
    snapshots.recover(journal)
    manifests.recover()
    val transfer = AndroidFilesTransfer(
      send = { command, descriptor ->
        checkPaused()
        KlodaPairingJni.transfer(owner, record, command, descriptor)
      },
      onTransportMode = { transportMode = it }
    )
    if (rebackup != null) rebackup(record, rebackup, transfer)
    prepare(record, transfer)
  }

  private fun rebackup(record: String, id: String, transfer: AndroidFilesTransfer) {
    checkPaused()
    val prior = journal.find(id)
    if (prior == null) {
      manifests.rebackup(record, id, transfer) { resource -> rebackupResource(resource, transfer, record) }
      return
    }
    rebackupResource(prior, transfer, record)
  }

  private fun rebackupResource(initial: FilesJob, transfer: AndroidFilesTransfer, record: String = initial.recordId): FilesJob {
    val latest = journal.version(record, initial.sourceId, QueuedSourceFile(initial.reference, initial.name, "", initial.size),
      initial.treeReference, initial.sha256, initial.size)
    val prior = latest ?: initial.copy(recordId = record)
    if (prior.wireSourceId != initial.wireSourceId) throw FilesFailure("source_identity_unknown")
    if (prior.rebackupOf != null && prior.state != "completed" && !journal.deleted(prior.id)) {
      sendJob(prior, transfer)
      val resumed = journal.find(prior.id) ?: throw FilesFailure("outcome_unknown")
      if (resumed.state == "completed" && !journal.deleted(resumed.id)) return resumed
      if (!journal.deleted(resumed.id)) throw FilesFailure("outcome_unknown")
    } else if (prior.id != initial.id && prior.operationId != null) {
      try { if (transfer.status(prior).state == "completed") return prior }
      catch (error: FilesFailure) { if (error.code != "owner_deleted") throw error }
    }
    val proof = if (prior.operationId != null) prior else if (initial.operationId != null) initial
      else journal.parent(prior) ?: throw FilesFailure("source_identity_unknown")
    if (proof.operationId == null) throw FilesFailure("source_identity_unknown")
    try { transfer.status(proof); throw FilesFailure("conflict") }
    catch (error: FilesFailure) { if (error.code != "owner_deleted") throw error }
    journal.markDeleted(prior.id)
    val opened = snapshots.openSourceForUpload(prior.treeReference, prior.reference)
    var retainStaged = false
    try {
      if (opened.digest.sha256 != prior.sha256 || opened.digest.size != prior.size) throw FilesFailure("source_changed")
      val staged = synchronized(AndroidSyncJournal.sourceLock) {
        checkSource(prior, allowFiltered = true)
        val file = QueuedSourceFile(prior.reference, prior.name, "", prior.size)
        val latest = journal.version(prior.recordId, prior.sourceId, file, prior.treeReference, prior.sha256, prior.size)
        if (latest != null && latest.id != prior.id && latest.rebackupOf == proof.operationId) return@synchronized latest
        val job = prior.copy(id = opened.id, operationId = null, offset = 0, state = "queued", errorCode = null,
          rebackupOf = proof.operationId)
        journal.insert(job); retainStaged = opened.isStaged
        job
      }
      if (staged.state != "completed") sendJob(staged, transfer, freshlyStaged = true, direct = if (staged.id == opened.id) opened else null)
      return journal.find(staged.id)?.takeIf { it.state == "completed" } ?: throw FilesFailure("outcome_unknown")
    } finally {
      if (opened.isStaged && !retainStaged) snapshots.discard(FilesSnapshot(opened.id, opened.digest))
      opened.close()
    }
  }

  private fun prepare(record: String, transfer: AndroidFilesTransfer) {
    val scanner = AndroidSafSourceScanner(context.contentResolver)
    val media = AndroidPhotosSources(context)
    val backupSince = activeContext?.backupSince
    journal.settleRemovedSources(sources().keys)
    for ((source, tree) in sources()) {
      checkPaused()
      try {
        val cancellation = CancellationSignal()
        scanCancellation = cancellation
        try {
          checkPaused()
          val exclusions = AndroidDirectoryBrowser.exclusionsFor(context, source)
          val files = if (AndroidPhotosSources.isPhotos(tree)) media.scan(tree, cancellation, sinceMs = backupSince)
            else scanner.scan(tree, cancellation, exclusions, sinceMs = backupSince)
          journal.reconcileSourceFiles(source, tree, files.onEach { checkPaused() }, filtered = backupSince != null)
        } finally { scanCancellation = null }
        var retainedAfter: String? = null
        while (true) {
          checkPaused()
          val retained = journal.jobs(record, source, retainedAfter)
          if (retained.isEmpty()) break
          for (job in retained) {
            retainedAfter = job.id
            if (backupSince != null && !journal.sourceAvailable(job)) continue
            sendJob(job, transfer)
          }
        }
        var after: String? = null
        while (true) {
          checkPaused()
          val files = journal.sourceFiles(source, after)
          if (files.isEmpty()) break
          for (file in files) {
            after = file.reference
            var completedResource: FilesJob? = null
            var knownDigest: FilesDigest? = null
            var suppressed = false
            val hasCandidate = synchronized(AndroidSyncJournal.sourceLock) {
              checkPaused()
              if (sources()[source] != tree) throw FilesFailure("source_permission_lost")
              journal.hasCandidateVersion(record, file, tree)
            }
            val isPhotos = AndroidPhotosSources.isPhotos(tree)
            val canFastResume = isPhotos || AndroidPhotosSources.isReliableRevision(file.revision)
            var handledFast = false
            if (hasCandidate && canFastResume) {
              val fastPrior = journal.completedForUnchangedRevision(record, source, file, tree)
              if (fastPrior != null) {
                handledFast = true
                knownDigest = FilesDigest(fastPrior.sha256, fastPrior.size)
                synchronized(AndroidSyncJournal.sourceLock) { track(fastPrior) }
                checkPaused()
                try {
                  if (transfer.status(fastPrior).state != "completed") throw FilesFailure("outcome_unknown")
                  journal.clearDeleted(fastPrior.id)
                  journal.recordCompletedRevision(fastPrior, file.revision)
                  completedResource = fastPrior
                } catch (error: FilesFailure) {
                  if (error.code != "owner_deleted") throw error
                  journal.markDeleted(fastPrior.id)
                }
                suppressed = journal.deleted(fastPrior.id)
              }
            }
            if (!handledFast) {
              val prepared = snapshots.openSourceForUpload(tree, file.reference)
              var retainStaged = false
              try {
                knownDigest = prepared.digest
                val existing = if (hasCandidate && isPhotos) {
                  manifests.completed(record, file, prepared.digest, transfer)
                    ?: journal.version(record, source, file, tree, prepared.digest.sha256, prepared.digest.size)
                } else {
                  synchronized(AndroidSyncJournal.sourceLock) {
                    checkPaused()
                    if (sources()[source] != tree) throw FilesFailure("source_permission_lost")
                    journal.version(record, source, file, tree, prepared.digest.sha256, prepared.digest.size)
                  }
                }
                var staged: FilesJob? = null
                if (existing == null) {
                  synchronized(AndroidSyncJournal.sourceLock) {
                    checkPaused()
                    if (sources()[source] != tree) throw FilesFailure("source_permission_lost")
                    val recheck = journal.version(record, source, file, tree, prepared.digest.sha256, prepared.digest.size)
                    if (recheck == null) {
                      val job = FilesJob(prepared.id, record, source, file.reference, tree, file.relativePath.substringAfterLast('/'),
                        journal.wireSource(record, file, tree), prepared.digest.sha256, prepared.digest.size, null, 0, "queued", null)
                      journal.insert(job); retainStaged = prepared.isStaged
                      staged = job
                    } else {
                      completedResource = recheck.takeIf { it.state == "completed" }
                      suppressed = journal.deleted(recheck.id)
                    }
                  }
                } else if (existing.state == "completed") {
                  synchronized(AndroidSyncJournal.sourceLock) { track(existing) }
                  checkPaused()
                  try {
                    if (transfer.status(existing).state != "completed") throw FilesFailure("outcome_unknown")
                    journal.clearDeleted(existing.id)
                    if (canFastResume) journal.recordCompletedRevision(existing, file.revision)
                    completedResource = existing
                  } catch (error: FilesFailure) {
                    if (error.code != "owner_deleted") throw error
                    journal.markDeleted(existing.id)
                  }
                  suppressed = journal.deleted(existing.id)
                } else {
                  suppressed = journal.deleted(existing.id)
                }
                staged?.let {
                  completedResource = sendJob(it, transfer, freshlyStaged = true, direct = prepared)
                  if (canFastResume && completedResource?.state == "completed") {
                    journal.recordCompletedRevision(completedResource!!, file.revision)
                  }
                  suppressed = journal.deleted(it.id)
                }
              } finally {
                if (prepared.isStaged && !retainStaged) snapshots.discard(FilesSnapshot(prepared.id, prepared.digest))
                prepared.close()
              }
            }
            if (suppressed && !isPhotos) continue
            if (isPhotos) try {
              manifests.publish(record, source, tree, file, transfer, knownDigest = knownDigest, knownResource = completedResource) { resource ->
                rebackupResource(resource, transfer)
              }
            } catch (error: FilesFailure) { if (error.code != "owner_deleted") throw error }
          }
        }
      } catch (error: Throwable) {
        val code = failureCode(error)
        if (code != "source_changed" && code != "source_permission_lost") throw FilesFailure(code)
        journal.blockSource(source, code)
        errorCode = code
      }
    }
  }

  private fun track(job: FilesJob) {
    AndroidScheduleJournal.track(journal.writableDatabase, activeRun ?: throw FilesFailure("queue_unavailable"), job.id, job.recordId)
  }

  private fun sendJob(initial: FilesJob, transfer: AndroidFilesTransfer, freshlyStaged: Boolean = false,
    direct: DirectSource? = null): FilesJob? {
    var ownedResumed: DirectSource? = null
    try {
      track(initial)
      var job = initial
      val expected = FilesDigest(job.sha256, job.size)
      val activeFd: android.os.ParcelFileDescriptor
      val useDirect: Boolean
      val activeStat: SourceFileStat?
      if (direct != null) {
        activeFd = direct.descriptor
        useDirect = !direct.isStaged
        activeStat = direct.stat
      } else if (snapshots.exists(job.id)) {
        activeFd = snapshots.open(job)
        if (!freshlyStaged) snapshots.validate(expected, activeFd)
        useDirect = false
        activeStat = null
      } else {
        val resumed = snapshots.openSourceForUpload(job.treeReference, job.reference, preferredId = job.id)
        ownedResumed = resumed
        if (resumed.digest != expected) throw FilesFailure("source_changed")
        activeFd = resumed.descriptor
        useDirect = !resumed.isStaged
        activeStat = resumed.stat
      }
      val closeFd = direct == null && ownedResumed == null
      try {
        synchronized(AndroidSyncJournal.sourceLock) { checkSource(job, allowFiltered = job.rebackupOf != null) }
        var ack = if (job.operationId == null) transfer.create(job) else transfer.status(job)
        fun retain(value: FilesAck) {
          if (value.state == "completed") synchronized(AndroidSyncJournal.sourceLock) {
            checkSource(job, allowFiltered = job.rebackupOf != null)
            journal.update(job.id, "completed", operation = value.id, offset = value.offset)
          }
          val state = when (value.state) { "completed" -> "completed"; "receiving" -> "uploading"; else -> "finalizing" }
          if (state != "completed") journal.update(job.id, state, operation = value.id, offset = value.offset)
          job = job.copy(operationId = value.id, offset = value.offset, state = state, errorCode = null)
          if (state == "completed") snapshots.discard(FilesSnapshot(job.id, expected))
        }
        retain(ack)
        if (ack.state == "completed") return job
        while (ack.state == "receiving" && job.offset < job.size) {
          checkPaused()
          if (sources()[job.sourceId] != job.treeReference) throw FilesFailure("source_permission_lost")
          ack = transfer.chunk(job, activeFd.fd, direct = useDirect)
          retain(ack)
        }
        if (ack.state == "completed") return job
        if (useDirect) snapshots.verifySourceUnchanged(job.treeReference, job.reference, expected, activeStat)
        synchronized(AndroidSyncJournal.sourceLock) {
          checkSource(job, allowFiltered = job.rebackupOf != null)
          journal.update(job.id, "finalizing")
        }
        val final = transfer.finalize(job)
        if (final.state != "completed") throw FilesFailure("outcome_unknown")
        retain(final)
        return job
      } finally {
        if (closeFd) runCatching { activeFd.close() }
      }
    } catch (error: Throwable) {
      val code = failureCode(error)
      if (code == "owner_deleted") { journal.markDeleted(initial.id); return null }
      val blocked = AndroidSyncEngineClient.classifyError(code, AndroidSyncEngineClient.FAMILY_PC_DESKTOP).recordsJobIssue
      val sourceRemoved = runCatching { sources()[initial.sourceId] != initial.treeReference }.getOrDefault(false)
      if (sourceRemoved) {
        journal.update(initial.id, "skipped", "source_permission_lost")
      } else {
        journal.update(initial.id, if (blocked) "blocked" else "paused", code)
      }
      errorCode = code
      if (!blocked) throw FilesFailure(code)
      return null
    } finally {
      ownedResumed?.let {
        if (it.isStaged) snapshots.discard(FilesSnapshot(it.id, it.digest))
        it.close()
      }
    }
  }

  private fun failureCode(error: Throwable): String {
    if (stopped.get()) return pauseCode
    if (error is FilesFailure) return error.code
    if (error is SecurityException) return "source_permission_lost"
    if (isLocalStorageFull(error)) return "local_storage_full"
    if (error is SQLiteException) return "storage_failure"
    if (error is UnsatisfiedLinkError) return "native_unsupported"
    return "queue_unavailable"
  }
}
