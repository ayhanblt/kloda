#!/usr/bin/env python3
"""Host Swift checks for IosAutomaticPolicy, IosAutomaticPlan, IosAutomaticJournal, and PcDesktop sync-engine eval contracts."""
from pathlib import Path
import subprocess
import tempfile

repo = Path(__file__).resolve().parent.parent
native = repo / "apps/mobile/modules/native/ios"
sync_engine_lib = repo / "target/debug/libkloda_sync_engine.a"

subprocess.run(
    [
        "rustup", "run", "1.99.0", "cargo", "rustc", "--locked",
        "--manifest-path", str(repo / "Cargo.toml"),
        "-p", "kloda_sync_engine", "--lib", "--crate-type", "staticlib",
    ],
    check=True,
    cwd=repo,
)

with tempfile.TemporaryDirectory(prefix="kloda-sync-engine-pc-desktop-") as scratch:
    root = Path(scratch)
    stub = root / "Stubs.swift"
    stub.write_text(
        "import Foundation\n"
        "enum IosPairingFailure: Error { case native(String) }\n"
        "enum IosFilesTransfer {\n"
        "  static func encode(_ data: Data) -> String {\n"
        "    data.base64EncodedString()\n"
        "      .replacingOccurrences(of: \"+\", with: \"-\")\n"
        "      .replacingOccurrences(of: \"/\", with: \"_\")\n"
        "      .replacingOccurrences(of: \"=\", with: \"\")\n"
        "  }\n"
        "}\n"
        "extension IosSyncJournal {\n"
        + "\n".join(
            f"  func {name}() throws {{}}"
            for name in [
                "createFilesJobs", "createCompletedRevisionCache", "createRestoreIntents",
                "createFilesRuns", "createPhotos",
            ]
        )
        + "\n}\n"
    )
    checks = root / "Checks.swift"
    checks.write_text(
        """
import Foundation

@main struct SyncEnginePcDesktopChecks {
  static func main() throws {
    let recordId = "cccccccccccccccccccccA"
    let binding = "bind-ios-pc-1"

    // 1. retryDelay uses common engine PcDesktop classification
    precondition(IosAutomaticPolicy.retryDelay("connection_closed") == 60_000)
    precondition(IosAutomaticPolicy.retryDelay("lan_unavailable") == 60_000)
    precondition(IosAutomaticPolicy.retryDelay("remote_unavailable") == 60_000)
    precondition(IosAutomaticPolicy.retryDelay("os_interrupted") == 300_000)
    precondition(IosAutomaticPolicy.retryDelay("credential_locked") == nil)
    precondition(IosAutomaticPolicy.retryDelay("denied") == nil)

    // 2. Start, accessStarted, accessFailed, stoppedBeforeAdmission, osStopped, resumed, completed, settingsChanged
    let initial = try IosAutomaticPolicy.start(
      prior: nil, binding: binding, recordId: recordId, occurrence: 10_000,
      now: 10_000, uptime: 10_000, boot: "boot-1"
    )!
    precondition(initial.phase == "running" && initial.osAttempts == 1 && initial.accessAttempts == 0)

    let early = try IosAutomaticPolicy.start(
      prior: nil, binding: binding, recordId: recordId, occurrence: 20_000,
      now: 10_000, uptime: 10_000, boot: "boot-1"
    )
    precondition(early == nil)

    let admitted = try IosAutomaticPolicy.accessStarted(initial)
    precondition(admitted.accessAttempts == 1)

    let accessWait = try IosAutomaticPolicy.accessFailed(
      admitted, code: "lan_unavailable", now: 10_000, uptime: 10_000, boot: "boot-1"
    )
    precondition(accessWait.phase == "waiting" && accessWait.retryAt == 70_000 && accessWait.retryUptime == 70_000)
    let notDue = try IosAutomaticPolicy.start(
      prior: accessWait, binding: binding, recordId: recordId, occurrence: 10_000,
      now: 69_999, uptime: 69_999, boot: "boot-1"
    )
    precondition(notDue == nil)
    let accessRetry = try IosAutomaticPolicy.start(
      prior: accessWait, binding: binding, recordId: recordId, occurrence: 10_000,
      now: 70_000, uptime: 70_000, boot: "boot-1"
    )!
    precondition(accessRetry.phase == "running" && accessRetry.accessAttempts == 2 && accessRetry.osAttempts == 1)

    // Reboot rearms without incrementing attempts
    let rearmed = try IosAutomaticPolicy.start(
      prior: accessWait, binding: binding, recordId: recordId, occurrence: 10_000,
      now: 100_000, uptime: 1_000, boot: "boot-2"
    )!
    precondition(rearmed.phase == "waiting" && rearmed.accessAttempts == 1 && rearmed.retryBoot == "boot-2")

    // Missing boot exhausts with retry_clock_unavailable
    let missingBoot = try IosAutomaticPolicy.start(
      prior: accessWait, binding: binding, recordId: recordId, occurrence: 10_000,
      now: 100_000, uptime: 100_000, boot: nil
    )!
    precondition(missingBoot.phase == "exhausted" && missingBoot.errorCode == "retry_clock_unavailable")

    // stoppedBeforeAdmission restores priorAccess then applies osStopped
    let stoppedPre = try IosAutomaticPolicy.stoppedBeforeAdmission(
      admitted, priorAccess: 0, now: 10_000, uptime: 10_000, boot: "boot-1"
    )
    precondition(stoppedPre.phase == "waiting" && stoppedPre.accessAttempts == 0 && stoppedPre.errorCode == "os_interrupted" && stoppedPre.retryAt == 310_000)

    // User pause & resume; settingsChanged locks permanently
    let userPaused = try IosAutomaticPolicy.osStopped(admitted, now: 10_000, uptime: 10_000, boot: "boot-1", userPause: true)
    precondition(userPaused.phase == "paused" && userPaused.errorCode == "paused")
    let resumed = try IosAutomaticPolicy.resumed(userPaused, now: 11_000, uptime: 11_000, boot: "boot-1")
    precondition(resumed.phase == "running" && resumed.errorCode == nil)

    let settings = IosAutomaticPolicy.settingsChanged(userPaused)
    precondition(settings.phase == "paused" && settings.errorCode == "settings_changed")
    do {
      _ = try IosAutomaticPolicy.resumed(settings, now: 12_000, uptime: 12_000, boot: "boot-1")
      fatalError("expected paused error")
    } catch let err as NSError {
      precondition(err.domain == "KlodaSyncJournal" && err.localizedDescription == "paused")
    }

    // Completed with nil vs errorCode
    let ok = try IosAutomaticPolicy.completed(admitted)
    precondition(ok.phase == "finished" && ok.updated && ok.errorCode == nil)
    let failed = try IosAutomaticPolicy.completed(admitted, errorCode: "denied")
    precondition(failed.phase == "exhausted" && !failed.updated && failed.errorCode == "denied")

    // Waiting at cap (accessAttempts == 5) exhausts via engine instead of throwing
    let waitCap = IosAutomaticRun(
      id: UUID().uuidString, binding: binding, recordId: recordId, occurrence: 10_000,
      phase: "waiting", osAttempts: 1, accessAttempts: 5, updated: false,
      retryAt: 70_000, errorCode: "lan_unavailable", retryUptime: 70_000, retryBoot: "boot-1"
    )
    let capRes = try IosAutomaticPolicy.start(
      prior: waitCap, binding: binding, recordId: recordId, occurrence: 10_000,
      now: 70_000, uptime: 70_000, boot: "boot-1"
    )!
    precondition(capRes.phase == "exhausted" && capRes.retryAt == nil)

    // 2b. accessFailed edge cases
    do {
      _ = try IosAutomaticPolicy.accessFailed(initial, code: "lan_unavailable", now: 10_000, uptime: 10_000, boot: "boot-1")
      fatalError("expected outcome_unknown for accessAttempts == 0")
    } catch let err as NSError {
      precondition(err.localizedDescription == "outcome_unknown")
    }
    do {
      _ = try IosAutomaticPolicy.accessFailed(admitted, code: "", now: 10_000, uptime: 10_000, boot: "boot-1")
      fatalError("expected outcome_unknown for empty error code")
    } catch let err as NSError {
      precondition(err.localizedDescription == "outcome_unknown")
    }
    let afSettings = try IosAutomaticPolicy.accessFailed(admitted, code: "settings_changed", now: 10_000, uptime: 10_000, boot: "boot-1")
    precondition(afSettings.phase == "paused" && afSettings.errorCode == "settings_changed")
    for unexpected in ["os_interrupted", "paused"] {
      let ex = try IosAutomaticPolicy.accessFailed(admitted, code: unexpected, now: 10_000, uptime: 10_000, boot: "boot-1")
      precondition(ex.phase == "exhausted" && ex.errorCode == unexpected)
    }
    var accessAt5 = admitted; accessAt5.accessAttempts = 5
    let afCap = try IosAutomaticPolicy.accessFailed(accessAt5, code: "lan_unavailable", now: 10_000, uptime: 10_000, boot: "boot-1")
    precondition(afCap.phase == "exhausted" && afCap.errorCode == "lan_unavailable")
    let afNoBoot = try IosAutomaticPolicy.accessFailed(admitted, code: "lan_unavailable", now: 10_000, uptime: 10_000, boot: nil)
    precondition(afNoBoot.phase == "exhausted" && afNoBoot.errorCode == "retry_clock_unavailable")

    // 2c. classifyError matrix for PcDesktop + non-PC isolation
    let blockedCodes = [
      "source_changed", "source_permission_lost", "snapshot_unavailable", "denied", "revoked",
      "hash_mismatch", "backup_scope_changed", "backup_path_rejected", "invalid_request", "conflict", "not_found"
    ]
    for c in blockedCodes {
      let cls = try IosSyncEngineClient.classifyError(c, family: IosSyncEngineClient.familyPcDesktop)
      precondition(cls.recordsJobIssue)
    }
    let nonBlockedCodes = [
      "connection_closed", "lan_unavailable", "remote_unavailable", "os_interrupted",
      "paused", "cancelled", "settings_changed", "storage_failure", "local_storage_full", "queue_unavailable", "outcome_unknown"
    ]
    for c in nonBlockedCodes {
      let cls = try IosSyncEngineClient.classifyError(c, family: IosSyncEngineClient.familyPcDesktop)
      precondition(!cls.recordsJobIssue)
    }
    let pcPause = try IosSyncEngineClient.classifyError("paused", family: IosSyncEngineClient.familyPcDesktop)
    precondition(pcPause.isPause)
    let cloudPause = try IosSyncEngineClient.classifyError("paused", family: IosSyncEngineClient.familyCloudDav)
    precondition(!cloudPause.isPause)

    // 3. Real SQLite automatic_run + automatic_plan triggers + IosSyncEngineClient.evalSettlePlans / evalFinishPlan
    let tmpDir = FileManager.default.temporaryDirectory.appendingPathComponent("kloda-pc-journal-\\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: tmpDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tmpDir) }
    let journal = try IosSyncJournal(databaseURL: tmpDir.appendingPathComponent("kloda-sync.sqlite"))
    try journal.saveAutomaticRun(initial)
    try journal.saveAutomaticRun(stoppedPre)
    let loadedStopped = try journal.automaticRun(id: stoppedPre.id)!
    precondition(loadedStopped.phase == "waiting" && loadedStopped.accessAttempts == 0 && loadedStopped.errorCode == "os_interrupted")
    try journal.saveAutomaticRun(ok)
    // Verify immutable_automatic_run trigger blocks mutating finished run
    var mutatedFinished = ok
    mutatedFinished.phase = "running"
    do {
      try journal.saveAutomaticRun(mutatedFinished)
      fatalError("expected immutable_automatic_run trigger to abort")
    } catch {
      // expected
    }
    let plan = IosAutomaticPlan(binding: binding, recordId: recordId, occurrence: 10_000, due: 10_000)
    try journal.saveAutomaticPlan(plan)

    let settledPaused = try IosSyncEngineClient.evalSettlePlans(
      inputs: [
        IosSyncEngineClient.EnginePlanInput(
          family: IosSyncEngineClient.familyPcDesktop,
          target: recordId,
          binding: binding,
          existingPlan: IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 10_000, due: 10_000, run: userPaused.id),
          existingRun: userPaused.toEngineRun(),
          isActiveLease: false,
          schedule: .live(minPeriodMs: 1)
        )
      ],
      clock: (10_000, 10_000, "boot-1"),
      clockChanged: false
    )
    precondition(settledPaused.destinations.first?.planToSave == nil)

    let settledSettings = try IosSyncEngineClient.evalSettlePlans(
      inputs: [
        IosSyncEngineClient.EnginePlanInput(
          family: IosSyncEngineClient.familyPcDesktop,
          target: recordId,
          binding: binding,
          existingPlan: IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 10_000, due: 10_000, run: settings.id),
          existingRun: settings.toEngineRun(),
          isActiveLease: false,
          schedule: .live(minPeriodMs: 900_000)
        )
      ],
      clock: (10_000, 10_000, "boot-1"),
      clockChanged: false
    )
    precondition(settledSettings.destinations.first?.planToSave?.run == nil)
    precondition(settledSettings.destinations.first?.planToSave?.due == 910_000)

    let settledDangling = try IosSyncEngineClient.evalSettlePlans(
      inputs: [
        IosSyncEngineClient.EnginePlanInput(
          family: IosSyncEngineClient.familyPcDesktop,
          target: recordId,
          binding: binding,
          existingPlan: IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 10_000, due: 10_000, run: initial.id),
          existingRun: initial.toEngineRun(),
          isActiveLease: false,
          schedule: .live(minPeriodMs: 900_000)
        )
      ],
      clock: (10_000, 10_000, "boot-1"),
      clockChanged: false
    )
    precondition(settledDangling.destinations.first?.runToSave?.phase == "waiting")
    precondition(settledDangling.destinations.first?.planToSave?.due == 310_000)

    let settledDue = try IosSyncEngineClient.evalSettlePlans(
      inputs: [
        IosSyncEngineClient.EnginePlanInput(
          family: IosSyncEngineClient.familyPcDesktop,
          target: recordId,
          binding: binding,
          existingPlan: IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 10_000, due: 10_000, run: stoppedPre.id),
          existingRun: stoppedPre.toEngineRun(),
          isActiveLease: false,
          schedule: .live(minPeriodMs: 900_000)
        )
      ],
      clock: (400_000, 400_000, "boot-1"),
      clockChanged: false
    )
    precondition(settledDue.destinations.first?.runToSave == nil)
    precondition(settledDue.destinations.first?.planToSave?.due == 400_000)

    let settledReboot = try IosSyncEngineClient.evalSettlePlans(
      inputs: [
        IosSyncEngineClient.EnginePlanInput(
          family: IosSyncEngineClient.familyPcDesktop,
          target: recordId,
          binding: binding,
          existingPlan: IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 10_000, due: 10_000, run: stoppedPre.id),
          existingRun: stoppedPre.toEngineRun(),
          isActiveLease: false,
          schedule: .live(minPeriodMs: 900_000)
        )
      ],
      clock: (400_000, 1_000, "boot-2"),
      clockChanged: false
    )
    precondition(settledReboot.destinations.first?.runToSave?.boot == "boot-2")
    precondition(settledReboot.destinations.first?.planToSave?.due == 700_000)

    let settledNoBoot = try IosSyncEngineClient.evalSettlePlans(
      inputs: [
        IosSyncEngineClient.EnginePlanInput(
          family: IosSyncEngineClient.familyPcDesktop,
          target: recordId,
          binding: binding,
          existingPlan: IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 10_000, due: 10_000, run: stoppedPre.id),
          existingRun: stoppedPre.toEngineRun(),
          isActiveLease: false,
          schedule: .live(minPeriodMs: 900_000)
        )
      ],
      clock: (400_000, 400_000, nil),
      clockChanged: false
    )
    precondition(settledNoBoot.destinations.first?.runToSave?.phase == "exhausted")
    precondition(settledNoBoot.destinations.first?.planToSave?.run == nil)

    let settledClock = try IosSyncEngineClient.evalSettlePlans(
      inputs: [
        IosSyncEngineClient.EnginePlanInput(
          family: IosSyncEngineClient.familyPcDesktop,
          target: recordId,
          binding: binding,
          existingPlan: IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 500_000, due: 500_000, run: nil),
          existingRun: nil,
          isActiveLease: false,
          schedule: .scheduled(nextFromNowMs: 120_000, nextAfterOccurrenceMs: nil)
        )
      ],
      clock: (10_000, 10_000, "boot-1"),
      clockChanged: true
    )
    precondition(settledClock.selectedPlan?.due == 120_000)

    // evalFinishPlan across all 4 phases: waiting, paused, finished, exhausted
    let ep = IosSyncEngineClient.EnginePlan(target: recordId, binding: binding, occurrence: 10_000, due: 10_000, run: ok.id)
    let fpWait = try IosSyncEngineClient.evalFinishPlan(ep, result: accessWait.toEngineRun(), clock: (10_000, 10_000, "boot-1"), schedule: .live(minPeriodMs: 1))
    precondition(fpWait.run == ok.id && fpWait.due == 70_000)
    let fpPause = try IosSyncEngineClient.evalFinishPlan(ep, result: userPaused.toEngineRun(), clock: (10_000, 10_000, "boot-1"), schedule: .live(minPeriodMs: 1))
    precondition(fpPause == ep)
    let fpDone = try IosSyncEngineClient.evalFinishPlan(ep, result: ok.toEngineRun(), clock: (10_000, 10_000, "boot-1"), schedule: .live(minPeriodMs: 1))
    precondition(fpDone.run == nil && fpDone.due == 10_001)
    let fpEx = try IosSyncEngineClient.evalFinishPlan(ep, result: failed.toEngineRun(), clock: (10_000, 10_000, "boot-1"), schedule: .live(minPeriodMs: 1))
    precondition(fpEx.run == nil && fpEx.due == 10_001)

    // 4. IosAutomaticPause barrier preserved
    IosAutomaticPause.requested = false
    let pauseErr = NSError(domain: "test", code: 1)
    do {
      try IosAutomaticPause.stop([
        { throw pauseErr },
      ])
      fatalError("expected pauseErr")
    } catch {
      precondition(IosAutomaticPause.requested)
    }
    IosAutomaticPause.requested = false

    print("PASS IosSyncEngineClient PC Desktop policy & journal contracts")
  }
}
"""
    )
    sources = [
        native / name for name in [
            "IosSyncJournal.swift",
            "IosSyncEngineClient.swift",
            "IosAutomaticPolicy.swift",
            "IosAutomaticPlan.swift",
            "IosAutomaticJournal.swift",
        ]
    ]
    binary = root / "ios-sync-engine-pc-desktop-checks"
    subprocess.run(
        [
            "xcrun", "swiftc", "-swift-version", "5",
            "-D", "KLODA_SYNC_ENGINE_CORE_ONLY",
            *map(str, sources), str(stub), str(checks),
            str(sync_engine_lib), "-o", str(binary),
        ],
        check=True,
        cwd=repo,
    )
    subprocess.run([str(binary)], check=True, cwd=repo, timeout=30)
