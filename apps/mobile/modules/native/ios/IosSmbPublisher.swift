#if KLODA_SMB_NATIVE
import Foundation

final class IosSmbPublisher {
  let profiles: IosSmbProfiles
  let snapshots: IosFilesSnapshot
  let check: () throws -> Void
  init(profiles: IosSmbProfiles, snapshots: IosFilesSnapshot, check: @escaping () throws -> Void) {
    self.profiles = profiles; self.snapshots = snapshots; self.check = check
  }
  func publish(job: IosSmbUpload, snapshot: Int32, reuseKnown: Bool = true,
    currentSource: @escaping () throws -> Bool, completedSource: @escaping () throws -> Bool) throws -> IosSmbUpload {
    try job.validate()
    let reusable = profiles.hasReusableSession(for: job)
    var known: IosSmbUpload?
    do {
      let outcome = try IosSyncEngineClient.runLanPublish(
        family: IosSyncEngineClient.familyLanSmb,
        jobId: job.id,
        target: try job.target.archiveId(),
        binding: job.context,
        reuseKnown: reuseKnown,
        alreadyInserted: false,
        allowPreAckRetry: reusable,
        hasOpenSession: reusable,
        errorCode: { IosSmbQueue.code($0) },
        handlers: IosSyncEngineClient.LanPublishHandlers(
          checkContext: {
            try self.check()
            guard let captured = try self.profiles.capture(), try job.installation == self.profiles.journal.installation(),
              job.context == captured.context, job.target == captured.profile.target else { throw IosSmbFailure(code: "context_changed") }
          },
          checkPrior: {
            if let completed = try self.profiles.journal.knownCompleted(job) {
              known = completed
              return .knownCompleted(completed.id)
            }
            if let old = try self.profiles.journal.unresolved(job) { return .unresolved(old.id) }
            return .none
          },
          verifyRemoteCompleted: { priorId in
            var staged: String?
            defer { if let staged { try? self.snapshots.discard(staged) } }
            do {
              let download = try IosSmbDownload(profiles: self.profiles, snapshots: self.snapshots, check: {
                try self.check(); guard try currentSource() else { throw IosSmbFailure(code: "source_changed") }
              })
              staged = try download.stage(priorId)
              return true
            } catch let error as IosSmbFailure {
              if error.code == "native_7" { return false }
              throw error
            }
          },
          validateSource: { _ in
            guard try completedSource() else { throw IosSmbFailure(code: "source_changed") }
          },
          recordVerification: { _, mismatch in
            guard let prior = known else { throw IosSmbFailure(code: "outcome_unknown") }
            if mismatch { try self.profiles.journal.reviewMismatch(prior) }
            else { try self.profiles.journal.reviewVerified(prior) }
          },
          insertJob: { try self.profiles.validateAndInsert(job) },
          openSession: { try self.profiles.openActiveSession(for: job, currentSource: currentSource) },
          closeSession: { self.profiles.closeSession() },
          executeTransfer: { try self.profiles.transferActiveSession(job: job, snapshot: snapshot, currentSource: currentSource) },
          completeJob: { try self.profiles.completeActiveSession(job: job) { try self.check(); return try completedSource() } },
          markIssue: { code in self.profiles.markIssue(job, code: code) }
        )
      )
      return outcome.reusedKnown ? known! : job
    } catch let error as IosSyncEngineFailure {
      throw IosSmbFailure(code: error.code, jobId: error.jobId)
    } catch {
      if let code = IosSyncEngineClient.extractErrorCode(error) { throw IosSmbFailure(code: code, jobId: job.id) }
      throw error
    }
  }
}
#endif
