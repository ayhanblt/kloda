#if KLODA_FTPS_NATIVE
import Foundation
import Darwin

struct IosFtpsProfileCapture {
  let profile: IosFtpsProfile
  let context: String
}

// Native custody owner only; it cannot supply OS-route or selected-source authority.
final class IosFtpsProfiles {
  let journal: IosFtpsJournal
  init(journal: IosFtpsJournal) { self.journal = journal }
  func save(target: IosFtpsTarget, password: String) throws -> IosFtpsProfile {
    IosFtpsJournal.ownerLock.lock(); defer { IosFtpsJournal.ownerLock.unlock() }
    let current = IosFtpsTarget(address: target.address, port: target.port, hostname: target.hostname, root: target.root,
      username: target.username, profileGeneration: UUID().uuidString.lowercased(),
      credentialGeneration: UUID().uuidString.lowercased())
    let profile = IosFtpsProfile(target: current, password: password)
    try profile.validate()
    _ = try IosFtpsVault.read()
    try journal.prepareProfile(profile.target)
    try IosFtpsVault.write(profile)
    try journal.confirmProfile(profile.target)
    return profile
  }
  func capture() throws -> IosFtpsProfileCapture? {
    IosFtpsJournal.ownerLock.lock(); defer { IosFtpsJournal.ownerLock.unlock() }
    guard let profile = try IosFtpsVault.read() else {
      guard try !journal.hasProfile() else { throw IosFtpsFailure(code: "storage_failure") }
      return nil
    }
    guard try journal.profileCurrent(profile.target) else { throw IosFtpsFailure(code: "context_changed") }
    return IosFtpsProfileCapture(profile: profile, context: try journal.context())
  }
  func current(_ value: IosFtpsProfileCapture) throws -> Bool {
    IosFtpsJournal.ownerLock.lock(); defer { IosFtpsJournal.ownerLock.unlock() }
    return try journal.context() == value.context && journal.profileCurrent(value.profile.target) && IosFtpsVault.read() == value.profile
  }
#if KLODA_FTPS_NATIVE
  private final class ActiveSession {
    let handle: UInt64
    let leaseId: UInt64
    let target: IosFtpsTarget
    let context: String
    var lastRouteCheck: CFAbsoluteTime
    init(handle: UInt64, leaseId: UInt64, target: IosFtpsTarget, context: String, lastRouteCheck: CFAbsoluteTime) {
      self.handle = handle; self.leaseId = leaseId; self.target = target; self.context = context; self.lastRouteCheck = lastRouteCheck
    }
  }
  private var activeSession: ActiveSession?
  func closeSession() {
    guard let old = activeSession else { return }
    activeSession = nil
    IosFtpsPublication.closeSession(old.handle)
    #if !KLODA_FTPS_OWNED_FIXTURE
    klodaIosFtpsLeaseClose(old.leaseId)
    #endif
  }
  func markIssue(_ job: IosFtpsUpload, code: Int32) { try? journal.markIssue(job, code: code) }
  func publishBound(job: IosFtpsUpload, snapshot: Int32, socket: Int32, connect: @escaping (String, UInt16) -> Int32,
    currentSourceAndRoute: @escaping () throws -> Bool, completedSource: (() throws -> Bool)? = nil) throws {
    var ownedSocket: Int32? = socket
    defer { if let fd = ownedSocket, fd >= 0 { Darwin.close(fd) } }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosFtpsFailure(code: "context_changed") }
    ownedSocket = nil
    try IosFtpsPublication.runBound(journal: journal, job: job, snapshot: snapshot,
      password: captured.profile.password, socket: socket, connect: connect, current: currentSourceAndRoute, completed: {
        try self.current(captured) && (completedSource ?? currentSourceAndRoute)()
      })
  }
  #if !KLODA_FTPS_OWNED_FIXTURE
  private func routeValid(_ session: ActiveSession, force: Bool = false) -> Bool {
    let now = CFAbsoluteTimeGetCurrent()
    if !force && now - session.lastRouteCheck < 2.0 { return true }
    guard klodaIosFtpsLeaseCheck(session.leaseId) == 0 else { return false }
    session.lastRouteCheck = now
    return true
  }
  func hasReusableSession(for job: IosFtpsUpload) -> Bool {
    guard let reused = activeSession else { return false }
    let ok = reused.target == job.target && reused.context == job.context && routeValid(reused, force: true)
    if !ok { closeSession() }
    return ok
  }
  func validateAndInsert(_ job: IosFtpsUpload) throws {
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosFtpsFailure(code: "context_changed") }
    _ = try IosFtpsPublication.request(job: job, password: captured.profile.password)
    try journal.insert(job)
  }
  func openActiveSession(for job: IosFtpsUpload, currentSource: @escaping () throws -> Bool) throws {
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context,
      try currentSource() else { throw IosFtpsFailure(code: "context_changed") }
    let bytes = Array(job.target.address.utf8)
    var rawSocket: Int32 = -1
    let leaseId = bytes.withUnsafeBufferPointer { buffer in
      klodaIosFtpsLeaseOpen(buffer.baseAddress!, bytes.count, UInt16(job.target.port), &rawSocket)
    }
    guard leaseId > 0, rawSocket >= 0 else {
      if rawSocket >= 0 { Darwin.close(rawSocket) }
      throw IosFtpsFailure(code: "lan_unavailable")
    }
    do {
      let handle = try IosFtpsPublication.openSession(journal: journal, job: job, password: captured.profile.password, socket: rawSocket,
        connect: { address, port in
          guard address == job.target.address, klodaIosFtpsLeaseCheck(leaseId) == 0, (try? currentSource()) == true else { return -1 }
          return klodaIosFtpsLeaseConnect(leaseId, port)
        }) {
        try currentSource() && klodaIosFtpsLeaseCheck(leaseId) == 0
      }
      activeSession = ActiveSession(handle: handle, leaseId: leaseId, target: job.target, context: job.context, lastRouteCheck: CFAbsoluteTimeGetCurrent())
    } catch {
      klodaIosFtpsLeaseClose(leaseId)
      throw error
    }
  }
  func transferActiveSession(job: IosFtpsUpload, snapshot: Int32,
    currentSource: @escaping () throws -> Bool) throws -> IosSyncEngineClient.LanTransferResult {
    guard let session = activeSession else { throw IosFtpsFailure(code: "lan_unavailable") }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosFtpsFailure(code: "context_changed") }
    let (result, hadWireAck) = try IosFtpsPublication.transferSession(handle: session.handle, journal: journal, job: job,
      snapshot: snapshot, password: captured.profile.password,
      connect: { address, port in
        guard address == job.target.address, self.routeValid(session), (try? currentSource()) == true else { return -1 }
        return klodaIosFtpsLeaseConnect(session.leaseId, port)
      }) {
      try currentSource() && self.routeValid(session)
    }
    return result == 0 ? .transferred : .nativeFailed(nativeCode: result, hadWireAck: hadWireAck)
  }
  func completeActiveSession(job: IosFtpsUpload, completedSource: @escaping () throws -> Bool) throws {
    guard let session = activeSession else { throw IosFtpsFailure(code: "context_changed") }
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosFtpsFailure(code: "context_changed") }
    try journal.complete(job) {
      try self.current(captured) && self.routeValid(session, force: true) && completedSource()
    }
  }
  func publishWithSession(job: IosFtpsUpload, snapshot: Int32,
    currentSource: @escaping () throws -> Bool, completedSource: @escaping () throws -> Bool) throws {
    let reusable = hasReusableSession(for: job)
    do {
      _ = try IosSyncEngineClient.runLanPublish(
        family: IosSyncEngineClient.familyLanFtps,
        jobId: job.id,
        target: try job.target.archiveId(),
        binding: job.context,
        reuseKnown: false,
        alreadyInserted: false,
        allowPreAckRetry: reusable,
        hasOpenSession: reusable,
        errorCode: { IosFtpsQueue.code($0) },
        handlers: IosSyncEngineClient.LanPublishHandlers(
          checkContext: {
            guard let captured = try self.capture(), job.target == captured.profile.target, job.context == captured.context,
              try currentSource() else { throw IosFtpsFailure(code: "context_changed") }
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
      throw IosFtpsFailure(code: error.code, jobId: error.jobId)
    } catch {
      if let code = IosSyncEngineClient.extractErrorCode(error) { throw IosFtpsFailure(code: code, jobId: job.id) }
      throw error
    }
  }
  #endif
#endif
}

#endif
