import Foundation

// Shared Files/Photos publication; source-specific preparation and validation remain native. The destination's
// transport comes from outside (ADR0028 §5), so DAV and REST providers share one state machine.
final class IosWebDavPublisher {
  let target: String
  let binding: String
  let journal: IosWebDavJournal
  let snapshots: IosFilesSnapshot
  let transport: IosBackupTransport
  let check: () throws -> Void
  let settle: (IosWebDavUpload) throws -> Void
  let track: (IosWebDavUpload) throws -> Void
  init(target: String, binding: String, journal: IosWebDavJournal, snapshots: IosFilesSnapshot, transport: IosBackupTransport,
    check: @escaping () throws -> Void, settle: @escaping (IosWebDavUpload) throws -> Void, track: @escaping (IosWebDavUpload) throws -> Void) {
    self.target = target; self.binding = binding; self.journal = journal; self.snapshots = snapshots; self.transport = transport
    self.check = check; self.settle = settle; self.track = track
  }
  func trackCompleted(_ job: IosWebDavUpload) throws { try track(job); try check() }
  @discardableResult func publish(source: String, reference: String, path: String, revision: String,
    sha256: String, size: Int64, sourceIdentity: String, kind: String = "file",
    directSource: (url: URL, fd: Int32)? = nil, freshlyPrepared: Bool = false,
    prepare: () throws -> String, validate: @escaping () throws -> Void) throws -> IosWebDavUpload {
    try check()
    let rows = try journal.candidates(target: target, source: source, reference: reference)
    let pending = rows.filter { $0.phase != "completed" && !$0.skipped }
    guard pending.count <= 1 else { throw IosWebDavFailure.code("review_required") }
    let job: IosWebDavUpload
    var justPrepared = false
    if let old = pending.first {
      guard old.binding == binding, old.sourceIdentity == sourceIdentity, old.relativePath == path, old.sha256 == sha256, old.size == size else {
        if old.issue == nil { try journal.issue(old, code: "settings_changed") }
        throw IosWebDavFailure.code("review_required")
      }
      job = old
    } else if let old = rows.first(where: { $0.relativePath == path && $0.sha256 == sha256 && $0.size == size }) {
      guard old.sourceIdentity == sourceIdentity else { throw IosWebDavFailure.code("source_identity_unknown") }
      guard old.phase == "completed", !old.skipped else { throw IosWebDavFailure.code("review_required") }
      try track(old); try check(); return old
    } else {
      let snapshot = try prepare()
      do { try check() } catch { try? snapshots.discard(snapshot); throw error }
      job = IosWebDavUpload(id: UUID().uuidString.lowercased(), target: target, binding: binding, source: source,
        reference: reference, relativePath: path, revision: revision, snapshot: snapshot, sha256: sha256, size: size, kind: kind, sourceIdentity: sourceIdentity)
      // Insertion uncertainty must retain bytes for a possibly durable intent.
      try journal.insert(job)
      justPrepared = true
    }
    try track(job)
    do {
      if !freshlyPrepared && !justPrepared { try validate() }
      try check()
      let sender = IosWebDavPublication(journal: journal, inspect: transport.inspect, upload: transport.upload,
        move: transport.move, check: check, complete: { value in try validate(); try self.settle(value) })
      let executed: Bool
      if let directSource {
        executed = try snapshots.withActiveDirect(job.snapshot, url: directSource.url, fd: directSource.fd) {
          try sender.execute(job.id)
        }
      } else {
        executed = try sender.execute(job.id)
      }
      guard executed, let completed = try journal.find(job.id), completed.phase == "completed" else {
        throw IosWebDavFailure.code("review_required")
      }
      try check()
      if job.phase != "completed" { try snapshots.discard(job.snapshot) }
      return completed
    } catch {
      let code = IosWebDavFilesRunner.code(error)
      if !["connection_unavailable", "cancelled", "settings_changed", "storage_failure"].contains(code),
        let current = try journal.find(job.id), current.phase != "completed", current.issue == nil { try journal.issue(current, code: code) }
      throw error
    }
  }
}
