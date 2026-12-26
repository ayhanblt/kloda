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
      throw IosWebDavFailure.code("invalid_request")
    }
    self.handle = outHandle
  }

  deinit {
    destroy()
  }

  func nextAction() throws -> [String: Any] {
    guard handle > 0 else { throw IosWebDavFailure.code("outcome_unknown") }
    let data = try IosSyncEngineClient.readTwoPass { ptr, cap, written in
      klodaSyncEngineNextAction(self.handle, ptr, cap, written)
    }
    guard let obj = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return obj
  }

  func reportOutcome(commandId: UInt64, outcome: [String: Any]) throws {
    guard handle > 0 else { throw IosWebDavFailure.code("outcome_unknown") }
    let envelope: [String: Any] = ["command_id": commandId, "outcome": outcome]
    let data = try JSONSerialization.data(withJSONObject: envelope)
    let code = data.withUnsafeBytes { buf -> Int32 in
      guard let base = buf.bindMemory(to: UInt8.self).baseAddress else { return 1 }
      return klodaSyncEngineReportOutcome(self.handle, base, buf.count)
    }
    guard code == 0 else {
      throw IosWebDavFailure.code("invalid_request")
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

  struct ErrorClass {
    let isAccessRetryable: Bool
    let isOsRetryable: Bool
    let isPause: Bool
    let isFatalInPool: Bool
    let recordsJobIssue: Bool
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

  fileprivate static func readTwoPass(
    _ call: (UnsafeMutablePointer<UInt8>?, Int, UnsafeMutablePointer<Int>) -> Int32
  ) throws -> Data {
    var buffer = [UInt8](repeating: 0, count: 4096)
    var written = 0
    var status = buffer.withUnsafeMutableBufferPointer { call($0.baseAddress, $0.count, &written) }
    if status == 2 {
      guard written > 0, written <= 4 * 1024 * 1024 else {
        throw IosWebDavFailure.code("outcome_unknown")
      }
      buffer = [UInt8](repeating: 0, count: written)
      status = buffer.withUnsafeMutableBufferPointer { call($0.baseAddress, $0.count, &written) }
    }
    guard status == 0 else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return Data(buffer.prefix(written))
  }

  static func evalRaw(_ request: [String: Any]) throws -> [String: Any] {
    let input = try JSONSerialization.data(withJSONObject: request)
    let output = try input.withUnsafeBytes { buf -> Data in
      guard let base = buf.bindMemory(to: UInt8.self).baseAddress else {
        throw IosWebDavFailure.code("invalid_request")
      }
      return try readTwoPass { outPtr, outCap, written in
        klodaSyncEngineEval(base, buf.count, outPtr, outCap, written)
      }
    }
    guard let response = try JSONSerialization.jsonObject(with: output) as? [String: Any] else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    if response["ok"] as? Bool != true {
      let code = (response["error"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "outcome_unknown"
      throw IosWebDavFailure.code(code)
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
      throw IosWebDavFailure.code("outcome_unknown")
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
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return ErrorClass(
      isAccessRetryable: obj["is_access_retryable"] as? Bool ?? false,
      isOsRetryable: obj["is_os_retryable"] as? Bool ?? false,
      isPause: obj["is_pause"] as? Bool ?? false,
      isFatalInPool: obj["is_fatal_in_pool"] as? Bool ?? true,
      recordsJobIssue: obj["records_job_issue"] as? Bool ?? true
    )
  }

  static func runFail(
    _ run: IosWebDavRun,
    code: String,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> IosWebDavRun {
    let resp = try evalRaw([
      "op": "run_fail",
      "run": runToJson(run),
      "code": code,
      "clock": clockToJson(clock),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return try runFromJson(obj)
  }

  static func runEvaluateRetry(
    _ run: IosWebDavRun,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> IosWebDavRun? {
    let resp = try evalRaw([
      "op": "run_evaluate_retry",
      "run": runToJson(run),
      "clock": clockToJson(clock),
    ])
    guard let obj = resp["value"] as? [String: Any], let status = obj["status"] as? String else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    switch status {
    case "not_waiting", "not_due":
      return nil
    case "rearmed", "ready":
      guard let next = obj["run"] as? [String: Any] else {
        throw IosWebDavFailure.code("outcome_unknown")
      }
      return try runFromJson(next)
    default:
      throw IosWebDavFailure.code("outcome_unknown")
    }
  }

  static func runFinish(
    _ run: IosWebDavRun,
    countsMatch: Bool,
    clock: (now: Int64, uptime: Int64, boot: String?)
  ) throws -> IosWebDavRun {
    let resp = try evalRaw([
      "op": "run_finish",
      "run": runToJson(run),
      "counts_match": countsMatch,
      "clock": clockToJson(clock),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return try runFromJson(obj)
  }

  static func runResumeUserPause(_ run: IosWebDavRun) throws -> IosWebDavRun {
    let resp = try evalRaw([
      "op": "run_resume_user_pause",
      "run": runToJson(run),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return try runFromJson(obj)
  }

  static func settlePlans(
    inputs: [PlanInput],
    clock: (now: Int64, uptime: Int64, boot: String?),
    clockChanged: Bool
  ) throws -> SettledPlans {
    let encoded: [[String: Any]] = inputs.map { input in
      [
        "family": input.family,
        "target": input.target,
        "binding": input.binding,
        "existing_plan": input.existingPlan.map(planToJson) ?? NSNull(),
        "existing_run": input.existingRun.map { runToJson($0, family: input.family) } ?? NSNull(),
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
      throw IosWebDavFailure.code("outcome_unknown")
    }
    let dests = try rawDests.map { item -> SettledDestination in
      guard let target = item["target"] as? String else {
        throw IosWebDavFailure.code("outcome_unknown")
      }
      return SettledDestination(
        target: target,
        planToSave: (item["plan_to_save"] as? [String: Any]).map(planFromJson),
        expectedPlan: (item["expected_plan"] as? [String: Any]).map(planFromJson),
        runToSave: try (item["run_to_save"] as? [String: Any]).map(runFromJson),
        effectivePlan: (item["effective_plan"] as? [String: Any]).map(planFromJson)
      )
    }
    return SettledPlans(
      destinations: dests,
      selectedTarget: obj["selected_target"] as? String,
      selectedPlan: (obj["selected_plan"] as? [String: Any]).map(planFromJson)
    )
  }

  static func finishPlan(
    _ plan: IosWebDavPlan,
    result: IosWebDavRun,
    clock: (now: Int64, uptime: Int64, boot: String?),
    schedule: ScheduleSpec
  ) throws -> IosWebDavPlan {
    let resp = try evalRaw([
      "op": "finish_plan",
      "plan": planToJson(plan),
      "result_run": runToJson(result),
      "clock": clockToJson(clock),
      "schedule": schedule.json(),
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return planFromJson(obj)
  }

  static func deferPlan(_ plan: IosWebDavPlan, nowMs: Int64, deferMs: Int64) throws -> IosWebDavPlan {
    let resp = try evalRaw([
      "op": "defer_plan",
      "plan": planToJson(plan),
      "now_ms": nowMs,
      "defer_ms": deferMs,
    ])
    guard let obj = resp["value"] as? [String: Any] else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return planFromJson(obj)
  }

  static func shouldWriteRecoveryCatalog(outcomeError: String?, hasCatalogKeys: Bool) throws -> Bool {
    let resp = try evalRaw([
      "op": "should_write_recovery_catalog",
      "outcome_error": outcomeError as Any? ?? NSNull(),
      "has_catalog_keys": hasCatalogKeys,
    ])
    guard let value = resp["value"] as? Bool else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return value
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

  static func runToJson(_ run: IosWebDavRun, family: String = familyCloudDav) -> [String: Any] {
    [
      "id": run.id,
      "family": family,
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

  static func runFromJson(_ obj: [String: Any]) throws -> IosWebDavRun {
    guard let id = obj["id"] as? String,
      let target = obj["target"] as? String,
      let binding = obj["binding"] as? String,
      let automatic = obj["automatic"] as? Bool,
      let occurrence = int64(obj["occurrence_ms"]),
      let phase = obj["phase"] as? String,
      let attempts = intValue(obj["attempts"]),
      let osAttempts = intValue(obj["os_attempts"])
    else {
      throw IosWebDavFailure.code("outcome_unknown")
    }
    return IosWebDavRun(
      id: id,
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

  static func planToJson(_ plan: IosWebDavPlan) -> [String: Any] {
    [
      "target": plan.target,
      "binding": plan.binding,
      "occurrence_ms": plan.occurrence,
      "due_ms": plan.due,
      "run_id": plan.run as Any? ?? NSNull(),
    ]
  }

  static func planFromJson(_ obj: [String: Any]) -> IosWebDavPlan {
    IosWebDavPlan(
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

  static func failureCode(_ error: Error) -> String {
    if case IosWebDavFailure.code(let code) = error { return code }
    if case IosPairingFailure.native(let code) = error { return code }
    let native = error as NSError
    if native.domain == "KlodaSyncJournal" {
      return native.localizedDescription == "outcome_unknown" ? "outcome_unknown" : "storage_failure"
    }
    return "outcome_unknown"
  }

  static func utcTimestampNow() -> String {
    let clock = DateFormatter()
    clock.locale = Locale(identifier: "en_US_POSIX")
    clock.calendar = Calendar(identifier: .gregorian)
    clock.timeZone = TimeZone(secondsFromGMT: 0)
    clock.dateFormat = "yyyyMMdd-HHmmss"
    return clock.string(from: Date())
  }

  static func nonce8() -> String {
    String(UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased().prefix(8))
  }
}
