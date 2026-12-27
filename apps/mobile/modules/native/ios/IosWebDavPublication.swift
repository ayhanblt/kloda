import Foundation

// Same advanced-WebDAV contract as Desktop: intent/equality alone never proves ownership.
final class IosWebDavPublication {
  private static let lock = NSLock()
  private static var active = Set<String>()
  let journal: IosWebDavJournal
  let inspect: (String, IosWebDavUpload) throws -> String
  let upload: (String, IosWebDavUpload) throws -> Void
  let move: (String, String) throws -> Void
  let check: () throws -> Void
  let complete: (IosWebDavUpload) throws -> Void

  init(
    journal: IosWebDavJournal,
    inspect: @escaping (String, IosWebDavUpload) throws -> String,
    upload: @escaping (String, IosWebDavUpload) throws -> Void,
    move: @escaping (String, String) throws -> Void,
    check: @escaping () throws -> Void,
    complete: @escaping (IosWebDavUpload) throws -> Void
  ) {
    self.journal = journal
    self.inspect = inspect
    self.upload = upload
    self.move = move
    self.check = check
    self.complete = complete
  }

  static func temporary(_ value: IosWebDavUpload) -> String {
    if let path = try? IosSyncEngineClient.temporaryPath(relativePath: value.relativePath, jobId: value.id) {
      return path
    }
    return value.relativePath.split(separator: "/").dropLast().joined(separator: "/") + "/.kloda-upload-" + value.id
  }

  static func tryAcquireJob(_ id: String) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    return active.insert(id).inserted
  }

  static func releaseJob(_ id: String) {
    lock.lock()
    active.remove(id)
    lock.unlock()
  }

  static func withJob<T>(_ id: String, _ action: () throws -> T) throws -> T {
    guard tryAcquireJob(id) else { throw IosWebDavFailure.code("backup_busy") }
    defer { releaseJob(id) }
    return try action()
  }

  @discardableResult
  func execute(_ id: String) throws -> Bool {
    let config: [String: Any] = [
      "session": "cloud_execute",
      "family": IosSyncEngineClient.familyCloudDav,
      "job_id": id,
    ]
    return try drive(id: id, config: config, validate: nil)
  }

  func review(_ id: String, action: String, validate: (IosWebDavUpload) throws -> Void) throws -> Bool {
    var config: [String: Any] = [
      "session": "cloud_review",
      "family": IosSyncEngineClient.familyCloudDav,
      "job_id": id,
      "action": action,
    ]
    if action == "keep_both" {
      config["utc_timestamp"] = IosSyncEngineClient.utcTimestampNow()
      config["nonce8"] = IosSyncEngineClient.nonce8()
    }
    return try withoutActuallyEscaping(validate) { escapingValidate in
      try drive(id: id, config: config, validate: escapingValidate)
    }
  }

  private func drive(id: String, config: [String: Any], validate: ((IosWebDavUpload) throws -> Void)?) throws -> Bool {
    var holdsLock = false
    var currentJob: IosWebDavUpload?
    let session = try IosSyncEngineSession(config: config)
    defer {
      session.destroy()
      if holdsLock { Self.releaseJob(id) }
    }
    while true {
      let step = try session.nextAction()
      guard let status = step["status"] as? String else {
        throw IosWebDavFailure.code("outcome_unknown")
      }
      switch status {
      case "finished":
        guard let result = step["result"] as? [String: Any],
          let executed = result["executed"] as? Bool
        else {
          throw IosWebDavFailure.code("outcome_unknown")
        }
        return executed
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
          case "acquire_job_lock":
            let jobId = command["job_id"] as? String ?? id
            guard Self.tryAcquireJob(jobId) else { throw IosWebDavFailure.code("backup_busy") }
            holdsLock = true
            outcome = ["type": "ok"]
          case "release_job_lock":
            let jobId = command["job_id"] as? String ?? id
            if holdsLock {
              Self.releaseJob(jobId)
              holdsLock = false
            }
            outcome = ["type": "ok"]
          case "check_context":
            try check()
            outcome = ["type": "ok"]
          case "load_job":
            let jobId = command["job_id"] as? String ?? id
            let found = try journal.find(jobId)
            currentJob = found
            let path = try found.map { try journal.publication($0) }
            outcome = [
              "type": "job_loaded",
              "job": found.map(IosSyncEngineClient.uploadToJson) ?? NSNull(),
              "publication_path": path as Any? ?? NSNull(),
            ]
          case "validate_review_source":
            guard let raw = command["job"] as? [String: Any] else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let target = try IosSyncEngineClient.uploadFromJson(raw)
            try validate?(target)
            outcome = ["type": "ok"]
          case "validate_source":
            outcome = ["type": "ok"]
          case "inspect_remote":
            guard let path = command["path"] as? String,
              let raw = command["job"] as? [String: Any]
            else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let target = try IosSyncEngineClient.uploadFromJson(raw)
            let state = try inspect(path, target)
            outcome = ["type": "remote_inspected", "state": state]
          case "upload_temp":
            guard let tempPath = command["temp_path"] as? String,
              let raw = command["job"] as? [String: Any]
            else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let target = try IosSyncEngineClient.uploadFromJson(raw)
            try upload(tempPath, target)
            outcome = ["type": "ok"]
          case "advance_job_phase":
            guard let jobId = command["job_id"] as? String,
              let toPhase = command["to"] as? String
            else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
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
            else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            try move(from, to)
            outcome = ["type": "ok"]
          case "choose_publication_path":
            guard let jobId = command["job_id"] as? String,
              let path = command["path"] as? String
            else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let existing = try (currentJob?.id == jobId ? currentJob : nil) ?? journal.find(jobId)
            guard let job = existing else { throw IosWebDavFailure.code("outcome_unknown") }
            try journal.choosePublication(job, path: path)
            outcome = ["type": "ok"]
          case "clear_job_issue":
            guard let jobId = command["job_id"] as? String else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            let existing = try (currentJob?.id == jobId ? currentJob : nil) ?? journal.find(jobId)
            guard let job = existing else { throw IosWebDavFailure.code("outcome_unknown") }
            try journal.clearIssue(job)
            var next = job
            next.issue = nil
            currentJob = next
            outcome = ["type": "ok"]
          case "record_issue":
            guard let jobId = command["job_id"] as? String,
              let code = command["code"] as? String,
              let skipped = command["skipped"] as? Bool
            else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            if let existing = try journal.find(jobId), existing.phase != "completed", !existing.skipped {
              try journal.issue(existing, code: code, skipped: skipped)
              var next = existing
              next.issue = code
              next.skipped = skipped
              currentJob = next
            }
            outcome = ["type": "ok"]
          case "complete_job":
            guard let raw = command["job"] as? [String: Any] else {
              throw IosWebDavFailure.code("outcome_unknown")
            }
            var target = try IosSyncEngineClient.uploadFromJson(raw)
            try complete(target)
            target.phase = "completed"
            target.issue = nil
            currentJob = target
            outcome = ["type": "ok"]
          default:
            throw IosWebDavFailure.code("invalid_request")
          }
        } catch {
          outcome = ["type": "failed", "code": IosSyncEngineClient.failureCode(error)]
        }
        try session.reportOutcome(commandId: commandId, outcome: outcome)
      default:
        throw IosWebDavFailure.code("outcome_unknown")
      }
    }
  }
}
