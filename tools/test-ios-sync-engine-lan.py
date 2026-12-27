#!/usr/bin/env python3
"""Host Swift checks for IosSyncEngineClient LAN session publish and SFTP/SMB/FTPS eval contracts."""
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

with tempfile.TemporaryDirectory(prefix="kloda-sync-engine-lan-") as scratch:
    root = Path(scratch)
    stub = root / "Stubs.swift"
    stub.write_text(
        "import Foundation\n"
        "enum IosPairingFailure: Error { case native(String) }\n"
        "enum IosWebDavContext { static let lock = NSRecursiveLock() }\n"
        "extension IosSyncJournal {\n"
        + "\n".join(
            f"  func {name}() throws {{}}"
            for name in [
                "createFilesJobs", "createCompletedRevisionCache", "createRestoreIntents",
                "createFilesRuns", "createPhotos", "createAutomatic", "createAutomaticPlan",
            ]
        )
        + "\n}\n"
    )
    checks = root / "Checks.swift"
    checks.write_text(
        """
import Foundation

@main struct SyncEngineLanChecks {
  final class EventLog { var items: [String] = [] }
  static func runCase(
    family: String,
    jobId: String = UUID().uuidString.lowercased(),
    reuseKnown: Bool = false,
    allowPreAckRetry: Bool = false,
    hasOpenSession: Bool = false,
    log: EventLog,
    checkPrior: @escaping () throws -> IosSyncEngineClient.LanPriorResult = { .none },
    verifyRemote: @escaping (String) throws -> Bool = { _ in true },
    onRecord: @escaping (String, Bool) throws -> Void = { _, _ in },
    onInsert: @escaping () throws -> Void = {},
    onOpen: @escaping () throws -> Void = {},
    onTransfer: @escaping (Int) throws -> IosSyncEngineClient.LanTransferResult = { _ in .transferred },
    onComplete: @escaping () throws -> Void = {},
    onMark: @escaping (Int32) -> Void = { _ in }
  ) throws -> IosSyncEngineClient.LanPublishOutcome {
    var attempt = 0
    return try IosSyncEngineClient.runLanPublish(
      family: family,
      jobId: jobId,
      target: String(repeating: "A", count: 43),
      binding: "bind-ios-lan",
      reuseKnown: reuseKnown,
      alreadyInserted: false,
      allowPreAckRetry: allowPreAckRetry,
      hasOpenSession: hasOpenSession,
      errorCode: { ($0 as? IosSyncEngineFailure)?.code ?? "outcome_unknown" },
      handlers: IosSyncEngineClient.LanPublishHandlers(
        checkContext: { log.items.append("check") },
        checkPrior: { log.items.append("prior"); return try checkPrior() },
        verifyRemoteCompleted: { id in log.items.append("verify:" + id); return try verifyRemote(id) },
        validateSource: { id in log.items.append("validate:" + (id ?? "none")) },
        recordVerification: { id, mismatch in log.items.append("record:" + id + ":" + String(mismatch)); try onRecord(id, mismatch) },
        insertJob: { log.items.append("insert"); try onInsert() },
        openSession: { log.items.append("open"); try onOpen() },
        closeSession: { log.items.append("close") },
        executeTransfer: {
          attempt += 1
          log.items.append("transfer:" + String(attempt))
          return try onTransfer(attempt)
        },
        completeJob: { log.items.append("complete"); try onComplete() },
        markIssue: { code in log.items.append("mark:" + String(code)); onMark(code) }
      )
    )
  }

  static func main() throws {
    let target = String(repeating: "A", count: 43)
    let sha = String(repeating: "A", count: 42) + "A"

    // 1. Cold open before insert & offline open failure skips insert/markIssue
    for family in [IosSyncEngineClient.familyLanSftp, IosSyncEngineClient.familyLanSmb, IosSyncEngineClient.familyLanFtps] {
      let offline = EventLog()
      do {
        _ = try runCase(family: family, hasOpenSession: false, log: offline, onOpen: {
          throw IosSyncEngineFailure(code: "lan_unavailable")
        })
        fatalError("expected lan_unavailable")
      } catch let err as IosSyncEngineFailure {
        precondition(err.code == "lan_unavailable")
      }
      precondition(offline.items == ["check", "open"], "unexpected offline trace: \\(offline.items)")

      let ok = EventLog()
      let res = try runCase(family: family, hasOpenSession: false, log: ok)
      precondition(!res.reusedKnown && !res.retriedOnce)
      precondition(ok.items == ["check", "open", "insert", "transfer:1", "complete"])
    }

    // 2. Pre-ACK single retry obeys protocol code (SFTP=8, SMB=3, FTPS=8) and cross-family isolation
    for (family, retryCode, wrongCode) in [
      (IosSyncEngineClient.familyLanSftp, Int32(8), Int32(3)),
      (IosSyncEngineClient.familyLanSmb, Int32(3), Int32(8)),
      (IosSyncEngineClient.familyLanFtps, Int32(8), Int32(3)),
    ] {
      let retryOk = EventLog()
      let res = try runCase(family: family, allowPreAckRetry: true, hasOpenSession: true, log: retryOk, onTransfer: { attempt in
        attempt == 1 ? .nativeFailed(nativeCode: retryCode, hadWireAck: false) : .transferred
      })
      precondition(res.retriedOnce)
      precondition(retryOk.items == ["check", "insert", "transfer:1", "close", "open", "transfer:2", "complete"])

      let wrong = EventLog()
      do {
        _ = try runCase(family: family, allowPreAckRetry: true, hasOpenSession: true, log: wrong, onTransfer: { _ in
          .nativeFailed(nativeCode: wrongCode, hadWireAck: false)
        })
        fatalError("expected failure")
      } catch let err as IosSyncEngineFailure {
        precondition(err.code == "native_\\(wrongCode)")
      }
      precondition(wrong.items == ["check", "insert", "transfer:1", "close", "mark:\\(wrongCode)"])

      let postAck = EventLog()
      do {
        _ = try runCase(family: family, allowPreAckRetry: true, hasOpenSession: true, log: postAck, onTransfer: { _ in
          .nativeFailed(nativeCode: retryCode, hadWireAck: true)
        })
        fatalError("expected post-ack failure")
      } catch let err as IosSyncEngineFailure {
        precondition(err.code == "native_\\(retryCode)")
      }
      precondition(postAck.items == ["check", "insert", "transfer:1", "close", "mark:\\(retryCode)"])
    }

    // 3. Real SFTP/SMB/FTPS Run, Plan, and CopyRequest wrappers
    let clock: (now: Int64, uptime: Int64, boot: String?) = (10_000, 10_000, "boot-1")
    let sftpRun = IosSftpRun(id: UUID().uuidString.lowercased(), target: target, binding: "bind", automatic: true, occurrence: 10_000)
    let waiting = try sftpRun.failed("lan_unavailable", clock: clock)
    precondition(waiting.phase == "waiting")
    let notDue = try waiting.retried(clock: clock)
    precondition(notDue == nil)
    let ready = try waiting.retried(clock: (70_000, 70_000, "boot-1"))!
    precondition(ready.phase == "running" && ready.attempts == 2)
    let finOk = try ready.finished(countsMatch: true, clock: clock)
    precondition(finOk.phase == "finished")
    let finMismatch = try ready.finished(countsMatch: false, clock: clock)
    precondition(finMismatch.phase == "needs_attention")
    let resumed = try sftpRun.failed("user_pause", clock: clock).resumedFromUserPause()
    precondition(resumed.phase == "running")

    let smbRun = IosSmbRun(id: UUID().uuidString.lowercased(), target: target, binding: "bind", automatic: true, occurrence: 10_000)
    var smbCap = smbRun; smbCap.attempts = 5
    let smbExhausted = try smbCap.failed("lan_unavailable", clock: clock)
    precondition(smbExhausted.phase == "exhausted")

    let ftpsRun = IosFtpsRun(id: UUID().uuidString.lowercased(), target: target, binding: "bind", automatic: true, occurrence: 10_000)
    var ftpsCap = ftpsRun; ftpsCap.osAttempts = 5
    let ftpsExhausted = try ftpsCap.failed("os_interrupted", clock: clock)
    precondition(ftpsExhausted.phase == "exhausted")

    let copyId = UUID().uuidString.lowercased()
    let sftpCopy = try IosSftpCopyRequests.path("Files/doc.pdf", hash: sha, id: copyId)
    let smbCopy = try IosSmbCopyRequests.path("Files/doc.pdf", hash: sha, id: copyId)
    let ftpsCopy = try IosFtpsCopyRequests.path("Files/doc.pdf", hash: sha, id: copyId)
    for p in [sftpCopy, smbCopy, ftpsCopy] {
      precondition(p.hasPrefix("Files/doc (Kloda ") && p.hasSuffix(".pdf"))
    }

    // 4. Audit edge cases: RecordMismatch DB error propagation, InsertLanJob failure with open session, extractErrorCode
    let priorId = UUID().uuidString.lowercased()
    let newId = UUID().uuidString.lowercased()
    let mismatchErrLog = EventLog()
    do {
      _ = try runCase(family: IosSyncEngineClient.familyLanSmb, jobId: newId, reuseKnown: true, log: mismatchErrLog,
        checkPrior: { .knownCompleted(priorId) },
        verifyRemote: { _ in false },
        onRecord: { _, _ in throw IosSyncEngineFailure(code: "storage_failure") })
      fatalError("expected storage_failure")
    } catch let err as IosSyncEngineFailure {
      precondition(err.code == "storage_failure" && err.jobId == priorId)
    }
    precondition(mismatchErrLog.items == ["check", "prior", "verify:" + priorId, "record:" + priorId + ":true"])

    let insertFailLog = EventLog()
    do {
      _ = try runCase(family: IosSyncEngineClient.familyLanFtps, jobId: newId, hasOpenSession: true, log: insertFailLog,
        onInsert: { throw IosSyncEngineFailure(code: "storage_failure") })
      fatalError("expected storage_failure")
    } catch let err as IosSyncEngineFailure {
      precondition(err.code == "storage_failure" && err.jobId == newId)
    }
    precondition(insertFailLog.items == ["check", "insert", "close"])

    precondition(IosSyncEngineClient.extractErrorCode(IosSyncEngineFailure(code: "retry_clock_unavailable")) == "retry_clock_unavailable")
    print("PASS IosSyncEngineClient LAN SFTP/SMB/FTPS contracts")
  }
}
"""
    )
    sources = [
        native / name for name in [
            "IosSyncJournal.swift",
            "IosSyncEngineClient.swift",
            "IosAutomaticPolicy.swift",
            "IosSftpJournal.swift",
            "IosSftpRuns.swift",
            "IosSftpSchedule.swift",
            "IosSftpCopyRequests.swift",
            "IosSmbJournal.swift",
            "IosSmbRuns.swift",
            "IosSmbSchedule.swift",
            "IosSmbCopyRequests.swift",
            "IosFtpsJournal.swift",
            "IosFtpsRuns.swift",
            "IosFtpsSchedule.swift",
            "IosFtpsCopyRequests.swift",
        ]
    ]
    binary = root / "ios-sync-engine-lan-checks"
    subprocess.run(
        [
            "xcrun", "swiftc", "-swift-version", "5",
            "-D", "KLODA_SFTP_NATIVE", "-D", "KLODA_SMB_NATIVE", "-D", "KLODA_FTPS_NATIVE",
            "-D", "KLODA_SYNC_ENGINE_CORE_ONLY",
            *map(str, sources), str(stub), str(checks),
            str(sync_engine_lib), "-o", str(binary),
        ],
        check=True,
        cwd=repo,
    )
    subprocess.run([str(binary)], check=True, cwd=repo, timeout=30)
