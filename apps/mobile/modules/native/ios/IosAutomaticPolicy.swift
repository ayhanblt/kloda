import Foundation

struct IosAutomaticRun: Codable, Equatable {
  var id: String
  var binding: String
  var recordId: String
  var occurrence: Int64
  var phase = "running"
  var osAttempts = 1
  var accessAttempts = 0
  var updated = false
  var retryAt: Int64?
  var errorCode: String?
  var retryUptime: Int64?
  var retryBoot: String?

  func validate() throws {
    let decoded = Data(base64Encoded: recordId.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/") + "==")
    let canonical = decoded?.base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    guard !id.isEmpty, id.utf8.count <= 255, !id.utf8.contains(0),
      !binding.isEmpty, binding.utf8.count <= 4096, !binding.utf8.contains(0),
      decoded?.count == 16, canonical == recordId, occurrence >= 0,
      ["running", "waiting", "finished", "exhausted", "paused"].contains(phase),
      (1...5).contains(osAttempts), (0...5).contains(accessAttempts),
      !updated || phase == "finished" && errorCode == nil,
      errorCode == nil || (!errorCode!.isEmpty && errorCode!.utf8.count <= 128 && !errorCode!.utf8.contains(0)) else {
      throw IosAutomaticPolicy.error("outcome_unknown")
    }
    if phase == "waiting" {
      guard let retryAt, let retryUptime, let retryBoot, retryAt >= 0, retryUptime >= 0,
        !retryBoot.isEmpty, retryBoot.utf8.count <= 255, !retryBoot.utf8.contains(0),
        IosAutomaticPolicy.retryDelay(errorCode) != nil else {
        throw IosAutomaticPolicy.error("outcome_unknown")
      }
    } else if retryAt != nil || retryUptime != nil || retryBoot != nil {
      throw IosAutomaticPolicy.error("outcome_unknown")
    }
  }

  func toEngineRun() -> IosSyncEngineClient.EngineRun {
    IosSyncEngineClient.EngineRun(
      id: id,
      family: IosSyncEngineClient.familyPcDesktop,
      target: recordId,
      binding: binding,
      automatic: true,
      occurrence: occurrence,
      phase: phase,
      attempts: accessAttempts,
      osAttempts: osAttempts,
      error: errorCode,
      retryAt: retryAt,
      retryUptime: retryUptime,
      boot: retryBoot
    )
  }

  init(engine: IosSyncEngineClient.EngineRun, updated: Bool = false) {
    self.id = engine.id
    self.binding = engine.binding
    self.recordId = engine.target
    self.occurrence = engine.occurrence
    self.phase = engine.phase
    self.osAttempts = engine.osAttempts
    self.accessAttempts = engine.attempts
    self.updated = updated
    self.retryAt = engine.retryAt
    self.errorCode = engine.error
    self.retryUptime = engine.retryUptime
    self.retryBoot = engine.boot
  }

  init(
    id: String,
    binding: String,
    recordId: String,
    occurrence: Int64,
    phase: String = "running",
    osAttempts: Int = 1,
    accessAttempts: Int = 0,
    updated: Bool = false,
    retryAt: Int64? = nil,
    errorCode: String? = nil,
    retryUptime: Int64? = nil,
    retryBoot: String? = nil
  ) {
    self.id = id
    self.binding = binding
    self.recordId = recordId
    self.occurrence = occurrence
    self.phase = phase
    self.osAttempts = osAttempts
    self.accessAttempts = accessAttempts
    self.updated = updated
    self.retryAt = retryAt
    self.errorCode = errorCode
    self.retryUptime = retryUptime
    self.retryBoot = retryBoot
  }
}

enum IosAutomaticPolicy {
  static let accessDelay: Int64 = 60_000
  static let osDelay: Int64 = 300_000

  private static func mapEngineError(_ err: Error) -> Error {
    if let code = IosSyncEngineClient.extractErrorCode(err) { return error(code) }
    return err
  }

  static func retryDelay(_ code: String?) -> Int64? {
    guard let code, !code.isEmpty else { return nil }
    guard let cls = try? IosSyncEngineClient.classifyError(code, family: IosSyncEngineClient.familyPcDesktop) else {
      return nil
    }
    if cls.isAccessRetryable { return accessDelay }
    if cls.isOsRetryable { return osDelay }
    return nil
  }

  static func error(_ code: String) -> NSError {
    NSError(domain: "KlodaSyncJournal", code: 1, userInfo: [NSLocalizedDescriptionKey: code])
  }

  /// A returned waiting/exhausted value is a durable clock transition, never an execution lease.
  static func start(prior: IosAutomaticRun?, binding: String, recordId: String, occurrence: Int64,
    now: Int64, uptime: Int64, boot: String?) throws -> IosAutomaticRun? {
    try clock(now, uptime)
    if let prior { try prior.validate() }
    guard let prior, prior.binding == binding, prior.recordId == recordId, prior.occurrence == occurrence else {
      guard now >= occurrence else { return nil }
      let value = IosAutomaticRun(id: UUID().uuidString, binding: binding, recordId: recordId, occurrence: occurrence)
      try value.validate()
      return value
    }
    guard prior.phase == "waiting" else { return nil }
    do {
      switch try IosSyncEngineClient.evalRunRetryState(prior.toEngineRun(), clock: (now, uptime, boot)) {
      case .notWaiting, .notDue:
        return nil
      case .rearmed(let next), .ready(let next):
        let value = IosAutomaticRun(engine: next, updated: false)
        try value.validate()
        return value
      }
    } catch {
      throw mapEngineError(error)
    }
  }

  static func accessStarted(_ run: IosAutomaticRun) throws -> IosAutomaticRun {
    try run.validate()
    guard run.phase == "running" else { throw error("retry_exhausted") }
    var value = run
    if value.accessAttempts == 0 { value.accessAttempts = 1 }
    return value
  }

  static func accessFailed(_ run: IosAutomaticRun, code: String, now: Int64, uptime: Int64, boot: String?) throws -> IosAutomaticRun {
    try run.validate(); try clock(now, uptime)
    guard run.phase == "running", run.accessAttempts > 0 else { throw error("outcome_unknown") }
    let cls: IosSyncEngineClient.ErrorClass
    do {
      cls = try IosSyncEngineClient.classifyError(code, family: IosSyncEngineClient.familyPcDesktop)
    } catch {
      throw mapEngineError(error)
    }
    if code == "settings_changed" || cls.isAccessRetryable || (!cls.isOsRetryable && !cls.isPause) {
      do {
        let next = try IosSyncEngineClient.evalRunFail(run.toEngineRun(), code: code, clock: (now, uptime, boot))
        let value = IosAutomaticRun(engine: next, updated: false)
        try value.validate()
        return value
      } catch {
        throw mapEngineError(error)
      }
    }
    let value = ended(run, phase: "exhausted", code: code)
    try value.validate()
    return value
  }

  static func stoppedBeforeAdmission(_ candidate: IosAutomaticRun, priorAccess: Int, now: Int64, uptime: Int64, boot: String?) throws -> IosAutomaticRun {
    var value = candidate
    guard (0...candidate.accessAttempts).contains(priorAccess) else { throw error("outcome_unknown") }
    value.accessAttempts = priorAccess
    return try osStopped(value, now: now, uptime: uptime, boot: boot)
  }

  static func osStopped(_ run: IosAutomaticRun, now: Int64, uptime: Int64, boot: String?, userPause: Bool = false) throws -> IosAutomaticRun {
    try run.validate(); try clock(now, uptime)
    guard run.phase == "running" else { return run }
    do {
      let next = try IosSyncEngineClient.evalRunFail(
        run.toEngineRun(),
        code: userPause ? "paused" : "os_interrupted",
        clock: (now, uptime, boot)
      )
      let value = IosAutomaticRun(engine: next, updated: false)
      try value.validate()
      return value
    } catch {
      throw mapEngineError(error)
    }
  }

  static func completed(_ run: IosAutomaticRun, errorCode: String? = nil) throws -> IosAutomaticRun {
    try run.validate()
    guard run.phase == "running" else { throw error("paused") }
    if let errorCode {
      let value = ended(run, phase: "exhausted", code: errorCode)
      try value.validate()
      return value
    }
    do {
      let next = try IosSyncEngineClient.evalRunFinish(run.toEngineRun(), countsMatch: true, clock: (0, 0, nil))
      let value = IosAutomaticRun(engine: next, updated: true)
      try value.validate()
      return value
    } catch {
      throw mapEngineError(error)
    }
  }

  static func resumed(_ run: IosAutomaticRun, now: Int64, uptime: Int64, boot: String?) throws -> IosAutomaticRun {
    try run.validate(); try clock(now, uptime)
    do {
      let next = try IosSyncEngineClient.evalRunResumeUserPause(run.toEngineRun())
      let value = IosAutomaticRun(engine: next, updated: false)
      try value.validate()
      return value
    } catch {
      throw mapEngineError(error)
    }
  }

  static func settingsChanged(_ run: IosAutomaticRun) -> IosAutomaticRun {
    guard !["finished", "exhausted"].contains(run.phase) else { return run }
    if let next = try? IosSyncEngineClient.evalRunFail(run.toEngineRun(), code: "settings_changed", clock: (0, 0, nil)) {
      return IosAutomaticRun(engine: next, updated: false)
    }
    return ended(run, phase: "paused", code: "settings_changed")
  }

  private static func ended(_ run: IosAutomaticRun, phase: String, code: String?) -> IosAutomaticRun {
    var value = run
    value.phase = phase; value.errorCode = code; value.updated = false
    value.retryAt = nil; value.retryUptime = nil; value.retryBoot = nil
    return value
  }

  private static func clock(_ now: Int64, _ uptime: Int64) throws {
    guard now >= 0, uptime >= 0 else { throw error("retry_clock_unavailable") }
  }
}

// A failed pause write must still stop every destination and fence new automatic work.
enum IosAutomaticPause {
  private static let lock = NSLock()
  private static var value = false
  static var requested: Bool {
    get { lock.lock(); defer { lock.unlock() }; return value }
    set { lock.lock(); value = newValue; lock.unlock() }
  }
  static func stop(_ actions: [() throws -> Void]) throws {
    requested = true
    var failure: Error?
    for action in actions { do { try action() } catch { failure = failure ?? error } }
    if let failure { throw failure }
  }
}
