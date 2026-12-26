import Foundation
import Photos
import CryptoKit
import Darwin

final class IosPhotosRunner {
  static let diskFloorBytes: Int64 = 150_000_000
  let connection: IosFilesConnection
  let check: () throws -> Void
  private(set) var errorCode: String?
  private(set) var icloudPendingAssetIds: [String] = []
  private(set) var localCompletedCount: Int = 0
  private(set) var icloudSpaceSkippedCount: Int = 0
  private var visited = Set<String>()
  init(connection: IosFilesConnection, check: @escaping () throws -> Void) { self.connection = connection; self.check = check }

  func run(record: String, rebackup: String?, allowIcloud: Bool = false, allowedAssetIds: Set<String>? = nil, wifiCheck: (() -> Bool)? = nil, onProgress: ((Int, Int) -> Void)? = nil) throws {
    visited.removeAll(); errorCode = nil
    icloudPendingAssetIds = []; localCompletedCount = 0; icloudSpaceSkippedCount = 0
    let journal = try IosSyncJournal(), snapshots = try IosFilesSnapshot()
    let selections = try IosPhotosSource.currentSelections()
    let selected = try rebackup.map { id -> IosFilesJob in
      guard let value = try journal.fileJob(id: id), value.isPhotos,
        value.state == "owner_deleted", value.operationId != nil else {
        throw IosPairingFailure.native("invalid_request")
      }
      return value
    }
    enum AssetOutcome { case completed, icloudDeferred, failed }
    var seen = Set<String>(), found = false
    var retryAssets: [(PHAsset, IosPhotosSelection)] = []
    let handleAsset: (PHAsset, IosPhotosSelection, Bool) throws -> AssetOutcome = { asset, selection, isRetry in
      try self.check()
      if allowIcloud {
        if ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue {
          throw IosPairingFailure.native("thermal_throttled")
        }
        if let wifiCheck, !wifiCheck() {
          throw IosPairingFailure.native("wifi_required")
        }
        if let free = IosPhotosSource.availableDiskSpaceBytes(), free < Self.diskFloorBytes {
          throw IosPairingFailure.native("local_storage_full")
        }
      }
      do {
        try self.publish(asset, selection: selection, record: record, selected: selected, allowIcloud: allowIcloud, journal: journal, snapshots: snapshots)
        return .completed
      } catch {
        let code = IosFilesQueue.failure(error).code
        if code == "icloud_network_required" && !allowIcloud {
          self.icloudPendingAssetIds.append(asset.localIdentifier)
          return .icloudDeferred
        }
        if code == "local_storage_full" && allowIcloud {
          self.icloudSpaceSkippedCount += 1
          if let free = IosPhotosSource.availableDiskSpaceBytes(), free >= Self.diskFloorBytes {
            return .failed
          }
          self.errorCode = code
          throw error
        }
        if ["cancelled", "candidate_stale", "settings_changed", "storage_failure",
            "photo_permission_lost", "photo_limited_access", "wifi_required", "thermal_throttled",
            "lan_unavailable", "connection_closed", "remote_unavailable",
            "denied", "backup_permission_denied", "backup_unavailable", "backup_full", "backup_scope_changed"].contains(code) {
          self.errorCode = code
          throw error
        }
        if !isRetry && allowIcloud && ["source_unavailable", "outcome_unknown"].contains(code) {
          retryAssets.append((asset, selection))
          return .failed
        }
        self.errorCode = code
        return .failed
      }
    }
    var candidates: [(PHAsset, IosPhotosSelection)] = []
    let backupSince = IosBackupSince.current()
    for selection in selections {
      let assets: [PHAsset]
      do { assets = try IosPhotosSource.assets(selection: selection, sinceMs: rebackup == nil ? backupSince : nil) }
      catch {
        let code = IosFilesQueue.failure(error).code; errorCode = code
        if ["photo_permission_lost", "photo_limited_access"].contains(code) { throw error }
        continue
      }
      for asset in assets where seen.insert(asset.localIdentifier).inserted {
        try check()
        if let allowedAssetIds, !allowedAssetIds.contains(asset.localIdentifier) { continue }
        if let selected, !selected.reference.hasPrefix(IosFilesJob.photosReferencePrefix + asset.localIdentifier + ":") { continue }
        found = true
        candidates.append((asset, selection))
      }
    }
    var succeeded = 0
    let total = candidates.count
    var consecutiveIcloudFailures = 0
    if total > 0 { onProgress?(0, total) }
    for (asset, selection) in candidates {
      try check()
      switch try handleAsset(asset, selection, false) {
      case .completed:
        succeeded += 1
        consecutiveIcloudFailures = 0
        onProgress?(succeeded, total)
      case .icloudDeferred:
        break
      case .failed:
        if allowIcloud {
          consecutiveIcloudFailures += 1
          if succeeded == 0 && consecutiveIcloudFailures >= 3 {
            self.errorCode = "icloud_unavailable"
            throw IosPairingFailure.native("icloud_unavailable")
          }
        }
      }
    }
    if allowIcloud && !retryAssets.isEmpty {
      Thread.sleep(forTimeInterval: 1.5)
      for (asset, selection) in retryAssets {
        if try handleAsset(asset, selection, true) == .completed {
          succeeded += 1
          onProgress?(succeeded, total)
        }
      }
    }
    if rebackup == nil && !allowIcloud {
      for var job in try journal.filesJobs() where job.recordId == record && job.isPhotos
        && !["completed", "owner_deleted"].contains(job.state) && !visited.contains(job.id) {
        let activeSelection = selections.contains { $0.id == job.sourceId }
        let currentAsset = seen.contains { job.reference.hasPrefix(IosFilesJob.photosReferencePrefix + $0 + ":") }
        if backupSince != nil && activeSelection && !currentAsset { continue }
        let code = !activeSelection ? "settings_changed" : currentAsset ? "source_changed" : "source_unavailable"
        job.state = "paused"; job.errorCode = code; try journal.saveFileJob(job)
        errorCode = errorCode ?? code
      }
    }
    if selected != nil && !found { throw IosPairingFailure.native("source_unavailable") }
  }

  private func publish(_ asset: PHAsset, selection: IosPhotosSelection, record: String, selected: IosFilesJob?, allowIcloud: Bool,
    journal: IosSyncJournal, snapshots: IosFilesSnapshot) throws {
    let stamp = try IosPhotosSource.stamp(asset: asset)
    let stampSignature = try IosPhotosSource.stampSignature(stamp)
    let manifestRef = IosFilesJob.photosReferencePrefix + asset.localIdentifier + ":manifest"
    let device = try journal.photoIdentity("installation", "photos-v1")
    let assetId = try journal.photoIdentity("asset", asset.localIdentifier)
    let wire = try journal.photoIdentity("wire", assetId + ":manifest")
    if selected == nil {
      if var manifestJob = try journal.completedForUnchangedRevision(record: record, source: selection.id,
        reference: manifestRef, revision: stampSignature, size: nil, includeOwnerDeleted: true),
        manifestJob.wireSourceId == wire {
        if manifestJob.state == "owner_deleted" {
          visited.insert(manifestJob.id)
          return
        }
        var resourceJobs: [IosFilesJob] = []
        var anyResourceOwnerDeleted = false
        for res in stamp.resources {
          let resWire = try journal.photoIdentity("wire", assetId + ":resource-\(res.type)")
          let rows = try journal.readFileJobs(
            "SELECT * FROM files_job WHERE record_id=? AND wire_source_id=? AND state IN ('completed','owner_deleted') ORDER BY rowid DESC LIMIT 1",
            values: [record, resWire])
          guard let resJob = rows.first else { resourceJobs.removeAll(); break }
          if resJob.state == "owner_deleted" { anyResourceOwnerDeleted = true }
          resourceJobs.append(resJob)
        }
        if anyResourceOwnerDeleted {
          visited.insert(manifestJob.id)
          for r in resourceJobs { visited.insert(r.id) }
          return
        }
        if resourceJobs.count == stamp.resources.count, let opId = manifestJob.operationId {
          do {
            let ack = try IosFilesTransfer.ack(connection.send(["kind": "status", "id": opId], -1), job: manifestJob)
            guard ack.state == "completed" else { throw IosPairingFailure.native("outcome_unknown") }
          } catch IosPairingFailure.native(let code) where code == "owner_deleted" {
            manifestJob.state = "owner_deleted"; manifestJob.errorCode = code
            try journal.saveFileJob(manifestJob)
            visited.insert(manifestJob.id)
            return
          }
          for var resJob in resourceJobs {
            guard let resOpId = resJob.operationId else { throw IosPairingFailure.native("outcome_unknown") }
            do {
              let resAck = try IosFilesTransfer.ack(connection.send(["kind": "status", "id": resOpId], -1), job: resJob)
              guard resAck.state == "completed" else { throw IosPairingFailure.native("outcome_unknown") }
              visited.insert(resJob.id)
            } catch IosPairingFailure.native(let code) where code == "owner_deleted" {
              resJob.state = "owner_deleted"; resJob.errorCode = code
              try journal.saveFileJob(resJob)
              visited.insert(resJob.id)
              visited.insert(manifestJob.id)
              return
            }
          }
          visited.insert(manifestJob.id)
          localCompletedCount += 1
          return
        }
      }
    }
    let albums = try IosPhotosSource.albums(asset: asset).map { album in
      try IosPhotoAlbum(id: journal.photoIdentity("album", album.localIdentifier), name: album.title)
    }
    let exported = try IosPhotosSource.export(asset: asset, allowNetwork: allowIcloud, check: check, snapshots: snapshots)
    let freshlyExported = Set(exported.map(\.snapshot))
    defer {
      // A failed upload retains its immutable snapshot for status/resume after process restart.
      let retained = Set((try? journal.filesJobs())?.filter { !["completed", "owner_deleted"].contains($0.state) }.map(\.snapshot) ?? exported.map(\.snapshot))
      for resource in exported where !retained.contains(resource.snapshot) { try? snapshots.discard(resource.snapshot) }
    }
    let normalized = exported.map { IosPhotoResource(operationId: String(repeating: "A", count: 22), role: $0.role,
      name: $0.name, mimeType: $0.mimeType, sha256: $0.sha256, size: $0.size) }
    // Operation IDs are receipts, not source revisions; metadata-only changes retain media.
    let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    let signatureData = try encoder.encode(IosPhotoManifest(sourceDeviceId: device, assetId: assetId, revision: 1,
      resources: normalized, albums: albums, favorite: asset.isFavorite))
    let signature = IosFilesTransfer.encode(Data(SHA256.hash(data: signatureData)))
    let revision = try journal.photoRevision(asset: assetId, signature: signature)
    let reference = IosFilesJob.photosReferencePrefix + asset.localIdentifier + ":manifest"
    let prior = try journal.readFileJobs("SELECT * FROM files_job WHERE record_id=? AND wire_source_id=? AND revision=? ORDER BY rowid DESC", values: [record, wire, String(revision)])
    // Reconcile the sidecar first: deleting a selected version must not recreate its resources.
    var previous = prior.first(where: { $0.state == "completed" })
      ?? prior.first(where: { $0.state != "owner_deleted" && $0.sourceId == selection.id })
      ?? prior.first(where: { $0.state == "owner_deleted" })
    if var old = previous, old.state == "completed" {
      do { _ = try IosFilesTransfer.ack(connection.send(["kind": "status", "id": old.operationId!], -1), job: old) }
      catch IosPairingFailure.native(let code) {
        guard code == "owner_deleted" else { throw IosPairingFailure.native(code) }
        old.state = "owner_deleted"; old.errorCode = code; try journal.saveFileJob(old); previous = old
      }
    }
    if previous?.state == "owner_deleted" && selected == nil { return }
    if let selected {
      guard selected.revision == String(revision) else { throw IosPairingFailure.native("source_changed") }
      if selected.reference.hasSuffix(":manifest") {
        guard selected.wireSourceId == wire else { throw IosPairingFailure.native("source_changed") }
      } else {
        guard let resource = exported.first(where: {
          selected.reference == IosFilesJob.photosReferencePrefix + asset.localIdentifier + ":" + $0.role
            && selected.sha256 == $0.sha256 && selected.size == $0.size
        }), selected.wireSourceId == (try journal.photoIdentity("wire", assetId + ":" + resource.role)) else {
          throw IosPairingFailure.native("source_changed")
        }
      }
      do { _ = try IosFilesTransfer.ack(connection.send(["kind": "status", "id": selected.operationId!], -1), job: selected)
        throw IosPairingFailure.native("conflict")
      } catch IosPairingFailure.native(let code) { guard code == "owner_deleted" else { throw IosPairingFailure.native(code) } }
    }
    var resources: [IosPhotoResource] = []
    for resource in exported {
      let resourceWire = try journal.photoIdentity("wire", assetId + ":" + resource.role)
      let candidates = try journal.matchingFilesJobs(record: record, wireSource: resourceWire, hash: resource.sha256, size: resource.size)
      var job = candidates.first(where: { $0.state == "completed" })
        ?? candidates.first(where: { $0.state != "owner_deleted" && $0.sourceId == selection.id })
        ?? candidates.first(where: { $0.state == "owner_deleted" })
      if var old = job, old.state == "completed" {
        do { _ = try IosFilesTransfer.ack(connection.send(["kind": "status", "id": old.operationId!], -1), job: old) }
        catch IosPairingFailure.native(let code) {
          guard code == "owner_deleted" else { throw IosPairingFailure.native(code) }
          old.state = "owner_deleted"; old.errorCode = code; try journal.saveFileJob(old); job = old
        }
      }
      if job == nil || job!.state == "owner_deleted" {
        // A changed manifest is a new version; explicit rebackup is the other permitted recovery path.
        if job?.state == "owner_deleted" && previous != nil && selected == nil { throw IosPairingFailure.native("owner_deleted") }
        let id = IosFilesTransfer.identifier()
        job = IosFilesJob(id: id, sourceId: selection.id, reference: IosFilesJob.photosReferencePrefix + asset.localIdentifier + ":" + resource.role,
          revision: String(revision), recordId: record, wireSourceId: resourceWire, requestId: id,
          name: resource.name, sha256: resource.sha256, size: resource.size, snapshot: resource.snapshot,
          rebackupOf: job?.operationId, identity: id)
        try journal.saveFileJob(job!)
      }
      var current = job!
      if current.state != "completed" && current.sourceId != selection.id {
        current.state = "paused"; current.errorCode = "settings_changed"; try journal.saveFileJob(current)
        throw IosPairingFailure.native("settings_changed")
      }
      try upload(&current, journal: journal, snapshots: snapshots, verifySnapshotHash: !freshlyExported.contains(current.snapshot),
        validate: { try IosPhotosSource.validate(stamp: stamp); try self.check() })
      guard let operation = current.operationId else { throw IosPairingFailure.native("outcome_unknown") }
      resources.append(IosPhotoResource(operationId: operation, role: resource.role, name: resource.name,
        mimeType: resource.mimeType, sha256: resource.sha256, size: resource.size))
    }
    let manifest = IosPhotoManifest(sourceDeviceId: device, assetId: assetId, revision: revision,
      resources: resources, albums: albums, favorite: asset.isFavorite)
    let payload = try IosPhotoManifestCodec.encode(manifest)
    let hash = IosFilesTransfer.encode(Data(SHA256.hash(data: payload)))
    var publication: IosFilesJob
    if let previous, previous.state != "owner_deleted" { publication = previous }
    else {
      let (name, file) = try snapshots.createStaging()
      do { try file.write(contentsOf: payload); try file.synchronize()
        guard fcntl(file.fileDescriptor, F_FULLFSYNC) == 0 else { throw IosFilesSource.ioFailure() }
        try file.close() }
      catch { try? file.close(); try? snapshots.discard(name); throw error }
      let id = IosFilesTransfer.identifier()
      publication = IosFilesJob(id: id, sourceId: selection.id, reference: reference, revision: String(revision),
        recordId: record, wireSourceId: wire, requestId: id, name: manifest.filename, sha256: hash,
        size: Int64(payload.count), snapshot: name,
        rebackupOf: previous?.state == "owner_deleted" ? previous?.operationId : (selected?.reference.hasSuffix(":manifest") == true ? selected?.operationId : nil), identity: id)
      try journal.saveFileJob(publication)
    }
    guard publication.state == "completed" || publication.sourceId == selection.id else {
      publication.state = "paused"; publication.errorCode = "settings_changed"; try journal.saveFileJob(publication)
      throw IosPairingFailure.native("settings_changed")
    }
    guard publication.sha256 == hash, publication.size == payload.count else { throw IosPairingFailure.native("outcome_unknown") }
    try upload(&publication, journal: journal, snapshots: snapshots, validate: {
      try IosPhotosSource.validate(stamp: stamp); try self.check()
      for resource in resources {
        let current = try IosOwnBackups.status(self.connection, id: resource.operationId)
        guard current.name == resource.name, current.sha256 == resource.sha256, current.size == resource.size else { throw IosPairingFailure.invalidReply }
      }
    })
    try journal.recordCompletedRevision(job: publication, revision: stampSignature, cacheReference: manifestRef, cacheSize: 0)
    localCompletedCount += 1
  }

  private func upload(_ job: inout IosFilesJob, journal: IosSyncJournal, snapshots: IosFilesSnapshot,
    verifySnapshotHash: Bool = true, validate: () throws -> Void) throws {
    visited.insert(job.id)
    do {
      try check(); try validate()
      if job.state == "completed" {
        let ack = try IosFilesTransfer.ack(connection.send(["kind": "status", "id": job.operationId!], -1), job: job)
        guard ack.state == "completed" else { throw IosPairingFailure.native("outcome_unknown") }
        return
      }
      let file = try snapshots.open(job.snapshot, sha256: job.sha256, size: job.size, verifyHash: verifySnapshotHash, cancelled: { (try? self.check()) == nil })
      defer { try? file.close() }
      try IosFilesUpload.send(&job, journal: journal, descriptor: file.fileDescriptor, connection: connection, check: check, validateSource: validate)
      try snapshots.discard(job.snapshot)
    } catch {
      let code = IosFilesQueue.failure(error).code
      job.errorCode = code
      if code == "owner_deleted" { job.state = "owner_deleted" }
      else if job.state != "completed" { job.state = ["cancelled", "settings_changed", "candidate_stale", "denied", "backup_permission_denied"].contains(code) ? "paused" : "blocked" }
      try journal.saveFileJob(job); throw error
    }
  }
}
