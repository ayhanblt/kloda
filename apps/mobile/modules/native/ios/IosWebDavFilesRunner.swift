import Foundation

// Files shares selected-bookmark reads and private snapshots with PC, not PC authority/receipts.
final class IosWebDavFilesRunner {
  let publisher: IosWebDavPublisher
  private(set) var errorCode: String?
  init(publisher: IosWebDavPublisher) { self.publisher = publisher }
  func run() throws {
    for source in try IosFilesSelection.current() {
      try publisher.check()
      let files: [IosQueuedSourceFile]
      let directoryIdentity: String
      do {
        directoryIdentity = try IosFilesSource.directoryIdentity(bookmark: source.bookmark)
        files = try IosSourceScanner().scanDirectory(
          bookmark: source.bookmark,
          excludedPaths: IosDirectoryBrowser.exclusionSet(for: source.id)
        )
      }
      catch { errorCode = Self.code(error); continue }
      for file in files {
        try publisher.check()
        do { try publish(file, source: source, directoryIdentity: directoryIdentity) }
        catch {
          let code = Self.code(error)
          if ["cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full"].contains(code) { throw error }
          errorCode = code
        }
      }
    }
  }
  private func publish(_ file: IosQueuedSourceFile, source: IosFilesSelection, directoryIdentity: String) throws {
    let path = "Files/" + file.relativePath
    let expectedIdentity = "files:" + IosFilesSource.wireSource(directory: directoryIdentity, reference: file.reference)
    let reliable = IosPhotosSource.isReliableRevision(file.revision)
    if reliable, let cached = try publisher.journal.completedForUnchangedRevision(
      target: publisher.target, source: source.id, reference: file.reference,
      revision: file.revision, size: file.size, relativePath: path, sourceIdentity: expectedIdentity) {
      try publisher.trackCompleted(cached)
      return
    }
    let fingerprint = try IosFilesSource.read(bookmark: source.bookmark, file: file, cancelled: cancelled) { fd, _, wire in
      let (hash, size) = try IosFilesSource.hash(fd, maxBytes: file.size, cancelled: self.cancelled)
      guard size == file.size else { throw IosWebDavFailure.code("source_changed") }
      return (hash: hash, size: size, wire: wire)
    }
    let completed = try publisher.publish(source: source.id, reference: file.reference, path: path,
      revision: file.revision, sha256: fingerprint.hash, size: fingerprint.size, sourceIdentity: "files:" + fingerprint.wire, prepare: {
        let prepared = try self.publisher.snapshots.prepare(sourceId: source.id, bookmark: source.bookmark, file: file, cancelled: self.cancelled)
        guard prepared.sha256 == fingerprint.hash, prepared.size == fingerprint.size, prepared.wireSourceId == fingerprint.wire else {
          try self.publisher.snapshots.discard(prepared.snapshot); throw IosWebDavFailure.code("source_changed")
        }
        return prepared.snapshot
      }, validate: {
        try self.publisher.check()
        try self.publisher.snapshots.validateSource(bookmark: source.bookmark, file: file, sha256: fingerprint.hash, size: fingerprint.size,
          wireSourceId: fingerprint.wire, cancelled: self.cancelled)
      })
    if reliable {
      try publisher.journal.recordCompletedRevision(completed, revision: file.revision)
    }
  }
  private func cancelled() -> Bool { (try? publisher.check()) == nil }
  static func code(_ error: Error) -> String {
    if case IosWebDavFailure.code(let code) = error { return code }
    let native = error as NSError
    if native.domain == "KlodaSyncJournal", native.localizedDescription == "retry_clock_unavailable" { return "retry_clock_unavailable" }
    return IosFilesQueue.failure(error).code
  }
}
