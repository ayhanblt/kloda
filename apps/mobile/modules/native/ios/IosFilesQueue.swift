import Foundation
import CryptoKit
import Network
import UIKit

struct IosFilesSelection {
  let id: String
  let bookmark: String
  static func current() throws -> [IosFilesSelection] {
    let raw = UserDefaults.standard.array(forKey: "kloda.sync.directorySources") ?? []
    return try raw.map {
      guard let source = $0 as? [String: String], let id = source["id"], let bookmark = source["reference"], !id.isEmpty else {
        throw IosPairingFailure.native("source_unavailable")
      }
      return IosFilesSelection(id: id, bookmark: bookmark)
    }
  }
  static func binding() throws -> Data {
    let defaults = UserDefaults.standard
    var payload: [String: Any] = [
      "sources": defaults.array(forKey: "kloda.sync.directorySources") ?? [],
      "directoryExclusions": IosDirectoryBrowser.allExclusions(),
      "photos": defaults.array(forKey: "kloda.sync.photoSources") ?? [],
      "mode": defaults.string(forKey: "kloda.sync.backupMode") ?? "",
      "interval": defaults.integer(forKey: "kloda.sync.intervalHours"),
      "time": defaults.string(forKey: "kloda.sync.localTime") ?? ""
    ]
    if let since = IosBackupSince.current() {
      payload["backupSince"] = since
    }
    return try JSONSerialization.data(withJSONObject: payload, options: .sortedKeys)
  }
}

final class IosFilesQueue {
  private let worker = DispatchQueue(label: "com.kloda.files.ios")
  private let lock = NSLock()
  private var running = false
  private var generation: UInt64 = 0
  private var lastError: String?
  private var transportMode: String?
  private var recovered = false
  private var icloudPendingRecord: String?
  private var icloudPendingAssetIds: [String] = []
  private var localCompletedCount: Int = 0
  private var icloudSpaceSkippedCount: Int = 0
  private var photoCompletedCount: Int = 0
  private var photoTotalCount: Int = 0
  var onIdle: (() -> Void)?
  private var onFinish: ((String?) -> Void)?
  private var activeRun: IosFilesRun?


  func clearPeerState() {
    lock.lock()
    if !running {
      lastError = nil
      transportMode = nil
      activeRun = nil
      icloudPendingRecord = nil
      icloudPendingAssetIds = []
      localCompletedCount = 0
      icloudSpaceSkippedCount = 0
    }
    lock.unlock()
  }

  func pause() {
    lock.lock(); generation &+= 1; lock.unlock()
    setIdleTimerDisabled(false)
  }

  private func setIdleTimerDisabled(_ disabled: Bool) {
    DispatchQueue.main.async {
      UIApplication.shared.isIdleTimerDisabled = disabled
    }
  }

  func status(recordId: String? = nil, filterByRecord: Bool = false) throws -> [String: Any] {
    lock.lock()
    defer { lock.unlock() }
    if filterByRecord && recordId == nil {
      var value: [String: Any] = ["running": running, "jobs": [[String: Any]](), "totalJobs": "0", "completedJobs": "0", "acknowledgedBytes": "0", "totalBytes": "0", "hasMore": false]
      if running, let error = lastError { value["errorCode"] = error }
      if running, let mode = transportMode { value["transportMode"] = mode }
      return value
    }
    let journal = try IosSyncJournal()
    if !recovered && !running { try journal.recoverFilesJobs(); try journal.recoverFilesRuns(); recovered = true }
    let activeSourceIds = Set((try? IosFilesSelection.current().map(\.id)) ?? [])
      .union((try? IosPhotosSource.currentSelections().map(\.id)) ?? [])
    let rawAll = try filterByRecord ? journal.filesJobs(recordId: recordId!) : journal.filesJobs()
    let all = rawAll.filter { job in
      let orphanedRemovedSource = !["completed", "owner_deleted"].contains(job.state)
        && job.state == "paused"
        && job.errorCode == "settings_changed"
        && !activeSourceIds.contains(job.sourceId)
      return !orphanedRemovedSource
    }
    let completedJobs = all.filter { $0.state == "completed" }.count
    let acknowledgedBytes = all.reduce(Int64(0)) { $0 + $1.acknowledged }
    let pendingBytes = running ? (try journal.pendingSourceBytes(recordId: filterByRecord ? recordId : nil)) : 0
    let totalBytes = max(all.reduce(Int64(0)) { $0 + $1.size } + pendingBytes, acknowledgedBytes)
    let jobs: [[String: Any]] = all.prefix(100).map { job in
      var value: [String: Any] = ["id": job.id, "sourceId": job.sourceId, "name": job.name,
        "recordId": job.recordId, "state": job.state, "acknowledgedBytes": String(job.acknowledged), "totalBytes": String(job.size)]
      if let error = job.errorCode { value["errorCode"] = error }
      return value
    }
    var value: [String: Any] = [
      "running": running,
      "jobs": jobs,
      "totalJobs": String(all.count),
      "completedJobs": String(completedJobs),
      "acknowledgedBytes": String(acknowledgedBytes),
      "totalBytes": String(totalBytes),
      "hasMore": all.count > 100
    ]
    if !filterByRecord || recordId == icloudPendingRecord {
      value["icloudPendingCount"] = icloudPendingAssetIds.count
      value["localCompletedCount"] = localCompletedCount
      value["icloudSpaceSkippedCount"] = icloudSpaceSkippedCount
    }
    if running && photoTotalCount > 0 {
      value["photoCompletedCount"] = photoCompletedCount
      value["photoTotalCount"] = photoTotalCount
    }
    if let run = try (filterByRecord ? journal.latestFilesRun(recordId: recordId!) : journal.latestFilesRun()) {
      var visible: [String: Any] = ["id": run.id, "recordId": run.recordId, "state": run.state, "attempts": run.attempts]
      if let error = run.errorCode { visible["errorCode"] = error }
      value["run"] = visible
    }
    if let error = lastError { value["errorCode"] = error }
    if let mode = transportMode { value["transportMode"] = mode }
    return value
  }

  func start(record: String, rebackup: String?, session: KlodaPairingSession, background: IosBackgroundLease? = nil, attempt: Int = 1, onFinish: ((String?) -> Void)? = nil, onAdmitted: (() throws -> Void)? = nil, completion: @escaping (Result<[String: Any]?, IosPairingFailure>) -> Void) {
    do { try IosFilesTransfer.fixed(record, bytes: 16); _ = try status() }
    catch { completion(.failure(Self.failure(error))); return }
    lock.lock()
    guard !running else { lock.unlock(); completion(.failure(.native("backup_busy"))); return }
    let binding: Data
    do {
      try onAdmitted?()
      binding = try IosFilesSelection.binding()
      let run = IosFilesRun(id: IosFilesTransfer.identifier(), recordId: record,
        binding: IosFilesTransfer.encode(Data(SHA256.hash(data: binding))), attempts: attempt)
      try IosSyncJournal().saveFilesRun(run); activeRun = run
    } catch { lock.unlock(); completion(.failure(Self.failure(error))); return }
    running = true; lastError = nil; transportMode = nil; photoCompletedCount = 0; photoTotalCount = 0; self.onFinish = onFinish
    let ticket = generation
    lock.unlock()
    if background == nil { setIdleTimerDisabled(true) }
    let connected: (Result<IosFilesConnection, IosPairingFailure>) -> Void = { result in
      switch result {
      case .failure(let error): self.finish(error.code, notifyIdle: false); completion(.failure(error))
      case .success(let rawConnection):
        let connection = IosFilesConnection(check: rawConnection.check) { command, descriptor in
          let reply = try rawConnection.send(command, descriptor)
          if let mode = reply["transportMode"] as? String, ["lan", "remote_p2p", "remote_relay"].contains(mode) {
            self.lock.lock(); self.transportMode = mode; self.lock.unlock()
          }
          return reply
        }
        self.worker.async {
          do {
            let check = { [self] in
              self.lock.lock(); let current = self.generation == ticket; self.lock.unlock()
              guard current else { throw IosPairingFailure.native("cancelled") }
              try connection.check()
              guard try IosFilesSelection.binding() == binding else { throw IosPairingFailure.native("settings_changed") }
            }
            let job = try rebackup.flatMap { try IosSyncJournal().fileJob(id: $0) }
            let photosOnly = job?.isPhotos == true
            var error: String?
            let hasFiles = try !IosFilesSelection.current().isEmpty
            let hasPhotos = try !IosPhotosSource.currentSelections().isEmpty
            guard hasFiles || hasPhotos else { throw IosPairingFailure.native("source_unavailable") }
            if hasFiles && !photosOnly {
              let sender = IosFilesRunner(connection: connection, check: check)
              try sender.run(record: record, rebackup: rebackup); error = sender.errorCode
            }
            let retainedPhotos = try IosSyncJournal().filesJobs().contains { $0.recordId == record && $0.isPhotos && !["completed", "owner_deleted"].contains($0.state) }
            if (hasPhotos || retainedPhotos) && (rebackup == nil || photosOnly) {
              let sender = IosPhotosRunner(connection: connection, check: check)
              var runnerError: String?
              do {
                try sender.run(record: record, rebackup: rebackup, onProgress: { completed, total in
                  self.lock.lock()
                  self.photoCompletedCount = completed
                  self.photoTotalCount = total
                  self.lock.unlock()
                })
                runnerError = sender.errorCode
              } catch {
                self.lock.lock()
                self.icloudPendingRecord = record
                self.icloudPendingAssetIds = sender.icloudPendingAssetIds
                self.localCompletedCount = sender.localCompletedCount
                self.lock.unlock()
                throw error
              }
              self.lock.lock()
              self.icloudPendingRecord = record
              self.icloudPendingAssetIds = sender.icloudPendingAssetIds
              self.localCompletedCount = sender.localCompletedCount
              self.icloudSpaceSkippedCount = 0
              self.lock.unlock()
              error = runnerError ?? error
            }
            if rebackup != nil && job == nil { throw IosPairingFailure.native("invalid_request") }
            self.finish(error)
          } catch { self.finish(Self.failure(error).code) }
        }
        do { completion(.success(try self.status())) }
        catch { completion(.failure(Self.failure(error))) }
      }
    }
    if let background { session.backgroundFileConnection(record: record, lease: background, completion: connected) }
    else { session.fileConnection(record: record, automatic: onAdmitted != nil, completion: connected) }
  }

  func startIcloudOriginals(record: String, session: KlodaPairingSession, completion: @escaping (Result<[String: Any]?, IosPairingFailure>) -> Void) {
    do { try IosFilesTransfer.fixed(record, bytes: 16); _ = try status() }
    catch { completion(.failure(Self.failure(error))); return }
    lock.lock()
    guard !running else { lock.unlock(); completion(.failure(.native("backup_busy"))); return }
    guard icloudPendingRecord == record, !icloudPendingAssetIds.isEmpty else {
      lock.unlock(); completion(.failure(.native("invalid_request"))); return
    }
    let frozenIds = icloudPendingAssetIds
    let binding: Data
    do {
      binding = try IosFilesSelection.binding()
      let run = IosFilesRun(id: IosFilesTransfer.identifier(), recordId: record,
        binding: IosFilesTransfer.encode(Data(SHA256.hash(data: binding))), attempts: 1)
      try IosSyncJournal().saveFilesRun(run); activeRun = run
    } catch { lock.unlock(); completion(.failure(Self.failure(error))); return }
    running = true; lastError = nil; transportMode = nil; icloudSpaceSkippedCount = 0; photoCompletedCount = 0; photoTotalCount = 0; self.onFinish = nil
    let ticket = generation
    lock.unlock()
    setIdleTimerDisabled(true)
    session.fileConnection(record: record, automatic: false) { result in
      switch result {
      case .failure(let error): self.finish(error.code, notifyIdle: false); completion(.failure(error))
      case .success(let rawConnection):
        let connection = IosFilesConnection(check: rawConnection.check) { command, descriptor in
          let reply = try rawConnection.send(command, descriptor)
          if let mode = reply["transportMode"] as? String, ["lan", "remote_p2p", "remote_relay"].contains(mode) {
            self.lock.lock(); self.transportMode = mode; self.lock.unlock()
          }
          return reply
        }
        self.worker.async {
          let monitor = NWPathMonitor()
          let pathLock = NSLock()
          var wifiOk = false
          let ready = DispatchSemaphore(value: 0)
          var signaled = false
          monitor.pathUpdateHandler = { path in
            pathLock.lock()
            wifiOk = path.status == .satisfied && (path.usesInterfaceType(.wifi) || path.usesInterfaceType(.wiredEthernet))
            if !signaled { signaled = true; ready.signal() }
            pathLock.unlock()
          }
          monitor.start(queue: DispatchQueue(label: "com.kloda.icloud.wifi"))
          _ = ready.wait(timeout: .now() + 1.0)
          defer { monitor.cancel() }
          let wifiCheck: () -> Bool = {
            pathLock.lock(); defer { pathLock.unlock() }; return wifiOk
          }
          let check = { [self] in
            self.lock.lock(); let current = self.generation == ticket; self.lock.unlock()
            guard current else { throw IosPairingFailure.native("cancelled") }
            try connection.check()
            guard try IosFilesSelection.binding() == binding else { throw IosPairingFailure.native("settings_changed") }
            guard wifiCheck() else { throw IosPairingFailure.native("wifi_required") }
          }
          let sender = IosPhotosRunner(connection: connection, check: check)
          do {
            try sender.run(record: record, rebackup: nil, allowIcloud: true, allowedAssetIds: Set(frozenIds), wifiCheck: wifiCheck) { completed, total in
              self.lock.lock()
              self.photoCompletedCount = completed
              self.photoTotalCount = total
              self.lock.unlock()
            }
            let journal = try IosSyncJournal()
            let remaining = (try? Self.remainingIcloudIds(frozenIds, record: record, journal: journal)) ?? []
            self.lock.lock()
            self.icloudPendingAssetIds = remaining
            self.icloudSpaceSkippedCount = sender.icloudSpaceSkippedCount
            self.lock.unlock()
            self.finish(sender.errorCode, notifyIdle: sender.errorCode == nil)
          } catch {
            let journal = try? IosSyncJournal()
            let remaining = journal.flatMap { try? Self.remainingIcloudIds(frozenIds, record: record, journal: $0) } ?? frozenIds
            self.lock.lock()
            self.icloudPendingAssetIds = remaining
            self.icloudSpaceSkippedCount = sender.icloudSpaceSkippedCount
            self.lock.unlock()
            self.finish(Self.failure(error).code, notifyIdle: false)
          }
        }
        do { completion(.success(try self.status())) }
        catch { completion(.failure(Self.failure(error))) }
      }
    }
  }

  private static func remainingIcloudIds(_ ids: [String], record: String, journal: IosSyncJournal) throws -> [String] {
    var remaining: [String] = []
    for assetIdentifier in ids {
      let assetId = try journal.photoIdentity("asset", assetIdentifier)
      let wire = try journal.photoIdentity("wire", assetId + ":manifest")
      let done = try journal.readFileJobs(
        "SELECT * FROM files_job WHERE record_id=? AND wire_source_id=? AND state='completed' LIMIT 1",
        values: [record, wire])
      if done.isEmpty { remaining.append(assetIdentifier) }
    }
    return remaining
  }

  private func finish(_ error: String?, notifyIdle: Bool = true) {
    lock.lock()
    lastError = error
    if var run = activeRun {
      if let error {
        let isPause = (try? IosSyncEngineClient.classifyError(error, family: IosSyncEngineClient.familyPcDesktop).isPause) ?? false
        run.state = (isPause || error == "candidate_stale") ? "paused" : "needs_attention"
      } else {
        run.state = "finished"
      }
      run.errorCode = error
      do { try IosSyncJournal().saveFilesRun(run) }
      catch { lastError = "storage_failure" }
    }
    activeRun = nil; running = false; photoCompletedCount = 0; photoTotalCount = 0
    let callback = onFinish; onFinish = nil; let result = lastError
    lock.unlock(); setIdleTimerDisabled(false); callback?(result)
    if notifyIdle && callback == nil { onIdle?() }
  }

  static func failure(_ error: Error) -> IosPairingFailure {
    if let failure = error as? IosPairingFailure { return failure }
    if let code = IosSyncEngineClient.extractErrorCode(error) { return .native(code) }
    if IosFilesSource.isStorageFull(error) { return .native("local_storage_full") }
    let native = error as NSError
    if native.domain == "KlodaSyncJournal" {
      return .native(native.localizedDescription == "outcome_unknown" ? "outcome_unknown" : "storage_failure")
    }
    return .native("outcome_unknown")
  }
}
