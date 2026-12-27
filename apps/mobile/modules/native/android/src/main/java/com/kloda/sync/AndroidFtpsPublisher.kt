package com.kloda.sync

import android.content.Context
import android.os.ParcelFileDescriptor

// Reuse only native same-archive Completed proof, then verify its remote bytes again.
internal class AndroidFtpsPublisher(private val app: Context, private val journal: AndroidFtpsJournal,
  private val profiles: AndroidFtpsProfiles, private val lan: AndroidFtpsLan,
  val snapshots: AndroidFilesSnapshots, private val check: () -> Unit) {
  fun publish(job: FtpsUpload, snapshot: ParcelFileDescriptor, reuseKnown: Boolean = true,
    completedSource: () -> Boolean, currentSource: () -> Boolean): FtpsUpload {
    job.validate()
    val reusable = lan.hasReusableSession(job)
    var known: FtpsUpload? = null
    var lastTransferCause: Exception? = null
    return try {
      val outcome = AndroidSyncEngineClient.runLanPublish(
        family = AndroidSyncEngineClient.FAMILY_LAN_FTPS,
        jobId = job.id,
        target = job.target.archiveId(),
        binding = job.context,
        reuseKnown = reuseKnown,
        alreadyInserted = false,
        allowPreAckRetry = reusable,
        hasOpenSession = reusable,
        errorCode = { (it as? FtpsFailure)?.code ?: AndroidFtpsQueue.code(it as? Exception ?: RuntimeException(it)) },
        handlers = AndroidSyncEngineClient.LanPublishHandlers(
          checkContext = {
            check()
            val captured = profiles.capture() ?: throw FtpsFailure("profile_missing")
            if (job.installation != journal.installation() || job.context != captured.context || job.target != captured.profile.target) {
              throw FtpsFailure("context_changed")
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
              val download = AndroidFtpsDownload(app, journal, profiles, lan, snapshots) {
                check(); if (!currentSource()) throw FtpsFailure("source_changed")
              }
              staged = download.stage(priorId)
              true
            } catch (error: FtpsFailure) {
              if (error.code == "native_7") false else throw error
            } finally {
              staged?.let(snapshots::discard)
            }
          },
          validateSource = { if (!completedSource()) throw FtpsFailure("source_changed") },
          recordVerification = { _, mismatch ->
            val prior = known ?: throw FtpsFailure("outcome_unknown")
            if (mismatch) AndroidFtpsReviewEntries(journal).mismatch(prior)
            else AndroidFtpsReviewEntries(journal).verified(prior)
          },
          insertJob = { profiles.validateAndInsert(job) },
          openSession = { lan.openActiveSession(profiles, job, currentSource) },
          closeSession = { lan.closeSession() },
          executeTransfer = {
            val res = lan.transferActiveSession(profiles, job, snapshot, currentSource)
            lastTransferCause = res.cause
            if (res.nativeCode == 0) AndroidSyncEngineClient.LanTransferResult.Transferred
            else AndroidSyncEngineClient.LanTransferResult.NativeFailed(res.nativeCode, res.hadWireAck)
          },
          completeJob = { lan.completeActiveSession(profiles, job) { check(); completedSource() } },
          markIssue = { code -> profiles.markIssue(job, code) },
        ),
      )
      if (outcome.reusedKnown) known!! else job
    } catch (error: AndroidSyncEngineClient.LanEngineFailure) {
      throw FtpsFailure(error.code, error.jobId).also { f -> (lastTransferCause ?: error.cause)?.let(f::initCause) }
    }
  }
}
