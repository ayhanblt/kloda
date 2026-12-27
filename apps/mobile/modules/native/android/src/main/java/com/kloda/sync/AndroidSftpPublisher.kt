package com.kloda.sync

import android.content.Context
import android.os.ParcelFileDescriptor

// Reuse only native same-archive Completed proof, then verify its remote bytes again.
internal class AndroidSftpPublisher(private val app: Context, private val journal: AndroidSftpJournal,
  private val profiles: AndroidSftpProfiles, private val lan: AndroidSftpLan,
  val snapshots: AndroidFilesSnapshots, private val check: () -> Unit) {
  fun publish(job: SftpUpload, snapshot: ParcelFileDescriptor, reuseKnown: Boolean = true,
    completedSource: () -> Boolean, currentSource: () -> Boolean): SftpUpload {
    job.validate()
    val reusable = lan.hasReusableSession(job)
    var known: SftpUpload? = null
    return try {
      val outcome = AndroidSyncEngineClient.runLanPublish(
        family = AndroidSyncEngineClient.FAMILY_LAN_SFTP,
        jobId = job.id,
        target = job.target.archiveId(),
        binding = job.context,
        reuseKnown = reuseKnown,
        alreadyInserted = false,
        allowPreAckRetry = reusable,
        hasOpenSession = reusable,
        errorCode = { (it as? SftpFailure)?.code ?: AndroidSftpQueue.code(it as? Exception ?: RuntimeException(it)) },
        handlers = AndroidSyncEngineClient.LanPublishHandlers(
          checkContext = {
            check()
            val captured = profiles.capture() ?: throw SftpFailure("profile_missing")
            if (job.installation != journal.installation() || job.context != captured.context || job.target != captured.profile.target) {
              throw SftpFailure("context_changed")
            }
          },
          checkPrior = {
            val completed = journal.knownCompleted(job)
            if (completed != null) {
              known = completed
              AndroidSyncEngineClient.LanPriorResult.KnownCompleted(completed.id)
            } else {
              val unresolved = journal.unresolved(job)
              if (unresolved != null) AndroidSyncEngineClient.LanPriorResult.Unresolved(unresolved.id)
              else AndroidSyncEngineClient.LanPriorResult.None
            }
          },
          verifyRemoteCompleted = { priorId ->
            var staged: FilesSnapshot? = null
            try {
              val download = AndroidSftpDownload(app, journal, profiles, lan, snapshots) {
                check(); if (!currentSource()) throw SftpFailure("source_changed")
              }
              staged = download.stage(priorId)
              true
            } catch (error: SftpFailure) {
              if (error.code == "native_7") false else throw error
            } finally {
              staged?.let(snapshots::discard)
            }
          },
          validateSource = { if (!completedSource()) throw SftpFailure("source_changed") },
          recordVerification = { _, mismatch ->
            val prior = known ?: throw SftpFailure("outcome_unknown")
            if (mismatch) AndroidSftpReviewEntries(journal).mismatch(prior)
            else AndroidSftpReviewEntries(journal).verified(prior)
          },
          insertJob = { profiles.validateAndInsert(job) },
          openSession = { lan.openActiveSession(profiles, job, currentSource) },
          closeSession = { lan.closeSession() },
          executeTransfer = {
            val res = lan.transferActiveSession(profiles, job, snapshot, currentSource)
            if (res.nativeCode == 0) AndroidSyncEngineClient.LanTransferResult.Transferred
            else AndroidSyncEngineClient.LanTransferResult.NativeFailed(res.nativeCode, res.hadWireAck)
          },
          completeJob = { lan.completeActiveSession(profiles, job) { check(); completedSource() } },
          markIssue = { code -> profiles.markIssue(job, code) },
        ),
      )
      if (outcome.reusedKnown) known!! else job
    } catch (error: AndroidSyncEngineClient.LanEngineFailure) {
      throw SftpFailure(error.code, error.jobId)
    }
  }
}
