#if KLODA_SFTP_NATIVE
import Foundation
import Darwin

struct IosSftpProfileCapture {
  let profile: IosSftpProfile
  let context: String
}

// Native custody owner only; it cannot supply OS-route or selected-source authority.
final class IosSftpProfiles {
  let journal: IosSftpJournal
  init(journal: IosSftpJournal) { self.journal = journal }
  func save(target: IosSftpTarget, password: String) throws -> IosSftpProfile {
    IosSftpJournal.ownerLock.lock(); defer { IosSftpJournal.ownerLock.unlock() }
    let current = IosSftpTarget(address: target.address, port: target.port, fingerprint: target.fingerprint, root: target.root,
      username: target.username, profileGeneration: UUID().uuidString.lowercased(),
      credentialGeneration: UUID().uuidString.lowercased())
    let profile = IosSftpProfile(target: current, password: password)
    try profile.validate()
    _ = try IosSftpVault.read()
    try journal.prepareProfile(profile.target)
    try IosSftpVault.write(profile)
    try journal.confirmProfile(profile.target)
    return profile
  }
  func capture() throws -> IosSftpProfileCapture? {
    IosSftpJournal.ownerLock.lock(); defer { IosSftpJournal.ownerLock.unlock() }
    guard let profile = try IosSftpVault.read() else {
      guard try !journal.hasProfile() else { throw IosSftpFailure(code: "storage_failure") }
      return nil
    }
    guard try journal.profileCurrent(profile.target) else { throw IosSftpFailure(code: "context_changed") }
    return IosSftpProfileCapture(profile: profile, context: try journal.context())
  }
  func current(_ value: IosSftpProfileCapture) throws -> Bool {
    IosSftpJournal.ownerLock.lock(); defer { IosSftpJournal.ownerLock.unlock() }
    return try journal.context() == value.context && journal.profileCurrent(value.profile.target) && IosSftpVault.read() == value.profile
  }
#if KLODA_SFTP_NATIVE
  private final class ActiveSession {
    let handle: UInt64
    let leaseId: UInt64
    let target: IosSftpTarget
    let context: String
    var lastRouteCheck: CFAbsoluteTime
    init(handle: UInt64, leaseId: UInt64, target: IosSftpTarget, context: String, lastRouteCheck: CFAbsoluteTime) {
      self.handle = handle; self.leaseId = leaseId; self.target = target; self.context = context; self.lastRouteCheck = lastRouteCheck
    }
  }
  private var activeSession: ActiveSession?
  func closeSession() {
    guard let old = activeSession else { return }
    activeSession = nil
    IosSftpPublication.closeSession(old.handle)
    klodaIosSftpLeaseClose(old.leaseId)
  }
  func markIssue(_ job: IosSftpUpload, code: Int32) { try? journal.markIssue(job, code: code) }
  private func routeValid(_ session: ActiveSession, force: Bool = false) -> Bool {
    let now = CFAbsoluteTimeGetCurrent()
    if !force && now - session.lastRouteCheck < 2.0 { return true }
    guard klodaIosSftpLeaseCheck(session.leaseId) == 0 else { return false }
    session.lastRouteCheck = now
    return true
  }
  func hasReusableSession(for job: IosSftpUpload) -> Bool {
    guard let reused = activeSession else { return false }
    let ok = reused.target == job.target && reused.context == job.context && routeValid(reused, force: true)
    if !ok { closeSession() }
    return ok
  }
  func validateAndInsert(_ job: IosSftpUpload) throws {
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSftpFailure(code: "context_changed") }
    _ = try IosSftpPublication.request(job: job, password: captured.profile.password)
    try journal.insert(job)
  }
  func openActiveSession(for job: IosSftpUpload, currentSource: @escaping () throws -> Bool) throws {
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context,
      try currentSource() else { throw IosSftpFailure(code: "context_changed") }
    let bytes = Array(job.target.address.utf8)
    var rawSocket: Int32 = -1
    let leaseId = bytes.withUnsafeBufferPointer { buffer in
      klodaIosSftpLeaseOpen(buffer.baseAddress!, bytes.count, UInt16(job.target.port), &rawSocket)
    }
    guard leaseId > 0, rawSocket >= 0 else {
      if rawSocket >= 0 { Darwin.close(rawSocket) }
      throw IosSftpFailure(code: "lan_unavailable")
    }
    do {
      let handle = try IosSftpPublication.openSession(journal: journal, job: job, password: captured.profile.password, socket: rawSocket) {
        try currentSource() && klodaIosSftpLeaseCheck(leaseId) == 0
      }
      activeSession = ActiveSession(handle: handle, leaseId: leaseId, target: job.target, context: job.context, lastRouteCheck: CFAbsoluteTimeGetCurrent())
    } catch {
      klodaIosSftpLeaseClose(leaseId)
      throw error
    }
  }
  func transferActiveSession(job: IosSftpUpload, snapshot: Int32,
    currentSource: @escaping () throws -> Bool) throws -> IosSyncEngineClient.LanTransferResult {
    guard let session = activeSession else { throw IosSftpFailure(code: "lan_unavailable") }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSftpFailure(code: "context_changed") }
    let (result, hadWireAck) = try IosSftpPublication.transferSession(handle: session.handle, journal: journal, job: job,
      snapshot: snapshot, password: captured.profile.password) {
      try currentSource() && self.routeValid(session)
    }
    return result == 0 ? .transferred : .nativeFailed(nativeCode: result, hadWireAck: hadWireAck)
  }
  func completeActiveSession(job: IosSftpUpload, completedSource: @escaping () throws -> Bool) throws {
    guard let session = activeSession else { throw IosSftpFailure(code: "context_changed") }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSftpFailure(code: "context_changed") }
    try journal.complete(job) {
      try self.current(captured) && self.routeValid(session, force: true) && completedSource()
    }
  }
  func publishBound(job: IosSftpUpload, snapshot: Int32, socket: Int32,
    currentSourceAndRoute: @escaping () throws -> Bool, completedSource: (() throws -> Bool)? = nil) throws {
    var ownedSocket: Int32? = socket
    defer { if let fd = ownedSocket, fd >= 0 { Darwin.close(fd) } }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSftpFailure(code: "context_changed") }
    ownedSocket = nil
    try IosSftpPublication.runBound(journal: journal, job: job, snapshot: snapshot,
      password: captured.profile.password, socket: socket, current: currentSourceAndRoute, completed: {
        try self.current(captured) && (completedSource ?? currentSourceAndRoute)()
      })
  }
  func publishWithSession(job: IosSftpUpload, snapshot: Int32,
    currentSource: @escaping () throws -> Bool, completedSource: @escaping () throws -> Bool) throws {
    let reusable = hasReusableSession(for: job)
    do {
      _ = try IosSyncEngineClient.runLanPublish(
        family: IosSyncEngineClient.familyLanSftp,
        jobId: job.id,
        target: try job.target.archiveId(),
        binding: job.context,
        reuseKnown: false,
        alreadyInserted: false,
        allowPreAckRetry: reusable,
        hasOpenSession: reusable,
        errorCode: { IosSftpQueue.code($0) },
        handlers: IosSyncEngineClient.LanPublishHandlers(
          checkContext: {
            guard let captured = try self.capture(), job.target == captured.profile.target, job.context == captured.context,
              try currentSource() else { throw IosSftpFailure(code: "context_changed") }
          },
          checkPrior: { .none },
          verifyRemoteCompleted: { _ in false },
          validateSource: { _ in },
          recordVerification: { _, _ in },
          insertJob: { try self.validateAndInsert(job) },
          openSession: { try self.openActiveSession(for: job, currentSource: currentSource) },
          closeSession: { self.closeSession() },
          executeTransfer: { try self.transferActiveSession(job: job, snapshot: snapshot, currentSource: currentSource) },
          completeJob: { try self.completeActiveSession(job: job, completedSource: completedSource) },
          markIssue: { code in self.markIssue(job, code: code) }
        )
      )
    } catch let error as IosSyncEngineFailure {
      throw IosSftpFailure(code: error.code, jobId: error.jobId)
    } catch {
      if let code = IosSyncEngineClient.extractErrorCode(error) { throw IosSftpFailure(code: code, jobId: job.id) }
      throw error
    }
  }
#endif
}

#endif
