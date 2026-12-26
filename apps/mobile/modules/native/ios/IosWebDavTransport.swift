import Foundation

final class IosWebDavTransport: IosBackupTransport {
  private static let omitIfNoneMatchLock = NSLock()
  private static var omitIfNoneMatchTargets = Set<String>()
  let profile: IosWebDavProfile
  let snapshots: IosFilesSnapshot
  let check: () throws -> Void
  private var directories = Set<String>()
  private let targetKey: String
  private var omitIfNoneMatch: Bool
  init(profile: IosWebDavProfile, snapshots: IosFilesSnapshot, check: @escaping () throws -> Void) {
    self.profile = profile; self.snapshots = snapshots; self.check = check
    let key = (try? profile.targetId()) ?? ""
    self.targetKey = key
    Self.omitIfNoneMatchLock.lock()
    self.omitIfNoneMatch = !key.isEmpty && Self.omitIfNoneMatchTargets.contains(key)
    Self.omitIfNoneMatchLock.unlock()
  }
  func inspect(_ path: String, _ job: IosWebDavUpload) throws -> String {
    let reply = try IosWebDavClient.send(profile: profile, path: path, method: "GET", size: job.size, check: check)
    if reply.status == 404 { return "missing" }
    try IosWebDavClient.require(reply, [200])
    return reply.sha256 == job.sha256 && reply.size == job.size ? "match" : "mismatch"
  }
  func upload(_ path: String, _ job: IosWebDavUpload) throws {
    guard snapshots.isWebDav else { throw IosWebDavFailure.code("snapshot_unavailable") }
    let target = try snapshots.uploadTarget(job.snapshot, sha256: job.sha256, size: job.size, check: check)
    let file = target.url
    try prepareParents(path)
    if omitIfNoneMatch {
      let reply = try IosWebDavClient.send(profile: profile, path: path, method: "PUT",
        headers: ["Content-Type": "application/octet-stream"], upload: file, check: check)
      try IosWebDavClient.require(reply, [201])
    } else {
      let reply = try IosWebDavClient.send(profile: profile, path: path, method: "PUT",
        headers: ["If-None-Match": "*", "Content-Type": "application/octet-stream"], upload: file, check: check)
      if reply.status == 412, try inspect(path, job) == "missing" {
        let retry = try IosWebDavClient.send(profile: profile, path: path, method: "PUT",
          headers: ["Content-Type": "application/octet-stream"], upload: file, check: check)
        try IosWebDavClient.require(retry, [201])
        omitIfNoneMatch = true
        if !targetKey.isEmpty {
          Self.omitIfNoneMatchLock.lock()
          Self.omitIfNoneMatchTargets.insert(targetKey)
          Self.omitIfNoneMatchLock.unlock()
        }
      } else {
        try IosWebDavClient.require(reply, [201])
      }
    }
  }
  func move(_ from: String, _ to: String) throws {
    let destination = try profile.url(to).absoluteString
    let reply = try IosWebDavClient.send(profile: profile, path: from, method: "MOVE",
      headers: ["Destination": destination, "Overwrite": "F"], check: check)
    try IosWebDavClient.require(reply, [201])
  }
  func download(_ path: String, _ job: IosWebDavUpload, receive: @escaping (Data) throws -> Void) throws -> IosWebDavReply {
    let reply = try IosWebDavClient.send(profile: profile, path: path, method: "GET", size: job.size, receive: receive, check: check)
    try IosWebDavClient.require(reply, [200])
    return reply
  }
  // 29/3: PROPFIND Depth 1, at most 4 MiB of multistatus XML.
  func list(_ folder: String) throws -> [IosRemoteChild] {
    let url = try profile.url(folder).appendingPathComponent("", isDirectory: true)
    var request = URLRequest(url: url)
    request.httpMethod = "PROPFIND"
    request.setValue(profile.authorization, forHTTPHeaderField: "Authorization")
    request.setValue("1", forHTTPHeaderField: "Depth")
    request.setValue("application/xml; charset=utf-8", forHTTPHeaderField: "Content-Type")
    var body = Data()
    let reply = try IosWebDavClient.exchange(request, mutation: false, data: Data(IosWebDavListing.request.utf8), size: 4 << 20,
      multistatus: true, receive: { body.append($0) }, check: check)
    if reply.status == 404 { return [] }
    try IosWebDavClient.require(reply, [207])
    return try IosWebDavListing.children(body, of: url)
  }
  private func prepareParents(_ path: String) throws {
    // MKCOL is create-only. A 405 never authorizes replacing an existing resource.
    let parts = profile.targetPath.split(separator: "/").map(String.init) + path.split(separator: "/").dropLast().map(String.init)
    guard !parts.isEmpty else { return }
    for index in 1...parts.count {
      try check()
      let prefix = parts.prefix(index).joined(separator: "/")
      if directories.contains(prefix) { continue }
      let collection = IosWebDavProfile(revision: profile.revision, endpoint: profile.endpoint,
        targetPath: prefix, username: profile.username, password: profile.password)
      let reply = try IosWebDavClient.send(profile: collection, path: "", method: "MKCOL", check: check)
      try IosWebDavClient.require(reply, [201, 405]); directories.insert(prefix)
    }
  }
}
