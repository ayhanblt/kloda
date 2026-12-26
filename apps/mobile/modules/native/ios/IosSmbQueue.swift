#if KLODA_SMB_NATIVE
import Foundation
import SQLite3

final class IosSmbQueue {
  static let shared = IosSmbQueue()
  private let worker = DispatchQueue(label: "com.kloda.smb.sender", attributes: .concurrent)
  private var database: IosSmbJournal?
  private var foregroundWork: UUID?
  private let interruptLock = NSLock()
  private var interruptible: Execution?
  private var active: Execution? { didSet { interruptLock.lock(); interruptible = active; interruptLock.unlock() } }
  private var retryWork: DispatchWorkItem?
  private let ui = IosSmbUi()
  private var foreground: Bool { ui.foreground }
  private var protectedData: Bool { ui.protectedData }
  var onIdle: (() -> Void)?
  private final class Execution {
    let token = UUID()
    private let cancelLock = NSLock()
    private var cancelled = false
    func cancel() { cancelLock.lock(); cancelled = true; cancelLock.unlock() }
    var isCancelled: Bool { cancelLock.lock(); defer { cancelLock.unlock() }; return cancelled }
    func checkCancellation() throws { cancelLock.lock(); defer { cancelLock.unlock() }; if cancelled { throw IosSmbFailure(code: "cancelled") } }
    let captured: IosSmbProfileCapture
    let sources: IosSmbSources
    let lease: IosBackgroundLease?
    let finished: ((IosSmbRun) -> Void)?
    var run: IosSmbRun
    var completedBytes: Int64 = 0
    var totalBytes: Int64 = 0
    var completedIds = Set<String>()
    init(captured: IosSmbProfileCapture, sources: IosSmbSources, lease: IosBackgroundLease?, run: IosSmbRun, finished: ((IosSmbRun) -> Void)?) {
      self.captured = captured; self.sources = sources; self.lease = lease; self.run = run; self.finished = finished
    }
  }
  private init() {}
  func activeRunningContext() -> String? { active?.run.phase == "running" ? active?.captured.context : nil }
  func journal() throws -> IosSmbJournal {
    try IosWebDavContext.synchronized {
      if let database { return database }
      let base = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true)
      var directory = base.appendingPathComponent("kloda-smb", isDirectory: true)
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700, .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
      var options = URLResourceValues(); options.isExcludedFromBackup = true; try directory.setResourceValues(options)
      let databaseURL = directory.appendingPathComponent("journal.sqlite")
      #if os(iOS)
      try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: directory.path)
      for path in [databaseURL.path, databaseURL.path + "-wal", databaseURL.path + "-shm"] where FileManager.default.fileExists(atPath: path) {
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: path)
      }
      #endif
      let value = try IosSmbJournal(databaseURL: databaseURL)
      try value.createRuns(); try value.createPlan(); _ = try IosSmbCopyRequests(journal: value); try value.recoverInterrupted()
      // User decision31.10: SMB opt-in stays beside its native profile/job generation fence.
      try value.database.execute("CREATE TABLE IF NOT EXISTS smb_enabled(id INTEGER PRIMARY KEY CHECK(id=1),profile TEXT NOT NULL,enabled INTEGER NOT NULL CHECK(enabled IN(0,1)))")
      database = value; return value
    }
  }
  func attachUI(_ owner: UUID) {
    ui.attach(owner)
    interruptLock.lock(); let prior = interruptible; interruptLock.unlock()
    if let prior, prior.lease == nil { try? pause(code: "os_interrupted", expected: prior.token) }
  }
  func ownsUI(_ owner: UUID) -> Bool { ui.owns(owner) }
  func interactive(_ owner: UUID) -> Bool { ui.interactive(owner) }
  func uiActive(owner: UUID, protected: Bool) { ui.activate(owner, protected: protected) }
  func setProtected(_ value: Bool) { ui.setProtected(value) }
  func uiInactive(owner: UUID) {
    guard ui.deactivate(owner) else { return }
    interruptLock.lock(); let prior = interruptible; interruptLock.unlock()
    if let prior, prior.lease == nil { try? pause(code: "os_interrupted", expected: prior.token) }
  }
  func enabled(_ profile: IosSmbProfile) throws -> Bool {
    let value = profile.target.profileGeneration
    return try journal().database.statement("SELECT 1 FROM smb_enabled WHERE id=1 AND profile=? AND enabled=1", values: [value]) { sqlite3_step($0) == SQLITE_ROW }
  }
  func configure(target: IosSmbTarget, password: String) throws {
    try pause(code: "settings_changed")
    try IosWebDavContext.synchronized {
      let journal = try journal()
      try journal.database.execute("UPDATE smb_enabled SET enabled=0")
      let profile = try IosSmbProfiles(journal: journal).save(target: target, password: password)
      try journal.database.execute("BEGIN IMMEDIATE")
      do {
        guard try journal.profileCurrent(profile.target) else { throw IosSmbFailure(code: "context_changed") }
        try journal.database.execute("INSERT OR REPLACE INTO smb_enabled VALUES(1,?,1)", values: [profile.target.profileGeneration])
        try journal.database.execute("COMMIT")
      } catch { try? journal.database.execute("ROLLBACK"); throw error }
    }
  }
  func enable() throws {
    try pause(code: "settings_changed")
    try IosWebDavContext.synchronized {
      let journal = try journal()
      guard let profile = try IosSmbProfiles(journal: journal).capture()?.profile else { throw IosSmbFailure(code: "profile_missing") }
      try journal.database.execute("BEGIN IMMEDIATE")
      do {
        try journal.invalidate()
        guard try journal.profileCurrent(profile.target) else { throw IosSmbFailure(code: "context_changed") }
        try journal.database.execute("INSERT OR REPLACE INTO smb_enabled VALUES(1,?,1)", values: [profile.target.profileGeneration])
        try journal.database.execute("COMMIT")
      } catch { try? journal.database.execute("ROLLBACK"); throw error }
    }
  }
  func disable() throws {
    try pause(code: "settings_changed")
    try IosWebDavContext.synchronized {
      let value = try journal(); try value.database.execute("BEGIN IMMEDIATE")
      do {
        try value.invalidate(); try value.database.execute("UPDATE smb_enabled SET enabled=0")
        try value.database.execute("COMMIT")
      } catch { try? value.database.execute("ROLLBACK"); throw error }
    }
  }
  func remove() throws {
    try pause(code: "settings_changed")
    try IosWebDavContext.synchronized {
      let value = try journal(); try value.database.execute("BEGIN IMMEDIATE")
      do {
        try value.invalidate()
        try value.database.execute("DELETE FROM smb_enabled")
        try value.database.execute("DELETE FROM smb_profile")
        try value.database.execute("COMMIT")
      } catch { try? value.database.execute("ROLLBACK"); throw error }
      try IosSmbVault.delete()
    }
  }
  func available(lease: IosBackgroundLease?) -> Bool { IosWebDavContext.synchronized { active == nil && foregroundWork == nil && (foreground || lease != nil) } }
  func beginReview(_ ticket: UUID) throws {
    try IosWebDavContext.synchronized {
      guard active == nil, foregroundWork == nil else { throw IosSmbFailure(code: "backup_busy") }; foregroundWork = ticket
    }
  }
  func endReview(_ ticket: UUID) { IosWebDavContext.synchronized { if foregroundWork == ticket { foregroundWork = nil } } }
  func pauseRun(_ id: String, code: String) throws { let token = IosWebDavContext.synchronized { active?.run.id == id ? active?.token : nil }; if let token { try pause(code: code, expected: token) } }
  func pause(code: String = "user_pause", expected: UUID? = nil) throws {
    interruptLock.lock(); let current = interruptible; interruptLock.unlock()
    if expected == nil || current?.token == expected { current?.cancel() }
    var failed = false
    let ended: Execution? = IosWebDavContext.synchronized {
      if let expected, active?.token != expected { return nil }
      let old = active; active = nil; retryWork?.cancel(); retryWork = nil
      if let old {
        old.lease?.cancel()
        do { old.run = try old.run.failed(code, clock: IosAutomaticClock.read()); try journal().saveRun(old.run) }
        catch { failed = true; old.run.phase = "needs_attention"; old.run.error = "storage_failure"; old.run.retryAt = nil; old.run.retryUptime = nil; old.run.boot = nil }
      }
      return old
    }
    if let ended { ended.finished?(ended.run) }
    if failed { throw IosSmbFailure(code: "storage_failure") }
  }
  @discardableResult func start(automatic: Bool = false, lease: IosBackgroundLease? = nil, prior: IosSmbRun? = nil,
    onFinish: ((IosSmbRun) -> Void)? = nil) throws -> [String: Any] {
    let execution = try IosWebDavContext.synchronized { () -> Execution in
      guard active == nil, foregroundWork == nil else { throw IosSmbFailure(code: "backup_busy") }
      guard foreground || lease != nil else { throw IosSmbFailure(code: "candidate_stale") }
      if automatic, try (IosAutomaticPause.requested || IosSyncJournal().automaticPaused()) { throw IosSmbFailure(code: "user_pause") }
      try lease?.check()
      let journal = try journal(), sources = try IosSmbSources.capture(journal: journal)
      guard try !sources.files.isEmpty || !IosPhotosSource.currentSelections().isEmpty else { throw IosSmbFailure(code: "source_unavailable") }
      guard let captured = try IosSmbProfiles(journal: journal).capture(), try enabled(captured.profile) else { throw IosSmbFailure(code: "profile_missing") }
      let clock = try IosAutomaticClock.read()
      let run = try prior ?? IosSmbRun(id: UUID().uuidString.lowercased(), target: captured.profile.target.archiveId(), binding: captured.context, automatic: automatic, occurrence: clock.now)
      guard try run.target == captured.profile.target.archiveId(), run.binding == captured.context, run.automatic == automatic, run.phase == "running" else { throw IosSmbFailure(code: "context_changed") }
      try journal.saveRun(run)
      let value = Execution(captured: captured, sources: sources, lease: lease, run: run, finished: onFinish); active = value; return value
    }
    worker.async { self.attempt(execution) }; return try status()
  }
  private func check(_ value: Execution) throws {
    try IosWebDavContext.synchronized {
      guard active?.token == value.token, value.run.phase == "running", foreground || value.lease != nil else { throw IosSmbFailure(code: "cancelled") }
      try value.checkCancellation(); try value.lease?.check()
      if value.run.automatic, try (IosAutomaticPause.requested || IosSyncJournal().automaticPaused()) { throw IosSmbFailure(code: "user_pause") }
      let journal = try journal()
      guard try enabled(value.captured.profile), try IosSmbProfiles(journal: journal).current(value.captured) else { throw IosSmbFailure(code: "context_changed") }
      try value.sources.check(journal: journal)
    }
  }
  private func attempt(_ value: Execution) {
    do {
      try check(value)
      let estimate = IosPhotosSource.estimatedAllSourceBytes()
      try IosWebDavContext.synchronized {
        try self.check(value)
        value.totalBytes = estimate
      }
      let journal = try journal(), profiles = IosSmbProfiles(journal: journal), snapshots = try IosFilesSnapshot.smb()
      let track = { (job: IosSmbUpload) in
        try IosWebDavContext.synchronized {
          try self.check(value)
          try journal.track(run: value.run, job: job)
          if job.size > 0 && value.completedIds.insert(job.id).inserted {
            value.completedBytes += job.size
          }
        }
      }
      let cancelled = { (try? self.check(value)) == nil }
      let fastCancelled: () -> Bool = {
        value.isCancelled || self.interruptible?.token != value.token || !(self.foreground || value.lease != nil)
      }
      defer { profiles.closeSession() }
      try IosSmbFiles(profiles: profiles, snapshots: snapshots, track: track).run(cancelled: cancelled, fastCancelled: fastCancelled)
      try check(value)
      try IosSmbPhotos(profiles: profiles, snapshots: snapshots, track: track).run(cancelled: cancelled, fastCancelled: fastCancelled)
      finish(value, error: nil)
    } catch { finish(value, error: Self.code(error)) }
  }
  private func finish(_ value: Execution, error: String?) {
    var deliver = false
    do {
      try IosWebDavContext.synchronized {
        guard active?.token == value.token else { return }
        var outcome = error
        if outcome == nil {
          try check(value)
          let counts = try journal().runCounts(value.run.id)
          if counts["operations"] != counts["completedOperations"] { outcome = "review_required" }
        }
        if let outcome { value.run = try value.run.failed(outcome, clock: IosAutomaticClock.read()) }
        else { value.run.phase = "finished"; value.run.error = nil }
        try journal().saveRun(value.run)
        if value.run.phase == "waiting", !value.run.automatic, foreground { arm(value) }
        else { active = nil; value.lease?.cancel(); deliver = true }
      }
    } catch {
      IosWebDavContext.synchronized { if active?.token == value.token { active = nil } }
      value.lease?.cancel(); value.run.phase = "needs_attention"; value.run.error = "storage_failure"
      value.run.retryAt = nil; value.run.retryUptime = nil; value.run.boot = nil; deliver = true
    }
    if deliver { value.finished?(value.run); onIdle?() }
  }
  private func arm(_ value: Execution) {
    retryWork?.cancel()
    let work = DispatchWorkItem {
      var terminal = false
      do {
        let ready = try IosWebDavContext.synchronized { () -> Bool in
          guard self.active?.token == value.token, self.foreground else { return false }
          let journal = try self.journal()
          guard try IosSmbProfiles(journal: journal).current(value.captured) else { throw IosSmbFailure(code: "context_changed") }
          try value.sources.check(journal: journal)
          guard let next = try value.run.retried(clock: IosAutomaticClock.read()) else { self.arm(value); return false }
          value.run = next; try journal.saveRun(next)
          if next.phase == "waiting" { self.arm(value); return false }
          if next.phase != "running" { self.active = nil; value.lease?.cancel(); terminal = true }
          return next.phase == "running"
        }
        if ready { self.attempt(value) }
        if terminal { value.finished?(value.run); self.onIdle?() }
      } catch { try? self.pause(code: Self.code(error), expected: value.token) }
    }
    retryWork = work
    let delay = max(0, value.run.retryUptime! - ((try? IosAutomaticClock.read().uptime) ?? 0))
    worker.asyncAfter(deadline: .now() + Double(delay) / 1000, execute: work)
  }
  func status() throws -> [String: Any] {
    try IosWebDavContext.synchronized {
      let journal = try journal(), profile = try IosSmbProfiles(journal: journal).capture()?.profile
      var result: [String: Any] = ["running": active?.run.phase == "running", "configured": profile != nil, "enabled": false]
      if let profile {
        let target = try profile.target.archiveId(); result["targetId"] = target; result["enabled"] = try enabled(profile)
        result["config"] = ["address": profile.target.address, "port": profile.target.port, "share": profile.target.share, "root": profile.target.root, "username": profile.target.username, "domain": profile.target.domain]
        if let run = try journal.run(target: target) {
          let state = active?.run.id != run.id && (run.phase == "running" || !run.automatic && run.phase == "waiting") ? "paused" : run.phase
          var view: [String: Any] = ["id": run.id, "targetId": target, "automatic": run.automatic, "state": state, "attempts": run.attempts, "osAttempts": run.osAttempts, "counts": try journal.runCounts(run.id)]
          if let error = run.error { view["errorCode"] = error }; if state == "waiting", let due = run.retryAt { view["retryAt"] = String(due) }
          if state == "running", let current = active, current.run.id == run.id, current.totalBytes > 0 {
            let total = current.totalBytes
            view["completedBytes"] = String(min(total, current.completedBytes))
            view["totalBytes"] = String(total)
          }
          result["run"] = view
        }
      }
      return result
    }
  }
  static func code(_ error: Error) -> String { (error as? IosSmbFailure)?.code ?? IosFilesQueue.failure(error).code }
}
#endif
