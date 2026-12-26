#if KLODA_FTPS_NATIVE
import Foundation

final class IosFtpsPublisher {
  let profiles: IosFtpsProfiles
  let snapshots: IosFilesSnapshot
  let check: () throws -> Void
  init(profiles: IosFtpsProfiles, snapshots: IosFilesSnapshot, check: @escaping () throws -> Void) {
    self.profiles = profiles; self.snapshots = snapshots; self.check = check
  }
  func publish(job: IosFtpsUpload, snapshot: Int32, reuseKnown: Bool = true,
    currentSource: @escaping () throws -> Bool, completedSource: @escaping () throws -> Bool) throws -> IosFtpsUpload {
    try job.validate()
    #if !KLODA_FTPS_OWNED_FIXTURE
    let reusable = profiles.hasReusableSession(for: job)
    var known: IosFtpsUpload?
    do {
      let outcome = try IosSyncEngineClient.runLanPublish(
        family: IosSyncEngineClient.familyLanFtps,
        jobId: job.id,
        target: try job.target.archiveId(),
        binding: job.context,
        reuseKnown: reuseKnown,
        alreadyInserted: false,
        allowPreAckRetry: reusable,
        hasOpenSession: reusable,
        errorCode: { IosFtpsQueue.code($0) },
        handlers: IosSyncEngineClient.LanPublishHandlers(
          checkContext: {
            try self.check()
            guard let captured = try self.profiles.capture(), try job.installation == self.profiles.journal.installation(),
              job.context == captured.context, job.target == captured.profile.target else { throw IosFtpsFailure(code: "context_changed") }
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
              let download = try IosFtpsDownload(profiles: self.profiles, snapshots: self.snapshots, check: {
                try self.check(); guard try currentSource() else { throw IosFtpsFailure(code: "source_changed") }
              })
              staged = try download.stage(priorId)
              return true
            } catch let error as IosFtpsFailure {
              if error.code == "native_7" { return false }
              throw error
            }
          },
          validateSource: { _ in
            guard try completedSource() else { throw IosFtpsFailure(code: "source_changed") }
          },
          recordVerification: { _, mismatch in
            guard let prior = known else { throw IosFtpsFailure(code: "outcome_unknown") }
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
      throw IosFtpsFailure(code: error.code, jobId: error.jobId)
    } catch {
      if let code = IosSyncEngineClient.extractErrorCode(error) { throw IosFtpsFailure(code: code, jobId: job.id) }
      throw error
    }
    #else
    try check()
    guard let captured = try profiles.capture(), try job.installation == profiles.journal.installation(),
      job.context == captured.context, job.target == captured.profile.target else { throw IosFtpsFailure(code: "context_changed") }
    if reuseKnown {
      if let known = try profiles.journal.knownCompleted(job) {
        var staged: String?
        defer { if let staged { try? snapshots.discard(staged) } }
        do {
          let download = try IosFtpsDownload(profiles: profiles, snapshots: snapshots, check: {
            try self.check(); guard try currentSource() else { throw IosFtpsFailure(code: "source_changed") }
          })
          staged = try download.stage(known.id)
          guard try completedSource() else { throw IosFtpsFailure(code: "source_changed") }
          try check(); try profiles.journal.reviewVerified(known); return known
        } catch let error as IosFtpsFailure { if error.code == "native_7" { try profiles.journal.reviewMismatch(known) }; throw IosFtpsFailure(code: error.code, jobId: known.id) }
      }
      if let old = try profiles.journal.unresolved(job) { throw IosFtpsFailure(code: "review_required", jobId: old.id) }
    }
    do {
      try profiles.publishLan(job: job, snapshot: snapshot, currentSource: currentSource, completedSource: {
        try self.check(); return try completedSource()
      })
      return job
    } catch let error as IosFtpsFailure { throw IosFtpsFailure(code: error.code, jobId: job.id) }
    #endif
  }
}
#endif
