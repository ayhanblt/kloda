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
    guard let captured = try capture(), job.target == captured.profile.target, job.context == captured.context
      else { throw IosSmbFailure(code: "context_changed") }
    func routeValid(_ session: ActiveSession, force: Bool = false) -> Bool {
      let now = CFAbsoluteTimeGetCurrent()
      if !force && now - session.lastRouteCheck < 2.0 { return true }
      guard klodaIosSmbLeaseCheck(session.leaseId) == 0 else { return false }
      session.lastRouteCheck = now
      return true
    }
    var alreadyInserted = false
    if let reused = activeSession, reused.target == job.target, reused.context == job.context, routeValid(reused, force: true) {
      do {
        let retry = try IosSmbPublication.runSession(handle: reused.handle, journal: journal, job: job, snapshot: snapshot,
          password: captured.profile.password,
          current: { try currentSource() && routeValid(reused) },
          completed: { try self.current(captured) && routeValid(reused, force: true) && completedSource() },
          alreadyInserted: false, allowPreAckRetry: true)
        if !retry { return }
        closeSession()
        alreadyInserted = true
      } catch {
        closeSession()
        throw error
      }
    } else {
      closeSession()
    }
    let bytes = Array(job.target.address.utf8)
    var rawSocket: Int32 = -1
    let leaseId = bytes.withUnsafeBufferPointer { buffer in
      klodaIosSmbLeaseOpen(buffer.baseAddress!, bytes.count, UInt16(job.target.port), &rawSocket)
    }
    guard leaseId > 0, rawSocket >= 0 else {
      if rawSocket >= 0 { Darwin.close(rawSocket) }
      if alreadyInserted { markIssue(job, code: 3) }
      throw IosSmbFailure(code: "lan_unavailable")
    }
    do {
      let handle = try IosSmbPublication.openSession(journal: journal, job: job, password: captured.profile.password, socket: rawSocket) {
        try currentSource() && klodaIosSmbLeaseCheck(leaseId) == 0
      }
      let opened = ActiveSession(handle: handle, leaseId: leaseId, target: job.target, context: job.context, lastRouteCheck: CFAbsoluteTimeGetCurrent())
      activeSession = opened
      _ = try IosSmbPublication.runSession(handle: handle, journal: journal, job: job, snapshot: snapshot,
        password: captured.profile.password,
        current: { try currentSource() && routeValid(opened) },
        completed: { try self.current(captured) && routeValid(opened, force: true) && completedSource() },
        alreadyInserted: alreadyInserted, allowPreAckRetry: false)
    } catch {
      if activeSession == nil { klodaIosSmbLeaseClose(leaseId) }
      else { closeSession() }
      if alreadyInserted { markIssue(job, code: 3) }
      throw error
    }
  }
#endif
}
