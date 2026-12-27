#if KLODA_SFTP_NATIVE
import Foundation

// Native selected Files only. UI/automatic dispatch remains disabled until acceptance.
final class IosSftpFiles {
  let profiles: IosSftpProfiles
  let snapshots: IosFilesSnapshot
  let track: (IosSftpUpload) throws -> Void
  init(profiles: IosSftpProfiles, snapshots: IosFilesSnapshot, track: @escaping (IosSftpUpload) throws -> Void = { _ in }) throws {
    guard snapshots.isSftp else { throw IosSftpFailure(code: "invalid_request") }
    self.profiles = profiles; self.snapshots = snapshots; self.track = track
  }
  func run(cancelled: @escaping () -> Bool, fastCancelled: (() -> Bool)? = nil) throws { _ = try execute(original: nil, request: nil, cancelled: cancelled, fastCancelled: fastCancelled ?? cancelled) }
  func keepBoth(_ original: String, request: UUID, cancelled: @escaping () -> Bool) throws -> IosSftpUpload {
    guard let result = try execute(original: original, request: request, cancelled: cancelled, fastCancelled: cancelled) else { throw IosSftpFailure(code: "source_unavailable") }
    return result
  }
  private func execute(original: String?, request: UUID?, cancelled: @escaping () -> Bool, fastCancelled: @escaping () -> Bool) throws -> IosSftpUpload? {
    guard !Thread.isMainThread else { throw IosSftpFailure(code: "worker_required") }
    let installation = try profiles.journal.installation()
    let sources = try IosSftpSources.capture(journal: profiles.journal)
    guard let captured = try profiles.capture() else { throw IosSftpFailure(code: "profile_missing") }
    let check = {
      guard !cancelled(), try self.profiles.current(captured) else { throw IosSftpFailure(code: "context_changed") }
      try sources.check(journal: self.profiles.journal)
    }
    let copies = try IosSftpCopyRequests(journal: profiles.journal)
    let review = try original.map { try profiles.journal.reviewJob(id: $0, target: captured.profile.target) }
    if let review, review.kind != "file" { throw IosSftpFailure(code: "manifest_invalid") }
    if let original, let request, let prior = try copies.result(request: request, original: original, target: captured.profile.target) {
      try check()
      let download = try IosSftpDownload(profiles: profiles, snapshots: snapshots, check: check)
      let staged = try download.stage(prior.id); try snapshots.discard(staged); try check(); return prior
    }
    let publisher = IosSftpPublisher(profiles: profiles, snapshots: snapshots, check: check)
    for source in sources.files where review == nil || review?.source == source.id {
      try check()
      let directoryIdentity = try IosFilesSource.directoryIdentity(bookmark: source.bookmark)
      for file in try IosSourceScanner().scanDirectory(
        bookmark: source.bookmark,
        excludedPaths: IosDirectoryBrowser.exclusionSet(for: source.id),
        sinceMs: review == nil ? IosBackupSince.current() : nil
      ) {
        if let review, review.reference != file.reference { continue }
        try check()
        let base = "Files/" + file.relativePath
        let cacheRevision = file.revision + ":" + IosFilesSource.wireSource(directory: directoryIdentity, reference: file.reference)
        let reliable = review == nil && IosPhotosSource.isReliableRevision(file.revision)
        if reliable, let cached = try profiles.journal.completedForUnchangedRevision(
          target: captured.profile.target, installation: installation, source: source.id,
          reference: file.reference, kind: "file", revision: cacheRevision, size: file.size, relativePath: base) {
          try check(); try track(cached); continue
        }
        let direct = try IosFilesSource.openDirect(bookmark: source.bookmark, file: file,
          cancelled: { (try? check()) == nil })
        defer { direct.close() }
        let id = UUID().uuidString.lowercased()
        let path = try review == nil ? base : IosSftpCopyRequests.path(base, hash: direct.sha256, id: id)
        let job = IosSftpUpload(id: id, installation: installation, target: captured.profile.target,
          context: captured.context, source: source.id, reference: file.reference, revision: file.revision + ":" + direct.wireSourceId,
          relativePath: path, snapshot: id + ".snapshot", sha256: direct.sha256,
          size: direct.size, kind: "file", asset: nil, name: direct.name, logicalPath: file.relativePath)
        if let original, let request { try check(); try copies.reserve(request: request, original: original, job: job) }
        let completed = try publisher.publish(job: job, snapshot: direct.descriptor.fileDescriptor, reuseKnown: review == nil, currentSource: {
          !fastCancelled()
        }, completedSource: {
          try check()
          try direct.verifyUnchanged(cancelled: { (try? check()) == nil })
          try check(); return true
        })
        try track(completed)
        if reliable { try profiles.journal.recordCompletedRevision(completed, revision: cacheRevision) }
        if review != nil { return completed }
      }
    }
    return nil
  }
}
#endif
