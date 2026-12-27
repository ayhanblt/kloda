import Foundation

@_silgen_name("kloda_sync_engine_create")
private func klodaSyncEngineCreate(
  _ input: UnsafePointer<UInt8>,
  _ inputLen: Int,
  _ outHandle: UnsafeMutablePointer<UInt64>
) -> Int32

@_silgen_name("kloda_sync_engine_next_action")
private func klodaSyncEngineNextAction(
  _ handle: UInt64,
  _ output: UnsafeMutablePointer<UInt8>?,
  _ outputCap: Int,
  _ outWritten: UnsafeMutablePointer<Int>
) -> Int32

@_silgen_name("kloda_sync_engine_report_outcome")
private func klodaSyncEngineReportOutcome(
  _ handle: UInt64,
  _ input: UnsafePointer<UInt8>,
  _ inputLen: Int
) -> Int32

@_silgen_name("kloda_sync_engine_destroy")
private func klodaSyncEngineDestroy(_ handle: UInt64) -> Int32

@_silgen_name("kloda_sync_engine_eval")
private func klodaSyncEngineEval(
  _ input: UnsafePointer<UInt8>,
  _ inputLen: Int,
  _ output: UnsafeMutablePointer<UInt8>?,
  _ outputCap: Int,
  _ outWritten: UnsafeMutablePointer<Int>
) -> Int32

struct IosSyncEngineFailure: Error, Equatable {
  let code: String
  let jobId: String?
  init(code: String, jobId: String? = nil) {
    self.code = code
    self.jobId = jobId
  }
}

private func syncEngineError(_ code: String) -> Error {
  #if KLODA_SYNC_ENGINE_CORE_ONLY
  return IosSyncEngineFailure(code: code)
  #else
  return IosWebDavFailure.code(code)
  #endif
}

final class IosSyncEngineSession {
  private var handle: UInt64

  init(config: [String: Any]) throws {
    let data = try JSONSerialization.data(withJSONObject: config)
    var outHandle: UInt64 = 0
    let code = data.withUnsafeBytes { buf -> Int32 in
      guard let base = buf.bindMemory(to: UInt8.self).baseAddress else { return 1 }
      return klodaSyncEngineCreate(base, buf.count, &outHandle)
    }
    guard code == 0, outHandle > 0 else {
      throw syncEngineError("invalid_request")
    }
    self.handle = outHandle
  }

  deinit {
    destroy()
  }

  func nextAction() throws -> [String: Any] {
    guard handle > 0 else { throw syncEngineError("outcome_unknown") }
    let data = try IosSyncEngineClient.readTwoPass { ptr, cap, written in
      klodaSyncEngineNextAction(self.handle, ptr, cap, written)
    }
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    return obj
  }

  func reportOutcome(commandId: UInt64, outcome: [String: Any]) throws {
    guard handle > 0 else { throw syncEngineError("outcome_unknown") }
    let envelope: [String: Any] = ["command_id": commandId, "outcome": outcome]
    let data = try JSONSerialization.data(withJSONObject: envelope)
    let code = data.withUnsafeBytes { buf -> Int32 in
      guard let base = buf.bindMemory(to: UInt8.self).baseAddress else { return 1 }
      return klodaSyncEngineReportOutcome(self.handle, base, buf.count)
    }
    guard code == 0 else {
      throw syncEngineError("invalid_request")
    }
  }

  func destroy() {
    if handle > 0 {
      let current = handle
      handle = 0
      _ = klodaSyncEngineDestroy(current)
    }
  }
}

enum IosSyncEngineClient {
  static let familyCloudDav = "cloud_dav"
  static let familyLanSftp = "lan_sftp"
  static let familyLanSmb = "lan_smb"
  static let familyLanFtps = "lan_ftps"
  static let familyPcDesktop = "pc_desktop"

  struct ErrorClass {
    let isAccessRetryable: Bool
    let isOsRetryable: Bool
    let isPause: Bool
    let isFatalInPool: Bool
    let recordsJobIssue: Bool
  }

  struct EngineRun: Equatable {
    let id: String
    let family: String
    let target: String
    let binding: String
    let automatic: Bool
    let occurrence: Int64
    let phase: String
    let attempts: Int
    let osAttempts: Int
    let error: String?
    let retryAt: Int64?
    let retryUptime: Int64?
    let boot: String?
  }

  struct EnginePlan: Equatable {
    let target: String
    let binding: String
    let occurrence: Int64
    let due: Int64
    let run: String?
  }

  enum ScheduleSpec {
    case live(minPeriodMs: Int64)
    case scheduled(nextFromNowMs: Int64, nextAfterOccurrenceMs: Int64?)

    func json() -> [String: Any] {
      switch self {
      case .live(let minPeriodMs):
        return ["mode": "live", "min_period_ms": minPeriodMs]
      case .scheduled(let nextFromNowMs, let nextAfterOccurrenceMs):
        return [
          "mode": "scheduled",
          "next_from_now_ms": nextFromNowMs,
          "next_after_occurrence_ms": nextAfterOccurrenceMs as Any? ?? NSNull(),
        ]
      }
    }
  }

  struct EnginePlanInput {
    let family: String
    let target: String
    let binding: String
    let existingPlan: EnginePlan?
    let existingRun: EngineRun?
    let isActiveLease: Bool
    let schedule: ScheduleSpec
  }

  struct EngineSettledDestination {
    let target: String
    let planToSave: EnginePlan?
    let expectedPlan: EnginePlan?
    let runToSave: EngineRun?
    let effectivePlan: EnginePlan?
  }

  struct EngineSettledPlans {
    let destinations: [EngineSettledDestination]
    let selectedTarget: String?
    let selectedPlan: EnginePlan?
  }

  enum LanPriorResult {
    case none
    case knownCompleted(String)
    case unresolved(String)
  }

  enum LanTransferResult {
    case transferred
    case nativeFailed(nativeCode: Int32, hadWireAck: Bool)
  }

  struct LanPublishOutcome {
    let jobId: String
    let reusedKnown: Bool
    let retriedOnce: Bool
  }

  struct LanPublishHandlers {
    let checkContext: () throws -> Void
    let checkPrior: () throws -> LanPriorResult
    let verifyRemoteCompleted: (String) throws -> Bool
    let validateSource: (String?) throws -> Void
    let recordVerification: (String, Bool) throws -> Void
    let insertJob: () throws -> Void
    let openSession: () throws -> Void
    let closeSession: () throws -> Void
    let executeTransfer: () throws -> LanTransferResult
    let completeJob: () throws -> Void
    let markIssue: (Int32) throws -> Void
  }

  fileprivate static func readTwoPass(
    _ call: (UnsafeMutablePointer<UInt8>?, Int, UnsafeMutablePointer<Int>) -> Int32
  ) throws -> Data {
    var buffer = [UInt8](repeating: 0, count: 4096)
    var written = 0
    var status = buffer.withUnsafeMutableBufferPointer { call($0.baseAddress, $0.count, &written) }
    if status == 2 {
      guard written > 0, written <= 4 * 1024 * 1024 else {
        throw syncEngineError("outcome_unknown")
      }
      buffer = [UInt8](repeating: 0, count: written)
      status = buffer.withUnsafeMutableBufferPointer { call($0.baseAddress, $0.count, &written) }
    }
    guard status == 0 else {
      throw syncEngineError("outcome_unknown")
    }
    return Data(buffer.prefix(written))
  }

  static func evalRaw(_ request: [String: Any]) throws -> [String: Any] {
    let input = try JSONSerialization.data(withJSONObject: request)
    let output = try input.withUnsafeBytes { buf -> Data in
      guard let base = buf.bindMemory(to: UInt8.self).baseAddress else {
        throw syncEngineError("invalid_request")
      }
      return try readTwoPass { outPtr, outCap, written in
        klodaSyncEngineEval(base, buf.count, outPtr, outCap, written)
      }
    }
    guard let response = try JSONSerialization.jsonObject(with: output) as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    if response["ok"] as? Bool != true {
      let code = (response["error"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "outcome_unknown"
      throw syncEngineError(code)
    }
    return response
  }

  static func temporaryPath(relativePath: String, jobId: String) throws -> String {
    let resp = try evalRaw([
      "op": "temporary_path",
      "relative_path": relativePath,
      "job_id": jobId,
    ])
    guard let value = resp["value"] as? String else {
      throw syncEngineError("outcome_unknown")
    }
    return value
  }

  static func conflictCopyPath(
    relativePath: String,
    sha256: String,
    nonce8: String,
    utcTimestamp: String = utcTimestampNow()
  ) throws -> String {
    let resp = try evalRaw([
      "op": "conflict_copy_path",
      "relative_path": relativePath,
      "utc_timestamp": utcTimestamp,
      "sha256": sha256,
      "nonce8": nonce8,
    ])
    guard let value = resp["value"] as? String else {
      throw syncEngineError("outcome_unknown")
    }
    return value
  }

  static func classifyError(_ code: String, family: String = familyCloudDav) throws -> ErrorClass {
    let resp = try evalRaw([
      "op": "classify_error",
      "family": family,
      "code": code,
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    return ErrorClass(
      isAccessRetryable: obj["is_access_retryable"] as? Bool ?? false,
      isOsRetryable: obj["is_os_retryable"] as? Bool ?? false,
      isPause: obj["is_pause"] as? Bool ?? false,
      isFatalInPool: obj["is_fatal_in_pool"] as? Bool ?? true,
      recordsJobIssue: obj["records_job_issue"] as? Bool ?? true
    )
  }

  static func evalRunFail(
    _ run: EngineRun,
    code: String,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> EngineRun {
    let resp = try evalRaw([
      "op": "run_fail",
      "run": engineRunToJson(run),
      "code": code,
      "clock": clockToJson(clock),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    return try engineRunFromJson(obj)
  }

  enum RetryState: Equatable {
    case notWaiting
    case notDue(remainingMs: Int64)
    case rearmed(EngineRun)
    case ready(EngineRun)
  }

  static func evalRunRetryState(
    _ run: EngineRun,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> RetryState {
    let resp = try evalRaw([
      "op": "run_evaluate_retry",
      "run": engineRunToJson(run),
      "clock": clockToJson(clock),
    ])
    guard let obj = resp["value"] as? [String: Any], let status = obj["status"] as? String else {
      throw syncEngineError("outcome_unknown")
    }
    switch status {
    case "not_waiting":
      return .notWaiting
    case "not_due":
      guard let remaining = int64(obj["remaining_ms"]) else {
        throw syncEngineError("outcome_unknown")
      }
      return .notDue(remainingMs: remaining)
    case "rearmed":
      guard let next = obj["run"] as? [String: Any] else {
        throw syncEngineError("outcome_unknown")
      }
      return .rearmed(try engineRunFromJson(next))
    case "ready":
      guard let next = obj["run"] as? [String: Any] else {
        throw syncEngineError("outcome_unknown")
      }
      return .ready(try engineRunFromJson(next))
    default:
      throw syncEngineError("outcome_unknown")
    }
  }

  static func evalRunEvaluateRetry(
    _ run: EngineRun,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> EngineRun? {
    switch try evalRunRetryState(run, clock: clock) {
    case .notWaiting, .notDue:
      return nil
    case .rearmed(let next), .ready(let next):
      return next
    }
  }

  static func evalRunFinish(
    _ run: EngineRun,
    countsMatch: Bool,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> EngineRun {
    let resp = try evalRaw([
      "op": "run_finish",
      "run": engineRunToJson(run),
      "counts_match": countsMatch,
      "clock": clockToJson(clock),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    return try engineRunFromJson(obj)
  }

  static func evalRunResumeUserPause(_ run: EngineRun) throws -> EngineRun {
    let resp = try evalRaw([
      "op": "run_resume_user_pause",
      "run": engineRunToJson(run),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    return try engineRunFromJson(obj)
  }

  static func evalSettlePlans(
    inputs: [EnginePlanInput],
    clock: (now: Int64, uptime: Int64, boot: String?),
    clockChanged: Bool
  ) throws -> EngineSettledPlans {
    let encoded: [[String: Any]] = inputs.map { input in
      [
        "family": input.family,
        "target": input.target,
        "binding": input.binding,
        "existing_plan": input.existingPlan.map(enginePlanToJson) ?? NSNull(),
        "existing_run": input.existingRun.map(engineRunToJson) ?? NSNull(),
        "is_active_lease": input.isActiveLease,
        "schedule": input.schedule.json(),
      ]
    }
    let resp = try evalRaw([
      "op": "settle_plans",
      "inputs": encoded,
      "clock": clockToJson(clock),
      "clock_changed": clockChanged,
    ])
    guard let obj = resp["value"] as? [String: Any],
      let rawDests = obj["destinations"] as? [[String: Any]]
    else {
      throw syncEngineError("outcome_unknown")
    }
    let dests = try rawDests.map { item -> EngineSettledDestination in
      guard let target = item["target"] as? String else {
        throw syncEngineError("outcome_unknown")
      }
      return EngineSettledDestination(
        target: target,
        planToSave: (item["plan_to_save"] as? [String: Any]).map(enginePlanFromJson),
        expectedPlan: (item["expected_plan"] as? [String: Any]).map(enginePlanFromJson),
        runToSave: try (item["run_to_save"] as? [String: Any]).map(engineRunFromJson),
        effectivePlan: (item["effective_plan"] as? [String: Any]).map(enginePlanFromJson)
      )
    }
    return EngineSettledPlans(
      destinations: dests,
      selectedTarget: obj["selected_target"] as? String,
      selectedPlan: (obj["selected_plan"] as? [String: Any]).map(enginePlanFromJson)
    )
  }

  static func evalFinishPlan(
    _ plan: EnginePlan,
    result: EngineRun,
    clock: (now: Int64, uptime: Int64, boot: String?),
    schedule: ScheduleSpec
  ) throws -> EnginePlan {
    let resp = try evalRaw([
      "op": "finish_plan",
      "plan": enginePlanToJson(plan),
      "result_run": engineRunToJson(result),
      "clock": clockToJson(clock),
      "schedule": schedule.json(),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    return enginePlanFromJson(obj)
  }

  static func evalDeferPlan(_ plan: EnginePlan, nowMs: Int64, deferMs: Int64) throws -> EnginePlan {
    let resp = try evalRaw([
      "op": "defer_plan",
      "plan": enginePlanToJson(plan),
      "now_ms": nowMs,
      "defer_ms": deferMs,
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw syncEngineError("outcome_unknown")
    }
    return enginePlanFromJson(obj)
  }

  static func shouldWriteRecoveryCatalog(outcomeError: String?, hasCatalogKeys: Bool) throws -> Bool {
    let resp = try evalRaw([
      "op": "should_write_recovery_catalog",
      "outcome_error": outcomeError as Any? ?? NSNull(),
      "has_catalog_keys": hasCatalogKeys,
    ])
    guard let value = resp["value"] as? Bool else {
      throw syncEngineError("outcome_unknown")
    }
    return value
  }

  static func runLanPublish(
    family: String,
    jobId: String,
    target: String,
    binding: String,
    reuseKnown: Bool,
    alreadyInserted: Bool,
    allowPreAckRetry: Bool,
    hasOpenSession: Bool,
    errorCode: (Error) -> String,
    handlers: LanPublishHandlers
  ) throws -> LanPublishOutcome {
    let config: [String: Any] = [
      "session": "lan_session_publish",
      "family": family,
      "job_id": jobId,
      "target": target,
      "binding": binding,
      "reuse_known": reuseKnown,
      "already_inserted": alreadyInserted,
      "allow_pre_ack_retry": allowPreAckRetry,
      "has_open_session": hasOpenSession,
    ]
    let session = try IosSyncEngineSession(config: config)
    defer { session.destroy() }
    while true {
      let step = try session.nextAction()
      guard let status = step["status"] as? String else {
        throw IosSyncEngineFailure(code: "outcome_unknown", jobId: jobId)
      }
      switch status {
      case "finished":
        guard let result = step["result"] as? [String: Any],
          let finishedJobId = result["job_id"] as? String,
          let reusedKnown = result["reused_known"] as? Bool,
          let retriedOnce = result["retried_once"] as? Bool
        else {
          throw IosSyncEngineFailure(code: "outcome_unknown", jobId: jobId)
        }
        return LanPublishOutcome(jobId: finishedJobId, reusedKnown: reusedKnown, retriedOnce: retriedOnce)
      case "failed":
        let code = step["code"] as? String ?? "outcome_unknown"
        let failedJobId = step["job_id"] as? String
        throw IosSyncEngineFailure(code: code, jobId: failedJobId)
      case "command":
        guard let commandId = uint64(step["command_id"]),
          let cmd = step["command"] as? [String: Any]
        else {
          throw IosSyncEngineFailure(code: "outcome_unknown", jobId: jobId)
        }
        let outcome = dispatchLanCommand(cmd, errorCode: errorCode, handlers: handlers)
        try session.reportOutcome(commandId: commandId, outcome: outcome)
      default:
        throw IosSyncEngineFailure(code: "outcome_unknown", jobId: jobId)
      }
    }
  }

  private static func dispatchLanCommand(
    _ cmd: [String: Any],
    errorCode: (Error) -> String,
    handlers: LanPublishHandlers
  ) -> [String: Any] {
    do {
      guard let type = cmd["type"] as? String else {
        return ["type": "failed", "code": "invalid_request"]
      }
      switch type {
      case "check_context":
        try handlers.checkContext()
        return ["type": "ok"]
      case "check_lan_prior_state":
        let state: [String: Any]
        switch try handlers.checkPrior() {
        case .none:
          state = ["kind": "none"]
        case .knownCompleted(let id):
          state = ["kind": "known_completed", "job_id": id]
        case .unresolved(let id):
          state = ["kind": "unresolved", "job_id": id]
        }
        return ["type": "lan_prior", "state": state]
      case "verify_remote_completed":
        guard let priorId = cmd["job_id"] as? String else {
          return ["type": "failed", "code": "invalid_request"]
        }
        let verified = try handlers.verifyRemoteCompleted(priorId)
        return ["type": "remote_verified", "status": verified ? "verified" : "hash_mismatch"]
      case "validate_source":
        try handlers.validateSource(cmd["job_id"] as? String)
        return ["type": "ok"]
      case "record_lan_verification":
        guard let priorId = cmd["job_id"] as? String,
          let mismatch = cmd["mismatch"] as? Bool
        else {
          return ["type": "failed", "code": "invalid_request"]
        }
        try handlers.recordVerification(priorId, mismatch)
        return ["type": "ok"]
      case "insert_lan_job":
        try handlers.insertJob()
        return ["type": "ok"]
      case "open_lan_session":
        try handlers.openSession()
        return ["type": "ok"]
      case "close_lan_session":
        try handlers.closeSession()
        return ["type": "ok"]
      case "execute_lan_transfer":
        switch try handlers.executeTransfer() {
        case .transferred:
          return ["type": "lan_transferred"]
        case .nativeFailed(let nativeCode, let hadWireAck):
          return [
            "type": "lan_transfer_failed",
            "native_code": Int(nativeCode),
            "had_wire_ack": hadWireAck,
          ]
        }
      case "complete_lan_job":
        try handlers.completeJob()
        return ["type": "ok"]
      case "mark_lan_issue":
        guard let nativeCode = intValue(cmd["native_code"]) else {
          return ["type": "failed", "code": "invalid_request"]
        }
        try handlers.markIssue(Int32(nativeCode))
        return ["type": "ok"]
      default:
        return ["type": "failed", "code": "invalid_request"]
      }
    } catch {
      return ["type": "failed", "code": errorCode(error)]
    }
  }

  static func engineRunToJson(_ run: EngineRun) -> [String: Any] {
    [
      "id": run.id,
      "family": run.family,
      "target": run.target,
      "binding": run.binding,
      "automatic": run.automatic,
      "occurrence_ms": run.occurrence,
      "phase": run.phase,
      "attempts": run.attempts,
      "os_attempts": run.osAttempts,
      "error": run.error as Any? ?? NSNull(),
      "retry_at_ms": run.retryAt as Any? ?? NSNull(),
      "retry_uptime_ms": run.retryUptime as Any? ?? NSNull(),
      "boot_id": run.boot as Any? ?? NSNull(),
    ]
  }

  static func engineRunFromJson(_ obj: [String: Any]) throws -> EngineRun {
    guard let id = obj["id"] as? String,
      let family = obj["family"] as? String,
      let target = obj["target"] as? String,
      let binding = obj["binding"] as? String,
      let automatic = obj["automatic"] as? Bool,
      let occurrence = int64(obj["occurrence_ms"]),
      let phase = obj["phase"] as? String,
      let attempts = intValue(obj["attempts"]),
      let osAttempts = intValue(obj["os_attempts"])
    else {
      throw syncEngineError("outcome_unknown")
    }
    return EngineRun(
      id: id,
      family: family,
      target: target,
      binding: binding,
      automatic: automatic,
      occurrence: occurrence,
      phase: phase,
      attempts: attempts,
      osAttempts: osAttempts,
      error: obj["error"] as? String,
      retryAt: int64(obj["retry_at_ms"]),
      retryUptime: int64(obj["retry_uptime_ms"]),
      boot: obj["boot_id"] as? String
    )
  }

  static func enginePlanToJson(_ plan: EnginePlan) -> [String: Any] {
    [
      "target": plan.target,
      "binding": plan.binding,
      "occurrence_ms": plan.occurrence,
      "due_ms": plan.due,
      "run_id": plan.run as Any? ?? NSNull(),
    ]
  }

  static func enginePlanFromJson(_ obj: [String: Any]) -> EnginePlan {
    EnginePlan(
      target: obj["target"] as? String ?? "",
      binding: obj["binding"] as? String ?? "",
      occurrence: int64(obj["occurrence_ms"]) ?? 0,
      due: int64(obj["due_ms"]) ?? 0,
      run: obj["run_id"] as? String
    )
  }

  static func clockToJson(_ clock: (now: Int64, uptime: Int64, boot: String?)) -> [String: Any] {
    [
      "now_ms": clock.now,
      "uptime_ms": clock.uptime,
      "boot_id": clock.boot as Any? ?? NSNull(),
    ]
  }

  static func uint64(_ value: Any?) -> UInt64? {
    if let n = value as? NSNumber { return n.uint64Value }
    return value as? UInt64
  }

  static func int64(_ value: Any?) -> Int64? {
    if value is NSNull || value == nil { return nil }
    if let n = value as? NSNumber { return n.int64Value }
    return value as? Int64
  }

  static func intValue(_ value: Any?) -> Int? {
    if let n = value as? NSNumber { return n.intValue }
    return value as? Int
  }

  static func utcTimestampNow() -> String {
    let clock = DateFormatter()
    clock.locale = Locale(identifier: "en_US_POSIX")
    clock.calendar = Calendar(identifier: .gregorian)
    clock.timeZone = TimeZone(secondsFromGMT: 0)
    clock.dateFormat = "yyyyMMdd-HHmmss"
    return clock.string(from: Date())
  }

  static func extractErrorCode(_ error: Error) -> String? {
    if let err = error as? IosSyncEngineFailure { return err.code }
    #if !KLODA_SYNC_ENGINE_CORE_ONLY
    if case IosWebDavFailure.code(let code) = error { return code }
    #endif
    return nil
  }

  static func nonce8() -> String {
    String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(8))
  }

  #if !KLODA_SYNC_ENGINE_CORE_ONLY
  struct PlanInput {
    let family: String
    let target: String
    let binding: String
    let existingPlan: IosWebDavPlan?
    let existingRun: IosWebDavRun?
    let isActiveLease: Bool
    let schedule: ScheduleSpec

    init(
      family: String = IosSyncEngineClient.familyCloudDav,
      target: String,
      binding: String,
      existingPlan: IosWebDavPlan?,
      existingRun: IosWebDavRun?,
      isActiveLease: Bool,
      schedule: ScheduleSpec
    ) {
      self.family = family
      self.target = target
      self.binding = binding
      self.existingPlan = existingPlan
      self.existingRun = existingRun
      self.isActiveLease = isActiveLease
      self.schedule = schedule
    }
  }

  struct SettledDestination {
    let target: String
    let planToSave: IosWebDavPlan?
    let expectedPlan: IosWebDavPlan?
    let runToSave: IosWebDavRun?
    let effectivePlan: IosWebDavPlan?
  }

  struct SettledPlans {
    let destinations: [SettledDestination]
    let selectedTarget: String?
    let selectedPlan: IosWebDavPlan?
  }

  static func runFail(
    _ run: IosWebDavRun,
    code: String,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> IosWebDavRun {
    fromEngineRun(try evalRunFail(toEngineRun(run), code: code, clock: clock))
  }

  static func runEvaluateRetry(
    _ run: IosWebDavRun,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> IosWebDavRun? {
    try evalRunEvaluateRetry(toEngineRun(run), clock: clock).map(fromEngineRun)
  }

  static func runFinish(
    _ run: IosWebDavRun,
    countsMatch: Bool,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> IosWebDavRun {
    fromEngineRun(try evalRunFinish(toEngineRun(run), countsMatch: countsMatch, clock: clock))
  }

  static func runResumeUserPause(_ run: IosWebDavRun) throws -> IosWebDavRun {
    fromEngineRun(try evalRunResumeUserPause(toEngineRun(run)))
  }

  static func settlePlans(
    inputs: [PlanInput],
    clock: (now: Int64, uptime: Int64, boot: String?),
    clockChanged: Bool
  ) throws -> SettledPlans {
    let settled = try evalSettlePlans(
      inputs: inputs.map { input in
        EnginePlanInput(
          family: input.family,
          target: input.target,
          binding: input.binding,
          existingPlan: input.existingPlan.map(toEnginePlan),
          existingRun: input.existingRun.map { toEngineRun($0, family: input.family) },
          isActiveLease: input.isActiveLease,
          schedule: input.schedule
        )
      },
      clock: clock,
      clockChanged: clockChanged
    )
    return SettledPlans(
      destinations: settled.destinations.map {
        SettledDestination(
          target: $0.target,
          planToSave: $0.planToSave.map(fromEnginePlan),
          expectedPlan: $0.expectedPlan.map(fromEnginePlan),
          runToSave: $0.runToSave.map(fromEngineRun),
          effectivePlan: $0.effectivePlan.map(fromEnginePlan)
        )
      },
      selectedTarget: settled.selectedTarget,
      selectedPlan: settled.selectedPlan.map(fromEnginePlan)
    )
  }

  static func finishPlan(
    _ plan: IosWebDavPlan,
    result: IosWebDavRun,
    clock: (now: Int64, uptime: Int64, boot: String?),
    schedule: ScheduleSpec
  ) throws -> IosWebDavPlan {
    fromEnginePlan(try evalFinishPlan(toEnginePlan(plan), result: toEngineRun(result), clock: clock, schedule: schedule))
  }

  static func deferPlan(_ plan: IosWebDavPlan, nowMs: Int64, deferMs: Int64) throws -> IosWebDavPlan {
    fromEnginePlan(try evalDeferPlan(toEnginePlan(plan), nowMs: nowMs, deferMs: deferMs))
  }

  private static func toEngineRun(_ run: IosWebDavRun, family: String = familyCloudDav) -> EngineRun {
    EngineRun(
      id: run.id, family: family, target: run.target, binding: run.binding,
      automatic: run.automatic, occurrence: run.occurrence, phase: run.phase,
      attempts: run.attempts, osAttempts: run.osAttempts, error: run.error,
      retryAt: run.retryAt, retryUptime: run.retryUptime, boot: run.boot
    )
  }

  private static func fromEngineRun(_ run: EngineRun) -> IosWebDavRun {
    IosWebDavRun(
      id: run.id, target: run.target, binding: run.binding, automatic: run.automatic,
      occurrence: run.occurrence, phase: run.phase, attempts: run.attempts,
      osAttempts: run.osAttempts, error: run.error, retryAt: run.retryAt,
      retryUptime: run.retryUptime, boot: run.boot
    )
  }

  private static func toEnginePlan(_ plan: IosWebDavPlan) -> EnginePlan {
    EnginePlan(target: plan.target, binding: plan.binding, occurrence: plan.occurrence, due: plan.due, run: plan.run)
  }

  private static func fromEnginePlan(_ plan: EnginePlan) -> IosWebDavPlan {
    IosWebDavPlan(target: plan.target, binding: plan.binding, occurrence: plan.occurrence, due: plan.due, run: plan.run)
  }

  static func uploadToJson(_ upload: IosWebDavUpload) -> [String: Any] {
    [
      "id": upload.id,
      "target": upload.target,
      "binding": upload.binding,
      "source": upload.source,
      "reference": upload.reference,
      "relative_path": upload.relativePath,
      "revision": upload.revision,
      "snapshot": upload.snapshot,
      "sha256": upload.sha256,
      "size": upload.size,
      "phase": upload.phase,
      "issue": upload.issue as Any? ?? NSNull(),
      "skipped": upload.skipped,
      "kind": upload.kind as Any? ?? NSNull(),
      "source_identity": upload.sourceIdentity as Any? ?? NSNull(),
    ]
  }

  static func uploadFromJson(_ obj: [String: Any]) throws -> IosWebDavUpload {
    guard let id = obj["id"] as? String,
      let target = obj["target"] as? String,
      let binding = obj["binding"] as? String,
      let source = obj["source"] as? String,
      let reference = obj["reference"] as? String,
      let relativePath = obj["relative_path"] as? String,
      let revision = obj["revision"] as? String,
      let snapshot = obj["snapshot"] as? String,
      let sha256 = obj["sha256"] as? String,
      let size = int64(obj["size"]),
      let phase = obj["phase"] as? String,
      let skipped = obj["skipped"] as? Bool
    else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return IosWebDavUpload(
      id: id,
      target: target,
      binding: binding,
      source: source,
      reference: reference,
      relativePath: relativePath,
      revision: revision,
      snapshot: snapshot,
      sha256: sha256,
      size: size,
      phase: phase,
      issue: obj["issue"] as? String,
      skipped: skipped,
      kind: obj["kind"] as? String,
      sourceIdentity: obj["source_identity"] as? String
    )
  }

  static func failureCode(_ error: Error) -> String {
    if case IosWebDavFailure.code(let code) = error { return code }
    if case IosPairingFailure.native(let code) = error { return code }
    let native = error as NSError
    if native.domain == "KlodaSyncJournal" {
      return native.localizedDescription == "outcome_unknown" ? "outcome_unknown" : "storage_failure"
    }
    return "outcome_unknown"
  }
  #endif
}
