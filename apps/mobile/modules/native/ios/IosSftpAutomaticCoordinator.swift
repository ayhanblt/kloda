#if KLODA_SFTP_NATIVE
import Foundation
import UIKit
import BackgroundTasks

final class IosSftpAutomaticCoordinator {
  static let shared = IosSftpAutomaticCoordinator()
  static let identifier = "com.kloda.app.sftp.processing"
  private let worker = DispatchQueue(label: "com.kloda.sftp.automatic")
  private let errorLock = NSLock()
  private var lastError: String?
  private var foreground = false
  private var timer: DispatchSourceTimer?
  private var active: Execution?
  private struct Execution {
    let token: UUID
    let plan: IosSftpPlan
    let profile: IosSftpProfile
    let task: BGProcessingTask?
    let lease: IosBackgroundLease?
  }
  private init() {
    IosSftpQueue.shared.onIdle = { [weak self] in self?.reconcile(allowForeground: false) }
  }
  func error() -> String? { errorLock.lock(); defer { errorLock.unlock() }; return lastError }
  private func report(_ code: String?) { errorLock.lock(); lastError = code; errorLock.unlock() }
  func register() {
    if !BGTaskScheduler.shared.register(forTaskWithIdentifier: Self.identifier, using: .main, launchHandler: { task in
      guard let task = task as? BGProcessingTask else { task.setTaskCompleted(success: false); return }
      self.receive(task)
    }) { report("automatic_unavailable") }
    reconcile(allowForeground: false)
  }
  func uiActive() { worker.async { self.foreground = true; self.reconcileOnWorker(allowForeground: true) } }
  func uiInactive() { worker.async { self.foreground = false; self.timer?.cancel(); self.timer = nil } }
  func reconcile(allowForeground: Bool = true, clockChanged: Bool = false) {
    worker.async { self.reconcileOnWorker(allowForeground: allowForeground, clockChanged: clockChanged) }
  }
  private func live() -> Bool {
    let value = UserDefaults.standard
    return value.string(forKey: "kloda.sync.backupMode") == "live" ||
      (value.string(forKey: "kloda.sync.backupMode") == nil && value.object(forKey: "kloda.sync.intervalHours") == nil)
  }
  private func next(_ now: Int64, after occurrence: Int64? = nil) throws -> Int64 {
    if live() {
      guard let occurrence else { return now }
      let increment = occurrence.addingReportingOverflow(1)
      guard !increment.overflow else { throw IosSftpFailure(code: "retry_clock_unavailable") }
      return max(now, increment.partialValue)
    }
    return try IosAutomaticPlan.nextOccurrence(now: max(now, occurrence ?? now), intervalHours: UserDefaults.standard.object(forKey: "kloda.sync.intervalHours") as? Int ?? 12,
      localTime: UserDefaults.standard.string(forKey: "kloda.sync.localTime") ?? "12:00")
  }
  private func scheduleSpec(now: Int64, existingOccurrence: Int64?) throws -> IosSyncEngineClient.ScheduleSpec {
    if live() { return .live(minPeriodMs: 1) }
    return .scheduled(nextFromNowMs: try next(now), nextAfterOccurrenceMs: try existingOccurrence.map { try next(now, after: $0) })
  }
  private func toEnginePlan(_ plan: IosSftpPlan) -> IosSyncEngineClient.EnginePlan {
    IosSyncEngineClient.EnginePlan(target: plan.target, binding: plan.binding, occurrence: plan.occurrence, due: plan.due, run: plan.run)
  }
  private func fromEnginePlan(_ plan: IosSyncEngineClient.EnginePlan) -> IosSftpPlan {
    IosSftpPlan(target: plan.target, binding: plan.binding, occurrence: plan.occurrence, due: plan.due, run: plan.run)
  }
  private func reconcileOnWorker(allowForeground: Bool, clockChanged: Bool = false) {
    guard active == nil else { return }
    timer?.cancel(); timer = nil
    do {
      guard !IosAutomaticPause.requested, let profile = try IosSftpVault.read() else { cancelRequest(); return }
      guard try !IosSyncJournal().automaticPaused() else { cancelRequest(); return }
      let journal = try IosSftpJournal.open(), target = try profile.targetId()
      guard try IosSftpQueue.shared.enabled(profile),
        try !IosFilesSelection.current().isEmpty || !IosPhotosSource.currentSelections().isEmpty else { cancelRequest(); return }
      let binding = try IosSftpContext.capture(profile, journal: journal), clock = try IosAutomaticClock.read()
      let existingPlan = try journal.plan().flatMap { $0.target == target && $0.binding == binding ? $0 : nil }
      let existingRun = try existingPlan?.run.flatMap { try journal.run(id: $0) }
      let settled = try IosSyncEngineClient.evalSettlePlans(
        inputs: [
          IosSyncEngineClient.EnginePlanInput(
            family: IosSyncEngineClient.familyLanSftp,
            target: target,
            binding: binding,
            existingPlan: existingPlan.map(toEnginePlan),
            existingRun: existingRun?.toEngineRun(),
            isActiveLease: false,
            schedule: try scheduleSpec(now: clock.now, existingOccurrence: existingPlan?.occurrence)
          )
        ],
        clock: clock,
        clockChanged: clockChanged
      )
      for dest in settled.destinations {
        if let runToSave = dest.runToSave { try journal.saveRun(IosSftpRun(engine: runToSave)) }
        if let planToSave = dest.planToSave { try journal.savePlan(fromEnginePlan(planToSave), expected: dest.expectedPlan.map(fromEnginePlan)) }
      }
      guard let plan = settled.selectedPlan.map(fromEnginePlan) else { cancelRequest(); return }
      do { try submit(plan); report(nil) } catch { report(IosSftpQueue.code(error)) }
      if allowForeground && foreground && plan.due <= clock.now { begin(plan, profile: profile, task: nil, lease: nil) }
      else if foreground && plan.due > clock.now && (!live() || plan.run != nil) { arm(plan) }
    } catch { cancelRequest(); report(IosSftpQueue.code(error)) }
  }
  private func cancelRequest() { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: Self.identifier) }
  private func submit(_ plan: IosSftpPlan) throws {
    let request = BGProcessingTaskRequest(identifier: Self.identifier)
    request.earliestBeginDate = Date(timeIntervalSince1970: Double(plan.due) / 1000)
    request.requiresNetworkConnectivity = false; request.requiresExternalPower = false
    do { try BGTaskScheduler.shared.submit(request) }
    catch { throw IosSftpFailure(code: "automatic_unavailable") }
  }
  private func arm(_ plan: IosSftpPlan) {
    let value = DispatchSource.makeTimerSource(queue: worker)
    value.schedule(wallDeadline: DispatchWallTime(timespec: timespec(tv_sec: Int(plan.due / 1000), tv_nsec: Int(plan.due % 1000) * 1_000_000)))
    value.setEventHandler { [weak self] in self?.reconcileOnWorker(allowForeground: true) }
    timer = value; value.resume()
  }
  private func receive(_ task: BGProcessingTask) {
    let lease = IosBackgroundLease(task: task)
    IosSftpQueue.shared.setProtected(UIApplication.shared.isProtectedDataAvailable)
    let token = UUID()
    task.expirationHandler = { [weak self, weak lease] in
      lease?.expire()
      self?.worker.async {
        guard let self, let execution = self.active, execution.token == token, let run = execution.plan.run else { return }
        try? IosSftpQueue.shared.pauseRun(run, code: "os_interrupted")
      }
    }
    worker.async {
      do {
        self.reconcileOnWorker(allowForeground: false)
        let journal = try IosSftpJournal.open()
        guard self.active == nil, let plan = try journal.plan(), let profile = try IosSftpVault.read() else {
          lease.cancel(); task.setTaskCompleted(success: false); return
        }
        self.begin(plan, profile: profile, task: task, lease: lease, token: token)
      } catch { lease.cancel(); task.setTaskCompleted(success: false); self.report(IosSftpQueue.code(error)) }
    }
  }
  private func begin(_ expected: IosSftpPlan, profile: IosSftpProfile, task: BGProcessingTask?, lease: IosBackgroundLease?, token: UUID = UUID()) {
    var execution: Execution?
    // Retain the manual-start fence from availability through journal setup and queue admission.
    do { try IosWebDavContext.synchronized {
      let journal = try IosSftpJournal.open(), clock = try IosAutomaticClock.read()
      guard active == nil, try !(IosAutomaticPause.requested || IosSyncJournal().automaticPaused()), try journal.plan() == expected,
        try IosSftpContext.capture(profile, journal: journal) == expected.binding, try profile.targetId() == expected.target,
        clock.now >= expected.due else { lease?.cancel(); task?.setTaskCompleted(success: false); return }
      try IosSftpContext.check(profile, binding: expected.binding, journal: journal)
      guard IosSftpQueue.shared.available(lease: lease) else {
        var later = expected; later.due = try future(clock.now, 300000)
        try journal.savePlan(later, expected: expected); try submit(later)
        lease?.cancel(); task?.setTaskCompleted(success: false); return
      }
      var run: IosSftpRun
      if let id = expected.run, let old = try journal.run(id: id) {
        guard old.target == expected.target, old.binding == expected.binding, old.automatic, old.occurrence == expected.occurrence else { throw IosSftpFailure(code: "outcome_unknown") }
        if old.phase == "waiting" {
          guard let ready = try old.retried(clock: clock), ready.phase == "running" else {
            lease?.cancel(); task?.setTaskCompleted(success: false); reconcile(allowForeground: false); return
          }
          run = ready
        } else if old.phase == "paused", old.error == "user_pause" { run = old; run.phase = "running"; run.error = nil }
        else { throw IosSftpFailure(code: "settings_changed") }
      } else { run = IosSftpRun(id: expected.run ?? UUID().uuidString.lowercased(), target: expected.target, binding: expected.binding, automatic: true, occurrence: expected.occurrence) }
      var plan = expected; plan.run = run.id; try journal.savePlan(plan, expected: expected)
      try journal.saveRun(run)
      let value = Execution(token: token, plan: plan, profile: profile, task: task, lease: lease)
      execution = value; active = value
      try IosSftpQueue.shared.start(automatic: true, lease: lease, prior: run) { result in self.worker.async { self.finish(value, result: result) } }
    } } catch {
      if let execution, let id = execution.plan.run {
        do {
          let journal = try IosSftpJournal.open()
          if let run = try journal.run(id: id) {
            let result = try run.failed(lease?.expired == true ? "os_interrupted" : IosSftpQueue.code(error), clock: IosAutomaticClock.read())
            try journal.saveRun(result); finish(execution, result: result); return
          }
        } catch { report("storage_failure") }
      }
      if active?.token == token { active = nil }
      lease?.cancel(); task?.setTaskCompleted(success: false); report(IosSftpQueue.code(error))
    }
  }
  private func future(_ now: Int64, _ delay: Int64) throws -> Int64 {
    let dummy = IosSyncEngineClient.EnginePlan(target: String(repeating: "A", count: 43), binding: "defer", occurrence: 0, due: now, run: nil)
    do { return try IosSyncEngineClient.evalDeferPlan(dummy, nowMs: now, deferMs: delay).due }
    catch {
      if let code = IosSyncEngineClient.extractErrorCode(error) { throw IosSftpFailure(code: code) }
      throw error
    }
  }
  private func finish(_ execution: Execution, result: IosSftpRun) {
    guard active?.token == execution.token else { return }
    active = nil; execution.lease?.cancel()
    var success = false
    do {
      let journal = try IosSftpJournal.open()
      guard try journal.run(id: result.id) == result else { throw IosSftpFailure(code: "storage_failure") }
      if try journal.plan() == execution.plan,
        try IosSftpContext.capture(execution.profile, journal: journal) == execution.plan.binding {
        try IosSftpContext.check(execution.profile, binding: execution.plan.binding, journal: journal)
        let clock = try IosAutomaticClock.read()
        let plan = fromEnginePlan(try IosSyncEngineClient.evalFinishPlan(
          toEnginePlan(execution.plan),
          result: result.toEngineRun(),
          clock: clock,
          schedule: try scheduleSpec(now: clock.now, existingOccurrence: execution.plan.occurrence)
        ))
        try journal.savePlan(plan, expected: execution.plan)
        success = result.phase == "finished" && execution.lease?.expired != true
      }
    } catch { report(IosSftpQueue.code(error)) }
    execution.task?.setTaskCompleted(success: success)
    reconcile(allowForeground: false)
  }
}
#endif
