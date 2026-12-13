import Foundation

// Native mirror of homeStatus (src/pages/home/model/home-status.ts) for the Live Activity; keep both in step.
// The only intended difference: a user pause or paused run is shown as "paused" (the lock-screen design state)
// where the home screen says "waiting". A paused manual WebDAV run stays "waiting": only the app can start it again,
// so the lock screen offers Open, not Resume.
enum IosLiveActivityStatus {
  private static func isBlockingError(_ code: String?) -> Bool {
    guard let code, !code.isEmpty else { return false }
    return code != "automatic_unavailable"
  }

  private static func runProgress(_ run: [String: Any]?) -> (progress: (Int64, Int64)?, operations: Bool) {
    guard let run else { return (nil, false) }
    if let done = (run["completedBytes"] as? String).flatMap(Int64.init),
      let total = (run["totalBytes"] as? String).flatMap(Int64.init),
      total > 0, done >= 0, done <= total {
      return ((done, total), false)
    }
    if let counts = run["counts"] as? [String: String],
      let done = counts["completedOperations"].flatMap(Int64.init),
      let total = counts["operations"].flatMap(Int64.init),
      total > 0, done >= 0, done <= total {
      return ((done, total), true)
    }
    return (nil, false)
  }

  private static func runFinished(_ run: [String: Any]?) -> Bool {
    guard run?["state"] as? String == "finished", run?["errorCode"] == nil else { return false }
    let counts = run?["counts"] as? [String: String]
    return (counts?["operations"].flatMap(Int64.init) ?? 0) > 0 && counts?["completedOperations"] == counts?["operations"]
  }

  static func state(pc: Bool, queue: [String: Any], webdav: [String: Any], others: [[String: Any]] = []) -> KlodaBackupState? {
    let dav = webdav["enabled"] as? Bool == true
    let enabledOthers = others.filter { $0["enabled"] as? Bool == true }
    var targets = (pc ? ["pc"] : []) + (dav ? ["webdav"] : [])
    for other in enabledOthers {
      if let kind = other["kind"] as? String, !kind.isEmpty, !targets.contains(kind) {
        targets.append(kind)
      }
    }
    let files = pc ? queue : [:], remote = dav ? webdav : [:]
    let filesRun = files["run"] as? [String: Any], automaticRun = files["automaticRun"] as? [String: Any]
    let remoteRun = remote["run"] as? [String: Any]
    let jobs = files["jobs"] as? [[String: Any]] ?? []
    func phase(_ value: String, _ progress: (Int64, Int64)? = nil, operations: Bool = false) -> KlodaBackupState {
      var state = KlodaBackupState(phase: value, targets: targets)
      if let (done, total) = progress, total > 0, done >= 0, done <= total {
        state.percent = Int(done * 100 / total)
        if operations { state.completed = done; state.total = total }
      }
      return state
    }
    if filesRun?["state"] as? String == "needs_attention" || remoteRun?["state"] as? String == "needs_attention"
      || jobs.contains(where: { ["blocked", "owner_deleted"].contains($0["state"] as? String) })
      || enabledOthers.contains(where: { ($0["run"] as? [String: Any])?["state"] as? String == "needs_attention" }) {
      return phase("attention")
    }
    let otherRunning = enabledOthers.first { $0["running"] as? Bool == true || ($0["run"] as? [String: Any])?["state"] as? String == "running" }
    if files["running"] as? Bool == true || remote["running"] as? Bool == true || otherRunning != nil {
      if remote["running"] as? Bool == true {
        let info = runProgress(remoteRun)
        return phase("syncing", info.progress, operations: info.operations)
      }
      if files["running"] as? Bool == true {
        if let done = (files["photoCompletedCount"] as? NSNumber)?.int64Value,
          let total = (files["photoTotalCount"] as? NSNumber)?.int64Value,
          total > 0, done >= 0, done <= total {
          return phase("syncing", (done, total), operations: true)
        }
        if let done = (files["acknowledgedBytes"] as? String).flatMap(Int64.init),
          let total = (files["totalBytes"] as? String).flatMap(Int64.init),
          total > 0, done >= 0, done <= total {
          return phase("syncing", (done, total))
        }
        let sizes = jobs.map { (Int64($0["acknowledgedBytes"] as? String ?? ""), Int64($0["totalBytes"] as? String ?? "")) }
        let known = files["hasMore"] as? Bool != true && !jobs.isEmpty && sizes.allSatisfy { $0.0 != nil && $0.1 != nil }
        return phase("syncing", known ? (sizes.reduce(0) { $0 + $1.0! }, sizes.reduce(0) { $0 + $1.1! }) : nil)
      }
      if let otherRunning {
        let info = runProgress(otherRunning["run"] as? [String: Any])
        return phase("syncing", info.progress, operations: info.operations)
      }
    }
    var hasError = [files["errorCode"] as? String, remote["errorCode"] as? String].contains(where: { $0 != nil })
      || isBlockingError(files["automaticError"] as? String)
      || isBlockingError(remote["automaticError"] as? String)
      || filesRun?["state"] as? String == "failed"
      || remoteRun?["state"] as? String == "exhausted"
    if !hasError {
      hasError = enabledOthers.contains { other in
        let run = other["run"] as? [String: Any]
        return (other["errorCode"] as? String) != nil
          || isBlockingError(other["automaticError"] as? String)
          || run?["state"] as? String == "exhausted"
      }
    }
    if hasError { return phase("error") }
    if targets.isEmpty { return nil }
    let otherPaused = enabledOthers.contains { other in
      let run = other["run"] as? [String: Any]
      return run?["state"] as? String == "paused" && run?["automatic"] as? Bool != false
    }
    if queue["automaticPaused"] as? Bool == true || filesRun?["state"] as? String == "paused"
      || automaticRun?["state"] as? String == "paused"
      || (remoteRun?["state"] as? String == "paused" && remoteRun?["automatic"] as? Bool != false)
      || otherPaused { return phase("paused") }
    let pcAllCompleted: Bool
    if let completedJobs = (files["completedJobs"] as? String).flatMap(Int64.init),
      let totalJobs = (files["totalJobs"] as? String).flatMap(Int64.init) {
      pcAllCompleted = totalJobs > 0 && completedJobs == totalJobs
    } else {
      pcAllCompleted = files["hasMore"] as? Bool != true && !jobs.isEmpty
        && jobs.allSatisfy { $0["state"] as? String == "completed" }
    }
    let pcDone = !pc || (filesRun?["state"] as? String == "finished" && pcAllCompleted)
    let davDone = !dav || runFinished(remoteRun)
    let othersDone = enabledOthers.allSatisfy { runFinished($0["run"] as? [String: Any]) }
    return phase(pcDone && davDone && othersDone ? "safe" : "waiting")
  }
}
