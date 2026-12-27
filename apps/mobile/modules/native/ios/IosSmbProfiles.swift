import Foundation
import Darwin

struct IosSmbProfileCapture {
  let profile: IosSmbProfile
  let context: String
}

// Native custody owner only; it cannot supply OS-route or selected-source authority.
final class IosSmbProfiles {
  let journal: IosSmbJournal
  init(journal: IosSmbJournal) { self.journal = journal }
  func save(target: IosSmbTarget, password: String) throws -> IosSmbProfile {
    IosSmbJournal.ownerLock.lock(); defer { IosSmbJournal.ownerLock.unlock() }
    let current = IosSmbTarget(address: target.address, port: target.port, share: target.share, root: target.root,
      username: target.username, domain: target.domain, profileGeneration: UUID().uuidString.lowercased(),
      credentialGeneration: UUID().uuidString.lowercased())
    let profile = IosSmbProfile(target: current, password: password)
    try profile.validate()
    _ = try IosSmbVault.read()
    try journal.prepareProfile(profile.target)
    try IosSmbVault.write(profile)
    try journal.confirmProfile(profile.target)
    return profile
  }
  func capture() throws -> IosSmbProfileCapture? {
    IosSmbJournal.ownerLock.lock(); defer { IosSmbJournal.ownerLock.unlock() }
    guard let profile = try IosSmbVault.read() else {
      guard try !journal.hasProfile() else { throw IosSmbFailure(code: "storage_failure") }
      return nil
    }
    guard try journal.profileCurrent(profile.target) else { throw IosSmbFailure(code: "context_changed") }
    return IosSmbProfileCapture(profile: profile, context: try journal.context())
  }
  func current(_ value: IosSmbProfileCapture) throws -> Bool {
    IosSmbJournal.ownerLock.lock(); defer { IosSmbJournal.ownerLock.unlock() }
    return try journal.context() == value.context && journal.profileCurrent(value.profile.target) && IosSmbVault.read() == value.profile
  }
#if KLODA_SMB_NATIVE
  private final class ActiveSession {
    let handle: UInt64
    let leaseId: UInt64
    let target: IosSmbTarget
    let context: String
    var lastRouteCheck: CFAbsoluteTime
    init(handle: UInt64, leaseId: UInt64, target: IosSmbTarget, context: String, lastRouteCheck: CFAbsoluteTime) {
      self.handle = handle; self.leaseId = leaseId; self.target = target; self.context = context; self.lastRouteCheck = lastRouteCheck
    }
  }
  private var activeSession: ActiveSession?
  func closeSession() {
    guard let old = activeSession else { return }
    activeSession = nil
    IosSmbPublication.closeSession(old.handle)
    klodaIosSmbLeaseClose(old.leaseId)
  }
  func markIssue(_ job: IosSmbUpload, code: Int32) { try? journal.markIssue(job, code: code) }
  private func routeValid(_ session: ActiveSession, force: Bool = false) -> Bool {
    let now = CFAbsoluteTimeGetCurrent()
    if !force && now - session.lastRouteCheck < 2.0 { return true }
    guard klodaIosSmbLeaseCheck(session.leaseId) == 0 else { return false }
    session.lastRouteCheck = now
    return true
  }
  func hasReusableSession(for job: IosSmbUpload) -> Bool {
    guard let reused = activeSession else { return false }
    let ok = reused.target == job.target && reused.context == job.context && routeValid(reused, force: true)
    if !ok { closeSession() }
    return ok
  }
  func validateAndInsert(_ job: IosSmbUpload) throws {
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSmbFailure(code: "context_changed") }
    _ = try IosSmbPublication.request(job: job, password: captured.profile.password)
    try journal.insert(job)
  }
  func openActiveSession(for job: IosSmbUpload, currentSource: @escaping () throws -> Bool) throws {
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context,
      try currentSource() else { throw IosSmbFailure(code: "context_changed") }
    let bytes = Array(job.target.address.utf8)
    var rawSocket: Int32 = -1
    let leaseId = bytes.withUnsafeBufferPointer { buffer in
      klodaIosSmbLeaseOpen(buffer.baseAddress!, bytes.count, UInt16(job.target.port), &rawSocket)
    }
    guard leaseId > 0, rawSocket >= 0 else {
      if rawSocket >= 0 { Darwin.close(rawSocket) }
      throw IosSmbFailure(code: "lan_unavailable")
    }
    do {
      let handle = try IosSmbPublication.openSession(journal: journal, job: job, password: captured.profile.password, socket: rawSocket) {
        try currentSource() && klodaIosSmbLeaseCheck(leaseId) == 0
      }
      activeSession = ActiveSession(handle: handle, leaseId: leaseId, target: job.target, context: job.context, lastRouteCheck: CFAbsoluteTimeGetCurrent())
    } catch {
      klodaIosSmbLeaseClose(leaseId)
      throw error
    }
  }
  func transferActiveSession(job: IosSmbUpload, snapshot: Int32,
    currentSource: @escaping () throws -> Bool) throws -> IosSyncEngineClient.LanTransferResult {
    guard let session = activeSession else { throw IosSmbFailure(code: "lan_unavailable") }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSmbFailure(code: "context_changed") }
    let (result, hadWireAck) = try IosSmbPublication.transferSession(handle: session.handle, journal: journal, job: job,
      snapshot: snapshot, password: captured.profile.password) {
      try currentSource() && self.routeValid(session)
    }
    return result == 0 ? .transferred : .nativeFailed(nativeCode: result, hadWireAck: hadWireAck)
  }
  func completeActiveSession(job: IosSmbUpload, completedSource: @escaping () throws -> Bool) throws {
    guard let session = activeSession else { throw IosSmbFailure(code: "context_changed") }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSmbFailure(code: "context_changed") }
    try journal.complete(job) {
      try self.current(captured) && self.routeValid(session, force: true) && completedSource()
    }
  }
  func publishBound(job: IosSmbUpload, snapshot: Int32, socket: Int32,
    currentSourceAndRoute: @escaping () throws -> Bool, completedSource: (() throws -> Bool)? = nil) throws {
    var ownedSocket: Int32? = socket
    defer { if let fd = ownedSocket, fd >= 0 { Darwin.close(fd) } }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSmbFailure(code: "context_changed") }
    ownedSocket = nil
    try IosSmbPublication.runBound(journal: journal, job: job, snapshot: snapshot,
      password: captured.profile.password, socket: socket, current: currentSourceAndRoute, completed: {
        try self.current(captured) && (completedSource ?? currentSourceAndRoute)()
      })
  }
  func publishWithSession(job: IosSmbUpload, snapshot: Int32,
    currentSource: @escaping () throws -> Bool, completedSource: @escaping () throws -> Bool) throws {
    let reusable = hasReusableSession(for: job)
    do {
      _ = try IosSyncEngineClient.runLanPublish(
        family: IosSyncEngineClient.familyLanSmb,
        jobId: job.id,
        target: try job.target.archiveId(),
        binding: job.context,
        reuseKnown: false,
        alreadyInserted: false,
        allowPreAckRetry: reusable,
        hasOpenSession: reusable,
        errorCode: { IosSmbQueue.code($0) },
        handlers: IosSyncEngineClient.LanPublishHandlers(
          checkContext: {
            guard let captured = try self.capture(), job.target == captured.profile.target, job.context == captured.context,
              try currentSource() else { throw IosSmbFailure(code: "context_changed") }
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
      throw IosSmbFailure(code: error.code, jobId: error.jobId)
    } catch {
      if let code = IosSyncEngineClient.extractErrorCode(error) { throw IosSmbFailure(code: code, jobId: job.id) }
      throw error
    }
  }
#endif
}
