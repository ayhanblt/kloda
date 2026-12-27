package com.kloda.sync

import android.content.Context
import android.os.ParcelFileDescriptor

// Reuse only native same-archive Completed proof, then verify its remote bytes again.
internal class AndroidSmbPublisher(private val app: Context, private val journal: AndroidSmbJournal,
  private val profiles: AndroidSmbProfiles, private val lan: AndroidSmbLan,
  val snapshots: AndroidFilesSnapshots, private val check: () -> Unit) {
  fun publish(job: SmbUpload, snapshot: ParcelFileDescriptor, reuseKnown: Boolean = true,
    completedSource: () -> Boolean, currentSource: () -> Boolean): SmbUpload {
    job.validate()
    val reusable = lan.hasReusableSession(job)
    var known: SmbUpload? = null
    return try {
      val outcome = AndroidSyncEngineClient.runLanPublish(
        family = AndroidSyncEngineClient.FAMILY_LAN_SMB,
        jobId = job.id,
        target = job.target.archiveId(),
        binding = job.context,
        reuseKnown = reuseKnown,
        alreadyInserted = false,
        allowPreAckRetry = reusable,
        hasOpenSession = reusable,
        errorCode = { (it as? SmbFailure)?.code ?: AndroidSmbQueue.code(it as? Exception ?: RuntimeException(it)) },
        handlers = AndroidSyncEngineClient.LanPublishHandlers(
          checkContext = {
            check()
            val captured = profiles.capture() ?: throw SmbFailure("profile_missing")
            if (job.installation != journal.installation() || job.context != captured.context || job.target != captured.profile.target) {
              throw SmbFailure("context_changed")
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
              val download = AndroidSmbDownload(app, journal, profiles, lan, snapshots) {
                check(); if (!currentSource()) throw SmbFailure("source_changed")
              }
              staged = download.stage(priorId)
              true
            } catch (error: SmbFailure) {
              if (error.code == "native_7") false else throw error
            } finally {
              staged?.let(snapshots::discard)
            }
          },
          validateSource = { if (!completedSource()) throw SmbFailure("source_changed") },
          recordVerification = { _, mismatch ->
            val prior = known ?: throw SmbFailure("outcome_unknown")
            if (mismatch) AndroidSmbReviewEntries(journal).mismatch(prior)
            else AndroidSmbReviewEntries(journal).verified(prior)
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
      throw SmbFailure(error.code, error.jobId)
    }
  }
}
