import Foundation

// Files shares selected-bookmark reads and private snapshots with PC, not PC authority/receipts.
final class IosWebDavFilesRunner {
  let publisher: IosWebDavPublisher
  let maxConcurrency: Int
  private(set) var errorCode: String?
  init(publisher: IosWebDavPublisher, maxConcurrency: Int = 1) {
    self.publisher = publisher
    self.maxConcurrency = max(1, maxConcurrency)
  }
  func run() throws {
    for source in try IosFilesSelection.current() {
      try publisher.check()
      let files: [IosQueuedSourceFile]
      let directoryIdentity: String
      do {
        directoryIdentity = try IosFilesSource.directoryIdentity(bookmark: source.bookmark)
        files = try IosSourceScanner().scanDirectory(
          bookmark: source.bookmark,
          excludedPaths: IosDirectoryBrowser.exclusionSet(for: source.id),
          sinceMs: IosBackupSince.current()
        )
      }
      catch { errorCode = Self.code(error); continue }
      let executor = IosWebDavParallelExecutor(maxConcurrency: maxConcurrency)
      var drained = false
      defer {
        if !drained {
          try? executor.awaitAll()
          if let code = executor.errorCode { errorCode = code }
        }
      }
      for file in files {
        try publisher.check()
        let path = "Files/" + file.relativePath
        let expectedIdentity = "files:" + IosFilesSource.wireSource(directory: directoryIdentity, reference: file.reference)
        let reliable = IosPhotosSource.isReliableRevision(file.revision)
        if reliable {
          do {
            if let cached = try publisher.journal.completedForUnchangedRevision(
              target: publisher.target, source: source.id, reference: file.reference,
              revision: file.revision, size: file.size, relativePath: path, sourceIdentity: expectedIdentity) {
              try publisher.trackCompleted(cached)
              continue
            }
          } catch {
            let code = Self.code(error)
            if ["cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full"].contains(code) { throw error }
            errorCode = code
            continue
          }
        }
        try executor.submit(
          conflictKeys: [file.relativePath.lowercased()],
          heavy: file.size > IosWebDavParallelExecutor.heavyThresholdBytes
        ) {
          try self.publishUncached(file, source: source, path: path, reliable: reliable)
        }
      }
      drained = true
      defer {
        if let code = executor.errorCode { errorCode = code }
      }
      try executor.awaitAll()
    }
  }
  private func publishUncached(_ file: IosQueuedSourceFile, source: IosFilesSelection, path: String, reliable: Bool) throws {
    let direct = try IosFilesSource.openDirect(bookmark: source.bookmark, file: file, cancelled: cancelled)
    defer { direct.close() }
    let completed = try publisher.publish(
      source: source.id, reference: file.reference, path: path,
      revision: file.revision, sha256: direct.sha256, size: direct.size,
      sourceIdentity: "files:" + direct.wireSourceId,
      directSource: (url: direct.fileURL, fd: direct.descriptor.fileDescriptor),
      freshlyPrepared: true,
      prepare: { UUID().uuidString.lowercased() + ".snapshot" },
      validate: {
        try self.publisher.check()
        try direct.verifyUnchanged(cancelled: self.cancelled)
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
