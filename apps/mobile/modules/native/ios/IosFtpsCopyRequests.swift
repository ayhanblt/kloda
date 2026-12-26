#if KLODA_FTPS_NATIVE
import Foundation
import SQLite3

// A repeated foreground request observes its original result; it never invents a second copy.
final class IosFtpsCopyRequests {
  let journal: IosFtpsJournal
  init(journal: IosFtpsJournal) throws {
    self.journal = journal
    try journal.database.execute("CREATE TABLE IF NOT EXISTS ftps_copy_request(request TEXT PRIMARY KEY,original TEXT NOT NULL,job TEXT NOT NULL UNIQUE)")
    try journal.database.execute("CREATE TRIGGER IF NOT EXISTS immutable_ftps_copy_request BEFORE UPDATE ON ftps_copy_request BEGIN SELECT RAISE(ABORT,'binding'); END")
    try journal.database.execute("CREATE TRIGGER IF NOT EXISTS retain_ftps_copy_request BEFORE DELETE ON ftps_copy_request BEGIN SELECT RAISE(ABORT,'retained'); END")
  }
  func result(request: UUID, original: String, target: IosFtpsTarget) throws -> IosFtpsUpload? {
    try journal.database.statement("SELECT original,job FROM ftps_copy_request WHERE request=?", values: [request.uuidString.lowercased()]) { row in
      let step = sqlite3_step(row)
      if step == SQLITE_DONE { return nil }
      guard step == SQLITE_ROW, let old = sqlite3_column_text(row, 0), String(cString: old) == original,
        let id = sqlite3_column_text(row, 1) else { throw IosFtpsFailure(code: "binding_changed") }
      // Missing/incomplete publication after interruption remains review, including before insert.
      do { return try journal.ownReceipt(id: String(cString: id), target: target) }
      catch { throw IosFtpsFailure(code: "review_required", jobId: String(cString: id)) }
    }
  }
  func reserve(request: UUID, original: String, job: IosFtpsUpload) throws {
    try job.validate()
    let old = try journal.reviewJob(id: original, target: job.target)
    guard try job.installation == journal.installation(), try job.context == journal.context(), old.kind == "file", job.kind == "file",
      old.source == job.source, old.reference == job.reference else { throw IosFtpsFailure(code: "binding_changed") }
    try journal.database.execute("INSERT INTO ftps_copy_request VALUES(?,?,?)", values: [request.uuidString.lowercased(), original, job.id])
  }
  static func path(_ path: String, hash: String, id: String) throws -> String {
    do {
      return try IosSyncEngineClient.conflictCopyPath(
        relativePath: path, sha256: hash, nonce8: String(id.lowercased().prefix(8))
      )
    } catch {
      if let code = IosSyncEngineClient.extractErrorCode(error) { throw IosFtpsFailure(code: code) }
      throw error
    }
  }
}

#endif
