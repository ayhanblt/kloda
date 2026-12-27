import Foundation

// Bounded weighted concurrency for WebDAV/cloud uploads backed by Rust BatchScheduler (ADR0030).
final class IosWebDavParallelExecutor {
  static let heavyThresholdBytes: Int64 = 16 * 1024 * 1024
  private static let sessionRolloverLimit = 60_000

  private let maxConcurrency: Int
  private let condition = NSCondition()
  private let queue = DispatchQueue(label: "com.kloda.webdav.pool", qos: .utility, attributes: .concurrent)
  private let group = DispatchGroup()
  private var tasksById: [String: () throws -> Void] = [:]
  private var inFlightCount = 0
  private var nextItemId: Int64 = 0
  private var submittedInSession = 0
  private var session: IosSyncEngineSession?
  private var sessionTerminated = false
  private var fatalError: Error?
  private var nonFatalCode: String?

  init(maxConcurrency: Int) {
    self.maxConcurrency = max(1, maxConcurrency)
    self.session = try? Self.openBatchSession(limit: self.maxConcurrency)
  }

  deinit {
    session?.destroy()
  }

  private static func openBatchSession(limit: Int) throws -> IosSyncEngineSession {
    try IosSyncEngineSession(config: [
      "session": "batch_scheduler",
      "family": IosSyncEngineClient.familyCloudDav,
      "max_concurrency": limit,
    ])
  }

  var errorCode: String? {
    condition.lock()
    defer { condition.unlock() }
    return nonFatalCode
  }

  private static func ticketJson(itemId: String, conflictKeys: [String], heavy: Bool) -> [String: Any] {
    [
      "item_id": itemId,
      "conflict_keys": conflictKeys.filter { !$0.isEmpty },
      "size_bytes": heavy ? UInt64(heavyThresholdBytes + 1) : UInt64(0),
      "is_heavy_hint": heavy,
    ]
  }

  private static func isFatalError(_ error: Error, code: String) -> Bool {
    if let cls = try? IosSyncEngineClient.classifyError(code) {
      return cls.isFatalInPool
    }
    return ["cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full"].contains(code)
  }

  func submit(conflictKeys: [String] = [], heavy: Bool = false, task: @escaping () throws -> Void) throws {
    if maxConcurrency <= 1 {
      nextItemId += 1
      let itemId = String(nextItemId)
      let activeSession = try session ?? Self.openBatchSession(limit: 1)
      if session == nil { sessionTerminated = false }
      session = activeSession
      let awaitStep = try activeSession.nextAction()
      if let cmdId = IosSyncEngineClient.uint64(awaitStep["command_id"]) {
        try activeSession.reportOutcome(commandId: cmdId, outcome: [
          "type": "batch_enqueue",
          "tickets": [Self.ticketJson(itemId: itemId, conflictKeys: conflictKeys, heavy: heavy)],
        ])
      }
      let dispatchStep = try activeSession.nextAction()
      if dispatchStep["status"] as? String == "command",
        let cmd = dispatchStep["command"] as? [String: Any],
        cmd["type"] as? String == "dispatch_batch",
        let cmdId = IosSyncEngineClient.uint64(dispatchStep["command_id"])
      {
        try activeSession.reportOutcome(commandId: cmdId, outcome: ["type": "batch_dispatched"])
      }
      var thrown: Error?
      var code: String?
      do {
        try task()
      } catch {
        thrown = error
        code = IosWebDavFilesRunner.code(error)
      }
      let doneStep = try activeSession.nextAction()
      if doneStep["status"] as? String == "command",
        let cmd = doneStep["command"] as? [String: Any],
        cmd["type"] as? String == "await_batch_event",
        let cmdId = IosSyncEngineClient.uint64(doneStep["command_id"])
      {
        try activeSession.reportOutcome(commandId: cmdId, outcome: [
          "type": "batch_item_done",
          "item_id": itemId,
          "error_code": code as Any? ?? NSNull(),
        ])
      }
      let postStep = try activeSession.nextAction()
      if postStep["status"] as? String == "failed" {
        closeSessionLocked()
        throw thrown ?? IosWebDavFailure.code(postStep["code"] as? String ?? "outcome_unknown")
      }
      if let code {
        condition.lock()
        nonFatalCode = code
        condition.unlock()
      }
      submittedInSession += 1
      if submittedInSession >= Self.sessionRolloverLimit {
        closeSessionLocked()
        submittedInSession = 0
      }
      return
    }

    let maxPending = max(8, maxConcurrency * 4)
    condition.lock()
    defer { condition.unlock() }
    while fatalError == nil && (tasksById.count + inFlightCount) >= maxPending {
      condition.wait()
    }
    if let fatal = fatalError { throw fatal }

    if submittedInSession >= Self.sessionRolloverLimit {
      while fatalError == nil && (!tasksById.isEmpty || inFlightCount > 0) {
        condition.wait()
      }
      if let fatal = fatalError { throw fatal }
      try drainAndCloseSessionLocked()
      session = try Self.openBatchSession(limit: maxConcurrency)
      sessionTerminated = false
      submittedInSession = 0
    }

    nextItemId += 1
    let itemId = String(nextItemId)
    tasksById[itemId] = task
    submittedInSession += 1
    let activeSession = try session ?? Self.openBatchSession(limit: maxConcurrency)
    if session == nil { sessionTerminated = false }
    session = activeSession
    let awaitStep = try activeSession.nextAction()
    guard awaitStep["status"] as? String == "command",
      let cmd = awaitStep["command"] as? [String: Any],
      cmd["type"] as? String == "await_batch_event",
      let cmdId = IosSyncEngineClient.uint64(awaitStep["command_id"])
    else {
      tasksById.removeValue(forKey: itemId)
      if let fatal = fatalError { throw fatal }
      throw IosWebDavFailure.code("invalid_request")
    }
    try activeSession.reportOutcome(commandId: cmdId, outcome: [
      "type": "batch_enqueue",
      "tickets": [Self.ticketJson(itemId: itemId, conflictKeys: conflictKeys, heavy: heavy)],
    ])
    try drainDispatchLocked(activeSession)
  }

  private func drainDispatchLocked(_ activeSession: IosSyncEngineSession) throws {
    while true {
      let step = try activeSession.nextAction()
      switch step["status"] as? String {
      case "finished":
        sessionTerminated = true
        return
      case "failed":
        sessionTerminated = true
        if fatalError == nil {
          fatalError = IosWebDavFailure.code(step["code"] as? String ?? "outcome_unknown")
        }
        condition.broadcast()
        return
      case "command":
        guard let cmd = step["command"] as? [String: Any],
          cmd["type"] as? String == "dispatch_batch"
        else { return }
        guard let cmdId = IosSyncEngineClient.uint64(step["command_id"]),
          let ids = cmd["item_ids"] as? [String]
        else { throw IosWebDavFailure.code("outcome_unknown") }
        var launched: [(String, () throws -> Void)] = []
        for id in ids {
          guard let task = tasksById.removeValue(forKey: id) else {
            throw IosWebDavFailure.code("outcome_unknown")
          }
          launched.append((id, task))
        }
        try activeSession.reportOutcome(commandId: cmdId, outcome: ["type": "batch_dispatched"])
        inFlightCount += launched.count
        for (id, task) in launched {
          group.enter()
          queue.async {
            self.runWorker(itemId: id, task: task)
          }
        }
      default:
        throw IosWebDavFailure.code("outcome_unknown")
      }
    }
  }

  private func runWorker(itemId: String, task: () throws -> Void) {
    defer { group.leave() }
    var thrown: Error?
    var code: String?
    do {
      try task()
    } catch {
      thrown = error
      code = IosWebDavFilesRunner.code(error)
    }
    condition.lock()
    inFlightCount -= 1
    if let thrown, let code, Self.isFatalError(thrown, code: code) {
      if fatalError == nil { fatalError = thrown }
    } else if let code {
      nonFatalCode = code
    }
    if let activeSession = session, !sessionTerminated {
      if let step = try? activeSession.nextAction(),
        step["status"] as? String == "command",
        let cmd = step["command"] as? [String: Any],
        cmd["type"] as? String == "await_batch_event",
        let cmdId = IosSyncEngineClient.uint64(step["command_id"])
      {
        try? activeSession.reportOutcome(commandId: cmdId, outcome: [
          "type": "batch_item_done",
          "item_id": itemId,
          "error_code": code as Any? ?? NSNull(),
        ])
        try? drainDispatchLocked(activeSession)
      }
    }
    condition.broadcast()
    condition.unlock()
  }

  private func drainAndCloseSessionLocked() throws {
    if let activeSession = session, !sessionTerminated {
      if let step = try? activeSession.nextAction(),
        step["status"] as? String == "command",
        let cmd = step["command"] as? [String: Any],
        cmd["type"] as? String == "await_batch_event",
        let cmdId = IosSyncEngineClient.uint64(step["command_id"])
      {
        try activeSession.reportOutcome(commandId: cmdId, outcome: ["type": "batch_end_of_input"])
        try drainDispatchLocked(activeSession)
      }
    }
    closeSessionLocked()
  }

  private func closeSessionLocked() {
    session?.destroy()
    session = nil
    sessionTerminated = true
  }

  func awaitAll() throws {
    if maxConcurrency <= 1 {
      condition.lock()
      closeSessionLocked()
      let fatal = fatalError
      condition.unlock()
      if let fatal { throw fatal }
      return
    }
    condition.lock()
    if let activeSession = session, !sessionTerminated {
      if let step = try? activeSession.nextAction(),
        step["status"] as? String == "command",
        let cmd = step["command"] as? [String: Any],
        cmd["type"] as? String == "await_batch_event",
        let cmdId = IosSyncEngineClient.uint64(step["command_id"])
      {
        try? activeSession.reportOutcome(commandId: cmdId, outcome: ["type": "batch_end_of_input"])
        try? drainDispatchLocked(activeSession)
      }
    }
    while inFlightCount > 0 || (!sessionTerminated && fatalError == nil) {
      condition.wait()
    }
    closeSessionLocked()
    condition.unlock()
    group.wait()
    condition.lock()
    let fatal = fatalError
    condition.unlock()
    if let fatal { throw fatal }
  }
}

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

  init(
    target: String,
    binding: String,
    journal: IosWebDavJournal,
    snapshots: IosFilesSnapshot,
    transport: IosBackupTransport,
    check: @escaping () throws -> Void,
    settle: @escaping (IosWebDavUpload) throws -> Void,
    track: @escaping (IosWebDavUpload) throws -> Void
  ) {
    self.target = target
    self.binding = binding
    self.journal = journal
    self.snapshots = snapshots
    self.transport = transport
    self.check = check
    self.settle = settle
    self.track = track
  }

  func trackCompleted(_ job: IosWebDavUpload) throws {
    try track(job)
    try check()
  }

  @discardableResult
  func publish(
    source: String,
    reference: String,
    path: String,
    revision: String,
    sha256: String,
    size: Int64,
    sourceIdentity: String,
    kind: String = "file",
    directSource: (url: URL, fd: Int32)? = nil,
    freshlyPrepared: Bool = false,
    prepare: () throws -> String,
    validate: @escaping () throws -> Void
  ) throws -> IosWebDavUpload {
    let config: [String: Any] = [
      "session": "cloud_publish",
      "family": IosSyncEngineClient.familyCloudDav,
      "target": target,
      "binding": binding,
      "source": source,
      "reference": reference,
      "relative_path": path,
      "revision": revision,
      "sha256": sha256,
      "size": size,
      "source_identity": sourceIdentity,
      "kind": kind,
      "freshly_prepared": freshlyPrepared,
      "reliable_revision": false,
    ]
    let session = try IosSyncEngineSession(config: config)
    var heldLockJobId: String?
    var currentJob: IosWebDavUpload?
    defer {
      session.destroy()
      if let jobId = heldLockJobId { IosWebDavPublication.releaseJob(jobId) }
    }
    while true {
      let step = try session.nextAction()
      guard let status = step["status"] as? String else {
        throw IosWebDavFailure.code("outcome_unknown")
      }
      switch status {
      case "finished":
        guard let result = step["result"] as? [String: Any],
          let rawJob = result["job"] as? [String: Any]
        else {
          throw IosWebDavFailure.code("outcome_unknown")
        }
        return try IosSyncEngineClient.uploadFromJson(rawJob)
      case "failed":
        throw IosWebDavFailure.code(step["code"] as? String ?? "outcome_unknown")
      case "command":
        guard let commandId = IosSyncEngineClient.uint64(step["command_id"]),
          let command = step["command"] as? [String: Any],
          let type = command["type"] as? String
        else {
          throw IosWebDavFailure.code("outcome_unknown")
        }
        let outcome: [String: Any]
        do {
          switch type {
          case "check_context":
            try check()
            outcome = ["type": "ok"]
          case "load_candidates":
            guard let t = command["target"] as? String,
              let s = command["source"] as? String,
              let r = command["reference"] as? String
            else { throw IosWebDavFailure.code("outcome_unknown") }
            let rows = try journal.candidates(target: t, source: s, reference: r)
            outcome = [
              "type": "candidates",
              "jobs": rows.map(IosSyncEngineClient.uploadToJson),
            ]
          case "prepare_snapshot":
            let snapshot = try prepare()
            outcome = [
              "type": "prepared_snapshot",
              "job_id": UUID().uuidString.lowercased(),
              "snapshot_id": snapshot,
              "sha256": sha256,
              "size": size,
            ]
          case "discard_snapshot":
            guard let snapshotId = command["snapshot_id"] as? String else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            try snapshots.discard(snapshotId)
            outcome = ["type": "ok"]
          case "insert_job":
            guard let raw = command["job"] as? [String: Any] else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let job = try IosSyncEngineClient.uploadFromJson(raw)
            try journal.insert(job)
            currentJob = job
            outcome = ["type": "ok"]
          case "track_run_job":
            guard let jobId = command["job_id"] as? String else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let existing = try (currentJob?.id == jobId ? currentJob : nil) ?? journal.find(jobId)
            guard let job = existing else { throw IosWebDavFailure.code("outcome_unknown") }
            currentJob = job
            try track(job)
            outcome = ["type": "ok"]
          case "validate_source":
            try validate()
            outcome = ["type": "ok"]
          case "acquire_job_lock":
            guard let jobId = command["job_id"] as? String else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            guard IosWebDavPublication.tryAcquireJob(jobId) else {
              throw IosWebDavFailure.code("backup_busy")
            }
            heldLockJobId = jobId
            outcome = ["type": "ok"]
          case "release_job_lock":
            if let jobId = command["job_id"] as? String, heldLockJobId == jobId {
              IosWebDavPublication.releaseJob(jobId)
              heldLockJobId = nil
            }
            outcome = ["type": "ok"]
          case "load_job":
            guard let jobId = command["job_id"] as? String else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let found = try journal.find(jobId)
            currentJob = found
            let dest = try found.map { try journal.publication($0) }
            outcome = [
              "type": "job_loaded",
              "job": found.map(IosSyncEngineClient.uploadToJson) ?? NSNull(),
              "publication_path": dest as Any? ?? NSNull(),
            ]
          case "inspect_remote":
            guard let remotePath = command["path"] as? String,
              let raw = command["job"] as? [String: Any]
            else { throw IosWebDavFailure.code("outcome_unknown") }
            let job = try IosSyncEngineClient.uploadFromJson(raw)
            let state = try transport.inspect(remotePath, job)
            outcome = ["type": "remote_inspected", "state": state]
          case "upload_temp":
            guard let tempPath = command["temp_path"] as? String,
              let raw = command["job"] as? [String: Any]
            else { throw IosWebDavFailure.code("outcome_unknown") }
            let job = try IosSyncEngineClient.uploadFromJson(raw)
            if let directSource {
              try snapshots.withActiveDirect(job.snapshot, url: directSource.url, fd: directSource.fd) {
                try transport.upload(tempPath, job)
              }
            } else {
              try transport.upload(tempPath, job)
            }
            outcome = ["type": "ok"]
          case "advance_job_phase":
            guard let jobId = command["job_id"] as? String,
              let toPhase = command["to"] as? String
            else { throw IosWebDavFailure.code("outcome_unknown") }
            let existing = try (currentJob?.id == jobId ? currentJob : nil) ?? journal.find(jobId)
            guard let job = existing else { throw IosWebDavFailure.code("outcome_unknown") }
            try journal.advance(job, phase: toPhase)
            var next = job
            next.phase = toPhase
            next.issue = nil
            currentJob = next
            outcome = ["type": "ok"]
          case "move_no_overwrite":
            guard let from = command["temp_path"] as? String,
              let to = command["destination_path"] as? String
            else { throw IosWebDavFailure.code("outcome_unknown") }
            try transport.move(from, to)
            outcome = ["type": "ok"]
          case "complete_job":
            guard let raw = command["job"] as? [String: Any] else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            var job = try IosSyncEngineClient.uploadFromJson(raw)
            try settle(job)
            job.phase = "completed"
            job.issue = nil
            currentJob = job
            outcome = ["type": "ok"]
          case "record_issue":
            guard let jobId = command["job_id"] as? String,
              let code = command["code"] as? String,
              let skipped = command["skipped"] as? Bool
            else { throw IosWebDavFailure.code("outcome_unknown") }
            if let existing = try journal.find(jobId), existing.phase != "completed", !existing.skipped {
              try journal.issue(existing, code: code, skipped: skipped)
              var next = existing
              next.issue = code
              next.skipped = skipped
              currentJob = next
            }
            outcome = ["type": "ok"]
          default:
            throw IosWebDavFailure.code("invalid_request")
          }
        } catch {
          outcome = ["type": "failed", "code": IosWebDavFilesRunner.code(error)]
        }
        try session.reportOutcome(commandId: commandId, outcome: outcome)
      default:
        throw IosWebDavFailure.code("outcome_unknown")
      }
    }
  }
}
