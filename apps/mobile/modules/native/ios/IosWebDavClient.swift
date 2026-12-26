import Foundation
import CryptoKit

struct IosWebDavReply {
  let status: Int
  let size: Int64
  let sha256: String
  // Bounded (64 KiB) body of an error reply, or of a reply the caller asked to collect (JSON APIs).
  var body = Data()
  var location: String? = nil
}

// Reusable ephemeral URLSession client with HTTP keep-alive and task-scoped delegate routing.
// SessionDelegate holds no strong reference back to IosWebDavClient so deinit always invalidates the session.
final class IosWebDavClient: @unchecked Sendable {
  private final class RequestState {
    let condition = NSCondition()
    var finished = false
    let mutation: Bool
    let readsBody: Bool
    var collect: Bool
    let multistatus: Bool
    var body = Data()
    var mutationAcknowledged = false
    var failure: Error?
    var status = 0
    var location: String? = nil
    var received: Int64 = 0
    var drained: Int64 = 0
    var maximum: Int64
    var digest = SHA256()
    var sink: ((Data) throws -> Void)?

    init(mutation: Bool, readsBody: Bool, collect: Bool, multistatus: Bool, maximum: Int64, sink: ((Data) throws -> Void)?) {
      self.mutation = mutation
      self.readsBody = readsBody
      self.collect = collect
      self.multistatus = multistatus
      self.maximum = maximum
      self.sink = sink
    }
  }

  private final class SessionDelegate: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var states: [Int: (task: URLSessionTask, state: RequestState)] = [:]

    func register(task: URLSessionTask, state: RequestState) {
      lock.lock()
      states[task.taskIdentifier] = (task: task, state: state)
      lock.unlock()
    }

    func unregister(taskId: Int) {
      lock.lock()
      let entry = states.removeValue(forKey: taskId)
      lock.unlock()
      if let state = entry?.state {
        state.condition.lock()
        state.sink = nil
        state.condition.unlock()
      }
    }

    private func lookup(_ taskId: Int) -> RequestState? {
      lock.lock()
      let state = states[taskId]?.state
      lock.unlock()
      return state
    }

    func cancelAll() {
      lock.lock()
      let current = Array(states.values)
      states.removeAll()
      lock.unlock()
      for entry in current {
        entry.state.condition.lock()
        if !entry.state.mutationAcknowledged && entry.state.failure == nil {
          entry.state.failure = IosWebDavFailure.code("cancelled")
        }
        entry.state.finished = true
        entry.state.sink = nil
        entry.state.condition.broadcast()
        entry.state.condition.unlock()
        entry.task.cancel()
      }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
      completionHandler: @escaping (URLRequest?) -> Void) {
      completionHandler(nil)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask,
      didReceive challenge: URLAuthenticationChallenge,
      completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
      if challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust {
        completionHandler(.performDefaultHandling, nil)
        return
      }
      if let state = lookup(task.taskIdentifier) {
        state.condition.lock()
        state.failure = IosWebDavFailure.code("webdav_auth")
        state.condition.unlock()
      }
      completionHandler(.cancelAuthenticationChallenge, nil)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
      completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
      guard let state = lookup(dataTask.taskIdentifier) else {
        completionHandler(.cancel)
        return
      }
      state.condition.lock()
      let http = response as? HTTPURLResponse
      state.status = http?.statusCode ?? 0
      if [301, 302, 303, 307, 308].contains(state.status) {
        state.location = http?.value(forHTTPHeaderField: "Location")
      }
      // A received mutation status is its ACK. Diagnostic-body cancellation or loss cannot erase it.
      if state.mutation, state.status != 0 {
        state.mutationAcknowledged = true
      }
      if !state.readsBody, state.mutationAcknowledged {
        let expected = http?.expectedContentLength ?? 0
        if expected > 65536 {
          state.finished = true
          state.condition.broadcast()
          state.condition.unlock()
          completionHandler(.cancel)
          return
        }
        // Drain small bodies so URLSession can return the TCP+TLS socket to the keep-alive pool.
        state.condition.unlock()
        completionHandler(.allow)
        return
      }
      if state.status != 200 && !(state.multistatus && state.status == 207) {
        state.maximum = 65536
        state.sink = nil
        state.collect = true
      }
      state.condition.unlock()
      completionHandler(.allow)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
      guard let state = lookup(dataTask.taskIdentifier) else {
        dataTask.cancel()
        return
      }
      state.condition.lock()
      defer { state.condition.unlock() }
      guard !state.finished, state.failure == nil else { return }
      if !state.readsBody && state.mutationAcknowledged {
        state.drained += Int64(data.count)
        if state.drained > 65536 {
          state.finished = true
          state.condition.broadcast()
          dataTask.cancel()
        }
        return
      }
      do {
        guard Int64(data.count) <= state.maximum - state.received else {
          throw IosWebDavFailure.code("review_required")
        }
        try state.sink?(data)
        state.received += Int64(data.count)
        state.digest.update(data: data)
        if state.collect { state.body.append(data) }
      } catch {
        // A mutation's ACK stands; its oversized diagnostic body is simply dropped.
        if state.mutationAcknowledged {
          state.body = Data()
          state.finished = true
          state.condition.broadcast()
        } else {
          state.failure = error
        }
        dataTask.cancel()
      }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
      lock.lock()
      let entry = states.removeValue(forKey: task.taskIdentifier)
      lock.unlock()
      guard let state = entry?.state else { return }
      state.condition.lock()
      if !state.mutationAcknowledged, state.failure == nil, let error {
        state.failure = IosWebDavClient.failure(error)
      }
      state.sink = nil
      state.finished = true
      state.condition.broadcast()
      state.condition.unlock()
    }
  }

  private let sessionLock = NSLock()
  private var cancelled = false
  private var session: URLSession?
  private var delegate: SessionDelegate?
  private var sessionAllowsCellular: Bool?

  init() {}
  deinit { close() }

  func cancel() {
    sessionLock.lock()
    cancelled = true
    let oldSession = session
    let oldDelegate = delegate
    session = nil
    delegate = nil
    sessionAllowsCellular = nil
    sessionLock.unlock()
    oldDelegate?.cancelAll()
    oldSession?.invalidateAndCancel()
  }

  func close() {
    sessionLock.lock()
    let oldSession = session
    session = nil
    delegate = nil
    sessionAllowsCellular = nil
    sessionLock.unlock()
    oldSession?.finishTasksAndInvalidate()
  }

  private func acquireSession() throws -> (URLSession, SessionDelegate) {
    let allowCellular = UserDefaults.standard.bool(forKey: "kloda.sync.allowCellularBackup")
    var retired: URLSession?
    sessionLock.lock()
    if cancelled {
      sessionLock.unlock()
      throw IosWebDavFailure.code("cancelled")
    }
    if let existingSession = session, let existingDelegate = delegate, sessionAllowsCellular == allowCellular {
      sessionLock.unlock()
      return (existingSession, existingDelegate)
    }
    retired = session
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.urlCache = nil
    config.allowsCellularAccess = allowCellular
    config.httpMaximumConnectionsPerHost = 4
    config.timeoutIntervalForRequest = 60
    let queue = OperationQueue()
    queue.maxConcurrentOperationCount = 1
    queue.qualityOfService = .utility
    let newDelegate = SessionDelegate()
    let newSession = URLSession(configuration: config, delegate: newDelegate, delegateQueue: queue)
    session = newSession
    delegate = newDelegate
    sessionAllowsCellular = allowCellular
    sessionLock.unlock()
    retired?.finishTasksAndInvalidate()
    return (newSession, newDelegate)
  }

  func send(profile: IosWebDavProfile, path: String, method: String, headers: [String: String] = [:],
    upload: URL? = nil, size: Int64 = 65536, receive: ((Data) throws -> Void)? = nil,
    check: () throws -> Void) throws -> IosWebDavReply {
    try check()
    let target = try profile.url(path)
    var request = URLRequest(url: method == "MKCOL" ? target.appendingPathComponent("", isDirectory: true) : target)
    request.httpMethod = method
    request.setValue(profile.authorization, forHTTPHeaderField: "Authorization")
    for (key, value) in headers { request.setValue(value, forHTTPHeaderField: key) }
    return try perform(request, mutation: method != "GET", readsBody: method == "GET", collect: false,
      upload: upload, data: nil, size: size, receive: receive, check: check)
  }

  // REST APIs (Dropbox, OneDrive, Yandex): the body is always read. A mutation's received status stays its ACK even if
  // the body is lost; a read's interrupted body is a failure. `collect` keeps a 200 body (at most `size`, bounded to 64 KiB).
  // `multistatus`: a 207 body (WebDAV PROPFIND, 29/3) goes to `receive` like a 200 one.
  func exchange(_ request: URLRequest, mutation: Bool, upload: URL? = nil, data: Data? = nil, size: Int64 = 65536,
    collect: Bool = false, multistatus: Bool = false, receive: ((Data) throws -> Void)? = nil,
    check: () throws -> Void) throws -> IosWebDavReply {
    try check()
    guard !collect || size <= 65536 else { throw IosWebDavFailure.code("invalid_request") }
    return try perform(request, mutation: mutation, readsBody: true, collect: collect,
      upload: upload, data: data, size: size, receive: receive, check: check, multistatus: multistatus)
  }

  private func perform(_ original: URLRequest, mutation: Bool, readsBody: Bool, collect: Bool, upload: URL?, data: Data?,
    size: Int64, receive: ((Data) throws -> Void)?, check: () throws -> Void, multistatus: Bool = false) throws -> IosWebDavReply {
    guard size >= 0, upload == nil || data == nil else { throw IosWebDavFailure.code("invalid_request") }
    let (activeSession, activeDelegate) = try acquireSession()
    var request = original
    request.cachePolicy = .reloadIgnoringLocalCacheData
    request.httpShouldHandleCookies = false
    let state = RequestState(mutation: mutation, readsBody: readsBody, collect: collect, multistatus: multistatus,
      maximum: size, sink: receive)
    let operation = upload.map { activeSession.uploadTask(with: request, fromFile: $0) }
      ?? data.map { activeSession.uploadTask(with: request, from: $0) }
      ?? activeSession.dataTask(with: request)
    activeDelegate.register(task: operation, state: state)
    defer { activeDelegate.unregister(taskId: operation.taskIdentifier) }
    operation.resume()

    var cancelAfterLoop = false
    state.condition.lock()
    while !state.finished {
      _ = state.condition.wait(until: Date(timeIntervalSinceNow: 0.5))
      if !state.finished {
        if state.mutationAcknowledged && !state.readsBody {
          state.finished = true
          cancelAfterLoop = true
          break
        }
        state.condition.unlock()
        do {
          try check()
        } catch {
          operation.cancel()
          throw error
        }
        state.condition.lock()
      }
    }
    let error = state.failure
    let reply = IosWebDavReply(status: state.status, size: state.received,
      sha256: Self.encode(Data(state.digest.finalize())), body: state.body, location: state.location)
    state.condition.unlock()
    if cancelAfterLoop { operation.cancel() }
    if let error { throw error }
    // The caller persists a received mutation ACK before testing a newly changed context.
    return reply
  }

  static func encode(_ data: Data) -> String {
    data.base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
  static func failure(_ error: Error) -> Error {
    if error is IosWebDavFailure { return error }
    if (error as NSError).domain == NSURLErrorDomain, (error as NSError).code == NSURLErrorDataNotAllowed { return IosWebDavFailure.code("wifi_required") }
    return IosWebDavFailure.code("connection_unavailable")
  }
  static func require(_ reply: IosWebDavReply, _ codes: Set<Int>) throws {
    if codes.contains(reply.status) { return }
    let code = [401, 403].contains(reply.status) ? "webdav_auth" : reply.status == 507 ? "disk_full"
      : reply.status == 412 ? "conflict" : "webdav_response"
    throw IosWebDavFailure.code(code)
  }
}
