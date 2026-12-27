#!/usr/bin/env python3
"""Host Swift checks for IosSyncEngineClient, IosWebDavParallelExecutor, IosWebDavPublisher, and IosWebDavPublication."""
from pathlib import Path
import re
import subprocess
import tempfile

repo = Path(__file__).resolve().parent.parent
native = repo / "apps/mobile/modules/native/ios"

encode = re.search(
    r"  static func encode\(_ data: Data\) -> String \{\n.*?\n  \}\n",
    (native / "IosWebDavClient.swift").read_text(),
    re.S,
).group(0)
kinds = re.search(
    r"  static let oauthKinds: Set<String> = \[[^\]]*\]\n",
    (native / "IosCloudTarget.swift").read_text(),
).group(0)
protocol = re.search(
    r"protocol IosBackupTransport: AnyObject \{.*?\n\}\nstruct IosRemoteChild[^\n]*\n",
    (native / "IosCloudTarget.swift").read_text(),
    re.S,
).group(0)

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

with tempfile.TemporaryDirectory(prefix="kloda-sync-engine-webdav-") as scratch:
    root = Path(scratch)
    stub = root / "Stubs.swift"
    stub.write_text(
        "import Foundation\n"
        "enum IosPairingFailure: Error { case native(String) }\n"
        "struct IosWebDavReply { var size: Int64 = 0; var sha256 = \"\" }\n"
        "enum IosWebDavClient {\n" + encode + "}\n"
        "enum IosCloudTarget {\n" + kinds + "}\n"
        + protocol
        + "enum IosWebDavFilesRunner {\n"
        "  static func code(_ error: Error) -> String {\n"
        "    if case IosWebDavFailure.code(let c) = error { return c }\n"
        "    return \"outcome_unknown\"\n"
        "  }\n"
        "}\n"
        "extension IosSyncJournal {\n"
        + "\n".join(
            f"  func {name}() throws {{}}"
            for name in [
                "createFilesJobs", "createCompletedRevisionCache", "createFilesRuns", "createPhotos",
                "createAutomatic", "createAutomaticPlan",
            ]
        )
        + "\n}\n"
    )
    test_main = root / "Checks.swift"
    test_main.write_text(
        """
import Foundation
import CryptoKit

final class FakeTransport: IosBackupTransport {
  var remote: [String: String] = [:]
  var failMoveWith: String?
  var onAfterMove: (() -> Void)?
  func inspect(_ path: String, _ job: IosWebDavUpload) throws -> String {
    remote[path] ?? "missing"
  }
  func upload(_ path: String, _ job: IosWebDavUpload) throws { remote[path] = "match" }
  func move(_ from: String, _ to: String) throws {
    if let err = failMoveWith { failMoveWith = nil; throw IosWebDavFailure.code(err) }
    remote[from] = nil; remote[to] = "match"
    onAfterMove?()
  }
  func download(_ path: String, _ job: IosWebDavUpload, receive: @escaping (Data) throws -> Void) throws -> IosWebDavReply {
    throw IosWebDavFailure.code("unsupported")
  }
  func list(_ path: String) throws -> [IosRemoteChild] { [] }
  func cancel() {}
  func close() {}
}

@main struct SyncEngineWebDavChecks {
  static func expectCode(_ expected: String, _ action: () throws -> Void) {
    do { try action(); fatalError("Expected failure \\(expected)") }
    catch IosWebDavFailure.code(let actual) {
      precondition(actual == expected, "Expected \\(expected), got \\(actual)")
    } catch { fatalError("Expected \\(expected), got \\(error)") }
  }

  static func main() throws {
    let dir = URL(fileURLWithPath: CommandLine.arguments[1])
    let targetA = String(repeating: "A", count: 43)
    let targetB = "B" + String(repeating: "A", count: 42)
    let source = "11111111-1111-4111-8111-111111111111"

    // 1. Policy evals + >4096-byte two-pass settlePlans
    let clock: (now: Int64, uptime: Int64, boot: String?) = (10_000, 10_000, "boot-1")
    let planA = IosWebDavPlan(target: targetA, binding: "bind-a", occurrence: 10_000, due: 20_000)
    let planB = IosWebDavPlan(target: targetB, binding: "bind-b", occurrence: 10_000, due: 15_000)
    let settled = try IosSyncEngineClient.settlePlans(
      inputs: [
        .init(target: targetA, binding: "bind-a", existingPlan: planA, existingRun: nil, isActiveLease: false, schedule: .live(minPeriodMs: 1)),
        .init(target: targetB, binding: "bind-b", existingPlan: planB, existingRun: nil, isActiveLease: false, schedule: .live(minPeriodMs: 1)),
      ],
      clock: clock,
      clockChanged: false
    )
    precondition(settled.selectedTarget == targetB && settled.selectedPlan?.due == 15_000)

    let crashedId = UUID().uuidString.lowercased()
    let crashedPlan = IosWebDavPlan(target: targetA, binding: "bind-a", occurrence: 10_000, due: 10_000, run: crashedId)
    let crashedRun = IosWebDavRun(id: crashedId, target: targetA, binding: "bind-a", automatic: true, occurrence: 10_000, phase: "running")
    let crashedRes = try IosSyncEngineClient.settlePlans(
      inputs: [.init(target: targetA, binding: "bind-a", existingPlan: crashedPlan, existingRun: crashedRun, isActiveLease: false, schedule: .live(minPeriodMs: 1))],
      clock: clock, clockChanged: false
    )
    precondition(crashedRes.destinations[0].runToSave?.phase == "waiting" && crashedRes.destinations[0].runToSave?.error == "os_interrupted")

    let dueWaitClock: (now: Int64, uptime: Int64, boot: String?) = (70_000, 70_000, "boot-1")
    let dueWaitId = UUID().uuidString.lowercased()
    let dueWaitPlan = IosWebDavPlan(target: targetA, binding: "bind-a", occurrence: 10_000, due: 69_000, run: dueWaitId)
    let dueWaitRun = IosWebDavRun(id: dueWaitId, target: targetA, binding: "bind-a", automatic: true, occurrence: 10_000,
      phase: "waiting", error: "connection_unavailable", retryAt: 69_000, retryUptime: 69_000, boot: "boot-1")
    let dueRes = try IosSyncEngineClient.settlePlans(
      inputs: [.init(target: targetA, binding: "bind-a", existingPlan: dueWaitPlan, existingRun: dueWaitRun, isActiveLease: false, schedule: .live(minPeriodMs: 1))],
      clock: dueWaitClock, clockChanged: false
    )
    precondition(dueRes.destinations[0].runToSave == nil && dueRes.destinations[0].effectivePlan?.due == 70_000)

    let activeRes = try IosSyncEngineClient.settlePlans(
      inputs: [.init(target: targetA, binding: "bind-a", existingPlan: crashedPlan, existingRun: crashedRun, isActiveLease: true, schedule: .live(minPeriodMs: 1))],
      clock: clock, clockChanged: false
    )
    precondition(activeRes.destinations[0].effectivePlan == nil)

    let clockRes = try IosSyncEngineClient.settlePlans(
      inputs: [.init(target: targetA, binding: "bind-a", existingPlan: planA, existingRun: nil, isActiveLease: false, schedule: .live(minPeriodMs: 1))],
      clock: clock, clockChanged: true
    )
    precondition(clockRes.destinations[0].planToSave?.due == 10_000)

    let alpha = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789")
    let manyInputs: [IosSyncEngineClient.PlanInput] = (0..<32).map { i in
      let t = String(alpha[i % alpha.count]) + String(repeating: "A", count: 41) + "A"
      let b = "b-\\(i)-" + String(repeating: "x", count: 80)
      return .init(target: t, binding: b, existingPlan: IosWebDavPlan(target: t, binding: b, occurrence: 10_000, due: 20_000 + Int64(i)),
        existingRun: nil, isActiveLease: false, schedule: .live(minPeriodMs: 1))
    }
    let manyRes = try IosSyncEngineClient.settlePlans(inputs: manyInputs, clock: clock, clockChanged: false)
    precondition(manyRes.destinations.count == 32 && manyRes.selectedPlan?.due == 20_000)

    let deferred = try IosSyncEngineClient.deferPlan(planA, nowMs: 10_000, deferMs: 300_000)
    precondition(deferred.due == 310_000)
    let cat1 = try IosSyncEngineClient.shouldWriteRecoveryCatalog(outcomeError: nil, hasCatalogKeys: true)
    let cat2 = try IosSyncEngineClient.shouldWriteRecoveryCatalog(outcomeError: "review_required", hasCatalogKeys: true)
    let cat3 = try IosSyncEngineClient.shouldWriteRecoveryCatalog(outcomeError: "connection_unavailable", hasCatalogKeys: true)
    precondition(cat1 && cat2 && !cat3)

    let run = IosWebDavRun(id: UUID().uuidString.lowercased(), target: targetA, binding: "bind-a", automatic: false, occurrence: 10_000)
    let finished = try IosSyncEngineClient.runFinish(run, countsMatch: true, clock: clock)
    precondition(finished.phase == "finished")
    let waitingRun = try run.failed("connection_unavailable", clock: clock)
    let waitingPlanOut = try IosSyncEngineClient.finishPlan(planA, result: waitingRun, clock: clock, schedule: .live(minPeriodMs: 1))
    precondition(waitingPlanOut.due == 70_000)
    let paused = try run.failed("user_pause", clock: clock)
    let pausedPlanOut = try IosSyncEngineClient.finishPlan(planA, result: paused, clock: clock, schedule: .live(minPeriodMs: 1))
    precondition(pausedPlanOut == planA)
    let resumed = try IosSyncEngineClient.runResumeUserPause(paused)
    precondition(resumed.phase == "running")
    print("PASS IosSyncEngineClient eval parity and >4KiB two-pass sizing")

    // 2. Parallel executor through Rust BatchScheduler
    try IosWebDavParallelExecutor(maxConcurrency: 3).awaitAll()

    let pool = IosWebDavParallelExecutor(maxConcurrency: 3)
    let lock = NSLock()
    var active = 0
    var peak = 0
    var overlapKey = false
    var keyCount = 0
    var heavyActive = false
    var overlapHeavy = false
    for i in 0..<3 {
      try pool.submit(conflictKeys: ["f-\\(i).jpg"], heavy: false) {
        lock.lock(); active += 1; peak = max(peak, active); lock.unlock()
        Thread.sleep(forTimeInterval: 0.04)
        lock.lock(); active -= 1; lock.unlock()
      }
    }
    try pool.awaitAll()
    precondition(peak >= 2)

    let pool2 = IosWebDavParallelExecutor(maxConcurrency: 3)
    for k in ["IMG_1.JPG", "img_1.jpg", "Img_1.JpG"] {
      try pool2.submit(conflictKeys: [k], heavy: false) {
        lock.lock(); keyCount += 1; if keyCount > 1 { overlapKey = true }; lock.unlock()
        Thread.sleep(forTimeInterval: 0.02)
        lock.lock(); keyCount -= 1; lock.unlock()
      }
    }
    try pool2.submit(conflictKeys: ["big.mp4"], heavy: true) {
      lock.lock(); heavyActive = true; active += 1; if active > 1 { overlapHeavy = true }; lock.unlock()
      Thread.sleep(forTimeInterval: 0.03)
      lock.lock(); active -= 1; heavyActive = false; lock.unlock()
    }
    try pool2.submit(conflictKeys: ["after.jpg"], heavy: false) {
      lock.lock(); if heavyActive { overlapHeavy = true }; lock.unlock()
    }
    try pool2.awaitAll()
    precondition(!overlapKey && !overlapHeavy)

    let pool3 = IosWebDavParallelExecutor(maxConcurrency: 2)
    try pool3.submit(conflictKeys: ["bad.jpg"], heavy: false) { throw IosWebDavFailure.code("conflict") }
    try pool3.submit(conflictKeys: ["good.jpg"], heavy: false) {}
    try pool3.awaitAll()
    precondition(pool3.errorCode == "conflict")

    let fatalPool = IosWebDavParallelExecutor(maxConcurrency: 3)
    let workerStarted = DispatchSemaphore(value: 0)
    let firstFailed = DispatchSemaphore(value: 0)
    var workerDone = false
    try fatalPool.submit(conflictKeys: ["b.jpg"], heavy: false) {
      workerStarted.signal()
      _ = firstFailed.wait(timeout: .now() + 5)
      Thread.sleep(forTimeInterval: 0.04)
      lock.lock(); workerDone = true; lock.unlock()
    }
    _ = workerStarted.wait(timeout: .now() + 5)
    try fatalPool.submit(conflictKeys: ["a.jpg"], heavy: false) {
      firstFailed.signal()
      throw IosWebDavFailure.code("connection_unavailable")
    }
    _ = firstFailed.wait(timeout: .now() + 5)
    Thread.sleep(forTimeInterval: 0.02)
    expectCode("connection_unavailable") {
      try fatalPool.submit(conflictKeys: ["c.jpg"], heavy: false) {}
    }
    expectCode("connection_unavailable") {
      try fatalPool.awaitAll()
    }
    precondition(workerDone)

    let serial = IosWebDavParallelExecutor(maxConcurrency: 1)
    try serial.submit(conflictKeys: ["x.jpg"], heavy: false) { throw IosWebDavFailure.code("conflict") }
    precondition(serial.errorCode == "conflict")
    expectCode("connection_unavailable") {
      try serial.submit(conflictKeys: ["y.jpg"], heavy: false) { throw IosWebDavFailure.code("connection_unavailable") }
    }
    try serial.awaitAll()
    print("PASS IosWebDavParallelExecutor Rust BatchScheduler edge cases")

    // 3. IosWebDavPublisher & IosWebDavPublication edge cases
    let db = try IosSyncJournal(databaseURL: dir.appendingPathComponent("pub.sqlite"))
    let journal = try IosWebDavJournal(database: db)
    let snapRoot = dir.appendingPathComponent("snaps")
    let snapshots = try IosFilesSnapshot(directoryURL: snapRoot)
    let transport = FakeTransport()
    var failCheck = false
    let publisher = IosWebDavPublisher(
      target: targetA,
      binding: "pub-bind",
      journal: journal,
      snapshots: snapshots,
      transport: transport,
      check: { if failCheck { throw IosWebDavFailure.code("settings_changed") } },
      settle: { try journal.advance($0, phase: "completed") },
      track: { _ in }
    )
    let sha = IosWebDavClient.encode(Data(SHA256.hash(data: Data("hello".utf8))))
    func stageNew() throws -> String {
      let (name, handle) = try snapshots.createStaging()
      try handle.write(contentsOf: Data("hello".utf8)); try handle.close()
      return name
    }

    // Happy path + reuse
    let first = try publisher.publish(
      source: source, reference: "Files/hello.txt", path: "Files/hello.txt",
      revision: "rev-1", sha256: sha, size: 5, sourceIdentity: "files:id1",
      prepare: stageNew, validate: {}
    )
    precondition(first.phase == "completed" && transport.remote["Files/hello.txt"] == "match")
    let reused = try publisher.publish(
      source: source, reference: "Files/hello.txt", path: "Files/hello.txt",
      revision: "rev-1", sha256: sha, size: 5, sourceIdentity: "files:id1",
      prepare: { fatalError("should reuse completed") }, validate: {}
    )
    precondition(reused.id == first.id)

    // CheckContext failure before InsertJob discards snapshot
    var preInsertSnap = ""
    expectCode("settings_changed") {
      try publisher.publish(
        source: source, reference: "Files/pre.txt", path: "Files/pre.txt",
        revision: "rev-1", sha256: sha, size: 5, sourceIdentity: "files:pre",
        prepare: { preInsertSnap = try stageNew(); failCheck = true; return preInsertSnap }, validate: {}
      )
    }
    failCheck = false
    precondition(!preInsertSnap.isEmpty && !snapshots.exists(preInsertSnap))

    // Pending candidate mismatch records settings_changed and fails review_required
    let mismatchJob = IosWebDavUpload(
      id: UUID().uuidString.lowercased(), target: targetA, binding: "old-bind",
      source: source, reference: "Files/mismatch.txt", relativePath: "Files/mismatch.txt",
      revision: "r1", snapshot: UUID().uuidString.lowercased() + ".snapshot",
      sha256: sha, size: 5, phase: "prepared", kind: "file", sourceIdentity: "files:mm"
    )
    try journal.insert(mismatchJob)
    expectCode("review_required") {
      try publisher.publish(
        source: source, reference: "Files/mismatch.txt", path: "Files/mismatch.txt",
        revision: "r2", sha256: sha, size: 5, sourceIdentity: "files:mm",
        prepare: stageNew, validate: {}
      )
    }
    let mmIssue = try journal.find(mismatchJob.id)?.issue
    precondition(mmIssue == "settings_changed")

    // MoveNoOverwrite ACK + concurrent settings_changed retains phase == moved
    transport.onAfterMove = { failCheck = true }
    expectCode("settings_changed") {
      try publisher.publish(
        source: source, reference: "Files/ack.txt", path: "Files/ack.txt",
        revision: "r1", sha256: sha, size: 5, sourceIdentity: "files:ack",
        prepare: stageNew, validate: {}
      )
    }
    failCheck = false
    transport.onAfterMove = nil
    let ackRow = try journal.candidates(target: targetA, source: source, reference: "Files/ack.txt").first!
    precondition(ackRow.phase == "moved" && ackRow.issue == nil)

    // Foreign destination conflict records conflict issue; Turkish long filename keep_both <= 255 bytes
    let longPath = "Files/" + String(repeating: "ğüşıöç", count: 20) + ".jpg"
    transport.remote[longPath] = "match"
    expectCode("conflict") {
      try publisher.publish(
        source: source, reference: longPath, path: longPath,
        revision: "r1", sha256: sha, size: 5, sourceIdentity: "files:tr",
        prepare: stageNew, validate: {}
      )
    }
    let trJob = try journal.candidates(target: targetA, source: source, reference: longPath).first!
    precondition(trJob.issue == "conflict" && trJob.phase == "uploaded")
    let pub = IosWebDavPublication(journal: journal, inspect: transport.inspect, upload: transport.upload,
      move: transport.move, check: {}, complete: { try journal.advance($0, phase: "completed") })
    let kept = try pub.review(trJob.id, action: "keep_both") { _ in }
    precondition(kept)
    let alias = try journal.publication(trJob)
    let seg = (alias as NSString).lastPathComponent
    precondition(seg.utf8.count <= 255 && seg.hasSuffix(".jpg") && alias != longPath)

    // Review validate failure records issue and releases per-job lock
    expectCode("source_changed") {
      _ = try pub.review(mismatchJob.id, action: "recheck") { _ in throw IosWebDavFailure.code("source_changed") }
    }
    let rvIssue = try journal.find(mismatchJob.id)?.issue
    precondition(rvIssue == "source_changed")
    try IosWebDavPublication.withJob(mismatchJob.id) {}

    // Review skip marks skipped=true
    let skipped = try pub.review(mismatchJob.id, action: "skip") { _ in }
    let afterSkip = try journal.find(mismatchJob.id)?.skipped
    precondition(!skipped && afterSkip == true)
    print("PASS IosWebDavPublisher & IosWebDavPublication edge cases")
  }
}
"""
    )
    sources = [
        native / name
        for name in [
            "IosSyncJournal.swift", "IosSyncEngineClient.swift", "IosWebDavProfile.swift",
            "IosWebDavJournal.swift", "IosWebDavPublication.swift", "IosWebDavPublisher.swift",
            "IosPhotoJson.swift", "IosPhotoManifest.swift", "IosWebDavPhotoManifest.swift",
            "IosWebDavRuns.swift", "IosWebDavSchedule.swift", "IosWebDavPublicationPath.swift",
            "IosWebDavReviewAuthorization.swift", "IosFilesRestoreJournal.swift",
            "IosLocalRestorePublication.swift", "IosWebDavRestoreJournal.swift",
            "IosAutomaticPolicy.swift", "IosRecoveryCode.swift", "IosRecoveryCatalog.swift",
            "IosRecoveryCatalogJournal.swift", "IosRecoveryImportJournal.swift",
            "IosFilesSource.swift", "IosFilesSnapshot.swift",
        ]
    ]
    binary = root / "sync-engine-webdav-checks"
    subprocess.run(
        [
            "xcrun", "swiftc", "-swift-version", "5",
            *map(str, sources), str(stub), str(test_main),
            str(sync_engine_lib), "-o", str(binary),
        ],
        check=True,
        cwd=repo,
    )
    subprocess.run([str(binary), str(root)], check=True, timeout=30)
