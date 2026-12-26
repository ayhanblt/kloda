#if KLODA_SFTP_NATIVE
import Foundation
import Darwin

private typealias SftpReceiptCallback = @convention(c) (UnsafeMutableRawPointer?, Int32, UInt64) -> Int32
@_silgen_name("kloda_sftp_publish_bound")
private func sftpPublishBound(_ json: UnsafePointer<UInt8>, _ length: Int, _ snapshot: Int32, _ socket: Int32,
  _ callback: SftpReceiptCallback?, _ context: UnsafeMutableRawPointer?) -> Int32
@_silgen_name("kloda_sftp_session_open")
private func sftpSessionOpen(_ json: UnsafePointer<UInt8>, _ length: Int, _ socket: Int32,
  _ callback: SftpReceiptCallback?, _ context: UnsafeMutableRawPointer?, _ outHandle: UnsafeMutablePointer<UInt64>) -> Int32
@_silgen_name("kloda_sftp_session_publish")
private func sftpSessionPublish(_ handle: UInt64, _ json: UnsafePointer<UInt8>, _ length: Int, _ snapshot: Int32,
  _ callback: SftpReceiptCallback?, _ context: UnsafeMutableRawPointer?) -> Int32
@_silgen_name("kloda_sftp_session_close")
private func sftpSessionClose(_ handle: UInt64) -> Int32
@_silgen_name("kloda_sftp_probe_fingerprint")
private func sftpProbeFingerprint(_ address: UnsafePointer<UInt8>, _ addressLen: Int, _ port: UInt16,
  _ socket: Int32, _ outBuf: UnsafeMutablePointer<UInt8>, _ outCap: Int, _ outLen: UnsafeMutablePointer<Int>) -> Int32

private final class IosSftpReceiptOwner {
  let journal: IosSftpJournal
  let job: IosSftpUpload
  let startGen: UInt64
  let current: () throws -> Bool
  var hadWireAck = false
  init(journal: IosSftpJournal, job: IosSftpUpload, startGen: UInt64, current: @escaping () throws -> Bool) {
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

enum IosSftpPublication {
  static func runBound(journal: IosSftpJournal, job: IosSftpUpload, snapshot: Int32, password: String,
    socket: Int32, current: @escaping () throws -> Bool, completed: (() throws -> Bool)? = nil) throws {
    try execute(journal: journal, job: job, snapshot: snapshot, password: password, socket: socket, current: current, completed: completed ?? current)
  }
  static func openSession(journal: IosSftpJournal, job: IosSftpUpload, password: String,
    socket: Int32, current: @escaping () throws -> Bool) throws -> UInt64 {
    var ownedSocket: Int32? = socket
    defer { if let fd = ownedSocket, fd >= 0 { Darwin.close(fd) } }
    guard socket >= 0 else { throw IosSftpFailure(code: "invalid_request") }
    guard !Thread.isMainThread else { throw IosSftpFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    let owner = IosSftpReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    var handle: UInt64 = 0
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SftpReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSftpReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      ownedSocket = nil
      return sftpSessionOpen(buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, socket, callback, context, &handle)
    } }
    guard result == 0, handle > 0 else { throw IosSftpFailure(code: "native_" + String(result == 0 ? 8 : result)) }
    return handle
  }
  static func closeSession(_ handle: UInt64) {
    if handle > 0 { _ = sftpSessionClose(handle) }
  }
  static func transferSession(handle: UInt64, journal: IosSftpJournal, job: IosSftpUpload, snapshot: Int32,
    password: String, current: @escaping () throws -> Bool) throws -> (result: Int32, hadWireAck: Bool) {
    guard !Thread.isMainThread else { throw IosSftpFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    let transferred = Darwin.dup(snapshot)
    guard transferred >= 0 else { try? journal.markIssue(job, code: 2); throw IosSftpFailure(code: "snapshot_io_failed") }
    let owner = IosSftpReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SftpReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSftpReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      return sftpSessionPublish(handle, buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, transferred, callback, context)
    } }
    return (result, owner.hadWireAck)
  }
  static func runSession(handle: UInt64, journal: IosSftpJournal, job: IosSftpUpload, snapshot: Int32,
    password: String, current: @escaping () throws -> Bool, completed: (() throws -> Bool)? = nil,
    alreadyInserted: Bool = false, allowPreAckRetry: Bool = false) throws -> Bool {
    guard !Thread.isMainThread else { throw IosSftpFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    if !alreadyInserted { try journal.insert(job) }
    let transferred = Darwin.dup(snapshot)
    guard transferred >= 0 else { try? journal.markIssue(job, code: 2); throw IosSftpFailure(code: "snapshot_io_failed") }
    let owner = IosSftpReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SftpReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSftpReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      return sftpSessionPublish(handle, buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, transferred, callback, context)
    } }
    if result != 0 {
      if allowPreAckRetry && !owner.hadWireAck && result == 8 { return true }
      try? journal.markIssue(job, code: result)
      throw IosSftpFailure(code: "native_" + String(result))
    }
    do { try journal.complete(job, current: completed ?? current) }
    catch { try? journal.markIssue(job, code: 4); throw error }
    return false
  }
  static func request(job: IosSftpUpload, password: String) throws -> Data {
    try job.validate()
    guard password.utf8.count <= 4096, !password.utf8.contains(0),
      let hash = Data(base64Encoded: job.sha256.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/") + "="),
      hash.count == 32 else { throw IosSftpFailure(code: "invalid_request") }
    let request: [String: Any] = ["address": job.target.address, "port": job.target.port, "fingerprint": job.target.fingerprint,
      "root": job.target.root, "username": job.target.username, "password": password,
      "operationId": job.id, "finalPath": job.relativePath, "size": String(job.size), "sha256": hash.map { Int($0) }, "responseTimeoutMs": 5000]
    return try JSONSerialization.data(withJSONObject: request)
  }
  private static func execute(journal: IosSftpJournal, job: IosSftpUpload, snapshot: Int32, password: String,
    socket: Int32, current: @escaping () throws -> Bool, completed: @escaping () throws -> Bool) throws {
    var ownedSocket: Int32? = socket
    defer { if let fd = ownedSocket, fd >= 0 { Darwin.close(fd) } }
    if socket < 0 || socket == snapshot { throw IosSftpFailure(code: "invalid_request") }
    guard !Thread.isMainThread else { throw IosSftpFailure(code: "worker_required") }
    let data = try request(job: job, password: password)
    let startGen = journal.mutationGeneration()
    try journal.insert(job)
    let transferred = Darwin.dup(snapshot)
    guard transferred >= 0 else { try? journal.markIssue(job, code: 2); throw IosSftpFailure(code: "snapshot_io_failed") }
    let owner = IosSftpReceiptOwner(journal: journal, job: job, startGen: startGen, current: current)
    let context = Unmanaged.passUnretained(owner).toOpaque()
    let result = withExtendedLifetime(owner) { data.withUnsafeBytes { buffer in
      let callback: SftpReceiptCallback = { context, event, bytes in
        guard let context else { return 1 }
        return Unmanaged<IosSftpReceiptOwner>.fromOpaque(context).takeUnretainedValue().callback(event: event, bytes: bytes)
      }
      ownedSocket = nil
      return sftpPublishBound(buffer.bindMemory(to: UInt8.self).baseAddress!, data.count, transferred, socket, callback, context)
    } }
    guard result == 0 else {
      try? journal.markIssue(job, code: result)
      throw IosSftpFailure(code: "native_" + String(result))
    }
    do { try journal.complete(job, current: completed) }
    catch { try? journal.markIssue(job, code: 4); throw error }
  }
  static func probeFingerprint(address: String, port: Int, socket: Int32) throws -> String {
    guard socket >= 0, (1...65535).contains(port) else {
      if socket >= 0 { Darwin.close(socket) }
      throw IosSftpFailure(code: "invalid_request")
    }
    guard !Thread.isMainThread else { Darwin.close(socket); throw IosSftpFailure(code: "worker_required") }
    let addrBytes = Array(address.utf8)
    var outBuf = [UInt8](repeating: 0, count: 128)
    var outLen = 0
    let result = addrBytes.withUnsafeBufferPointer { addrPtr in
      outBuf.withUnsafeMutableBufferPointer { bufPtr in
        sftpProbeFingerprint(addrPtr.baseAddress!, addrBytes.count, UInt16(port), socket, bufPtr.baseAddress!, bufPtr.count, &outLen)
      }
    }
    guard result == 0 else {
      throw IosSftpFailure(code: result == 8 || result == 2 ? "lan_unavailable" : "native_" + String(result))
    }
    guard let fp = String(bytes: outBuf.prefix(outLen), encoding: .utf8), !fp.isEmpty else {
      throw IosSftpFailure(code: "native_6")
    }
    return fp
  }
}
#endif
