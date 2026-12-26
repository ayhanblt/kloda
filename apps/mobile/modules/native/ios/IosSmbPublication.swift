#if KLODA_SMB_NATIVE
import Foundation
import Darwin

private typealias SmbReceiptCallback = @convention(c) (UnsafeMutableRawPointer?, Int32, UInt64) -> Int32
@_silgen_name("kloda_smb_publish")
private func smbPublish(_ json: UnsafePointer<UInt8>, _ length: Int, _ snapshot: Int32,
  _ callback: SmbReceiptCallback?, _ context: UnsafeMutableRawPointer?) -> Int32
@_silgen_name("kloda_smb_publish_bound")
private func smbPublishBound(_ json: UnsafePointer<UInt8>, _ length: Int, _ snapshot: Int32, _ socket: Int32,
  _ callback: SmbReceiptCallback?, _ context: UnsafeMutableRawPointer?) -> Int32
@_silgen_name("kloda_smb_session_open")
private func smbSessionOpen(_ json: UnsafePointer<UInt8>, _ length: Int, _ socket: Int32,
  _ callback: SmbReceiptCallback?, _ context: UnsafeMutableRawPointer?, _ outHandle: UnsafeMutablePointer<UInt64>) -> Int32
@_silgen_name("kloda_smb_session_publish")
private func smbSessionPublish(_ handle: UInt64, _ json: UnsafePointer<UInt8>, _ length: Int, _ snapshot: Int32,
  _ callback: SmbReceiptCallback?, _ context: UnsafeMutableRawPointer?) -> Int32
@_silgen_name("kloda_smb_session_close")
private func smbSessionClose(_ handle: UInt64) -> Int32

private final class IosSmbReceiptOwner {
  let journal: IosSmbJournal
  let job: IosSmbUpload
  let startGen: UInt64
  let current: () throws -> Bool
  var hadWireAck = false
  init(journal: IosSmbJournal, job: IosSmbUpload, startGen: UInt64, current: @escaping () throws -> Bool) {
    self.journal = journal; self.job = job; self.startGen = startGen; self.current = current
  }
  func callback(event: Int32, bytes: UInt64) -> Int32 {
    do {
      if event == 0 {
        guard journal.mutationGeneration() == startGen, try current() else { return 1 }
      } else {
        hadWireAck = true
        try journal.record(job, event: event, bytes: bytes)
      }
      return 0
    } catch { return 1 }
  }
}

enum IosSmbPublication {
  static func run(journal: IosSmbJournal, job: IosSmbUpload, snapshot: Int32, password: String,
    current: @escaping () throws -> Bool) throws {
    try execute(journal: journal, job: job, snapshot: snapshot, password: password, socket: nil, current: current, completed: current)
  }
  static func runBound(journal: IosSmbJournal, job: IosSmbUpload, snapshot: Int32, password: String,
    socket: Int32, current: @escaping () throws -> Bool, completed: (() throws -> Bool)? = nil) throws {
    try execute(journal: journal, job: job, snapshot: snapshot, password: password, socket: socket, current: current, completed: completed ?? current)
  }
  static func openSession(journal: IosSmbJournal, job: IosSmbUpload, password: String,
    socket: Int32, current: @escaping () throws -> Bool) throws -> UInt64 {
    var ownedSocket: Int32? = socket
    defer { if let fd = ownedSocket, fd >= 0 { Darwin.close(fd) } }
    guard socket >= 0 else { throw IosSmbFailure(code: "invalid_request") }
    guard !Thread.isMainThread else { throw IosSmbFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    let owner = IosSmbReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    var handle: UInt64 = 0
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SmbReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSmbReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      ownedSocket = nil
      return smbSessionOpen(buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, socket, callback, context, &handle)
    } }
    guard result == 0, handle > 0 else { throw IosSmbFailure(code: "native_" + String(result == 0 ? 3 : result)) }
    return handle
  }
  static func closeSession(_ handle: UInt64) {
    if handle > 0 { _ = smbSessionClose(handle) }
  }
  static func transferSession(handle: UInt64, journal: IosSmbJournal, job: IosSmbUpload, snapshot: Int32,
    password: String, current: @escaping () throws -> Bool) throws -> (result: Int32, hadWireAck: Bool) {
    guard !Thread.isMainThread else { throw IosSmbFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    let transferred = Darwin.dup(snapshot)
    guard transferred >= 0 else { try? journal.markIssue(job, code: 2); throw IosSmbFailure(code: "snapshot_io_failed") }
    let owner = IosSmbReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SmbReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSmbReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      return smbSessionPublish(handle, buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, transferred, callback, context)
    } }
    return (result, owner.hadWireAck)
  }
  static func runSession(handle: UInt64, journal: IosSmbJournal, job: IosSmbUpload, snapshot: Int32,
    password: String, current: @escaping () throws -> Bool, completed: (() throws -> Bool)? = nil,
    alreadyInserted: Bool = false, allowPreAckRetry: Bool = false) throws -> Bool {
    guard !Thread.isMainThread else { throw IosSmbFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    if !alreadyInserted { try journal.insert(job) }
    let transferred = Darwin.dup(snapshot)
    guard transferred >= 0 else { try? journal.markIssue(job, code: 2); throw IosSmbFailure(code: "snapshot_io_failed") }
    let owner = IosSmbReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SmbReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSmbReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      return smbSessionPublish(handle, buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, transferred, callback, context)
    } }
    if result != 0 {
      if allowPreAckRetry && !owner.hadWireAck && result == 3 { return true }
      try? journal.markIssue(job, code: result)
      throw IosSmbFailure(code: "native_" + String(result))
    }
    do { try journal.complete(job, current: completed ?? current) }
    catch { try? journal.markIssue(job, code: 4); throw error }
    return false
  }
  static func request(job: IosSmbUpload, password: String) throws -> Data {
    try job.validate()
    guard password.utf8.count <= 4096, !password.utf8.contains(0),
      let hash = Data(base64Encoded: job.sha256.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + "="),
      hash.count == 32 else { throw IosSmbFailure(code: "invalid_request") }
    let path = job.target.root.isEmpty ? job.relativePath : job.target.root + "/" + job.relativePath
    let request: [String: Any] = ["address": job.target.address, "port": job.target.port, "share": job.target.share,
      "username": job.target.username, "password": password, "domain": job.target.domain,
      "operationId": job.id, "finalPath": path, "size": String(job.size), "sha256": hash.map { Int($0) }, "responseTimeoutMs": 5000]
    return try JSONSerialization.data(withJSONObject: request)
  }
  private static func execute(journal: IosSmbJournal, job: IosSmbUpload, snapshot: Int32, password: String,
    socket: Int32?, current: @escaping () throws -> Bool, completed: @escaping () throws -> Bool) throws {
    var ownedSocket = socket
    defer { if let fd = ownedSocket, fd >= 0 { Darwin.close(fd) } }
    if let socket, socket < 0 || socket == snapshot { throw IosSmbFailure(code: "invalid_request") }
    guard !Thread.isMainThread else { throw IosSmbFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    try journal.insert(job)
    let transferred = Darwin.dup(snapshot)
    guard transferred >= 0 else { try? journal.markIssue(job, code: 2); throw IosSmbFailure(code: "snapshot_io_failed") }
    let owner = IosSmbReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SmbReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSmbReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      if let socket {
        ownedSocket = nil
        return smbPublishBound(buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, transferred, socket, callback, context)
      }
      return smbPublish(buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, transferred, callback, context)
    } }
    guard result == 0 else {
      try? journal.markIssue(job, code: result)
      throw IosSmbFailure(code: "native_" + String(result))
    }
    do { try journal.complete(job, current: completed) }
    catch { try? journal.markIssue(job, code: 4); throw error }
  }
}
#endif
