#if KLODA_SFTP_NATIVE
import Foundation
import Photos
import CryptoKit

final class IosSftpPhotos {
  let profiles: IosSftpProfiles
  let snapshots: IosFilesSnapshot
  let track: (IosSftpUpload) throws -> Void
  init(profiles: IosSftpProfiles, snapshots: IosFilesSnapshot, track: @escaping (IosSftpUpload) throws -> Void = { _ in }) throws {
    guard snapshots.isSftp else { throw IosSftpFailure(code: "invalid_request") }
    self.profiles = profiles; self.snapshots = snapshots; self.track = track
  }
  func run(cancelled: @escaping () -> Bool, fastCancelled: (() -> Bool)? = nil) throws {
    guard !Thread.isMainThread else { throw IosSftpFailure(code: "worker_required") }
    let sources = try IosSftpSources.capture(journal: profiles.journal)
    guard let captured = try profiles.capture() else { throw IosSftpFailure(code: "profile_missing") }
    let check = {
      guard !cancelled(), try self.profiles.current(captured) else { throw IosSftpFailure(code: "context_changed") }
      try sources.check(journal: self.profiles.journal)
    }
    let isCancelled = fastCancelled ?? cancelled
    var seen = Set<String>()
    let selections = try IosPhotosSource.currentSelections()
    guard Set(selections.map { $0.id.lowercased() }).count == selections.count,
      selections.allSatisfy({ UUID(uuidString: $0.id) != nil }) else { throw IosSftpFailure(code: "source_unavailable") }
    for selection in selections {
      try check()
      for asset in try IosPhotosSource.assets(selection: selection) where seen.insert(asset.localIdentifier).inserted {
        try publish(asset, selection: selection, captured: captured, check: check, fastCancelled: isCancelled)
      }
    }
  }
  private func publish(_ asset: PHAsset, selection: IosPhotosSelection, captured: IosSftpProfileCapture,
    check: @escaping () throws -> Void, fastCancelled: @escaping () -> Bool) throws {
    let journal = profiles.journal
    let device = try journal.installation()
    let assetId = try journal.photoIdentity("asset", asset.localIdentifier)
    let stamp = try IosPhotosSource.stamp(asset: asset)
    let stampSignature = try IosPhotosSource.stampSignature(stamp)
    let cacheRef = "photo-asset:" + asset.localIdentifier
    if let cached = try journal.completedForUnchangedRevision(
      target: captured.profile.target, installation: device, source: selection.id,
      reference: cacheRef, kind: "photo_manifest", revision: stampSignature, size: nil,
      pendingReferencePrefix: assetId + ":") {
      try check(); try track(cached); return
    }
    let albums = try stamp.albums.map { try IosPhotoAlbum(id: journal.photoIdentity("album", $0.localIdentifier), name: $0.title) }
    let validate = { try check(); try IosPhotosSource.validate(stamp: stamp); try check(); return true }
    let exported = try IosPhotosSource.export(asset: asset, check: check, snapshots: snapshots)
    let publisher = IosSftpPublisher(profiles: profiles, snapshots: snapshots, check: check)
    var resources: [IosSftpPhotoResource] = []
    for resource in exported {
      let path = IosPhotosSource.remotePhotoPath(role: resource.role, name: resource.name)
      let job = IosSftpUpload(id: String(resource.snapshot.dropLast(9)), installation: device, target: captured.profile.target,
        context: captured.context, source: selection.id, reference: assetId + ":" + resource.role, revision: resource.sha256,
        relativePath: path, snapshot: resource.snapshot, sha256: resource.sha256, size: resource.size, kind: "photo_resource", asset: assetId,
        name: resource.name, logicalPath: assetId + "/" + resource.role, mimeType: resource.mimeType)
      try snapshots.sealStaging(resource.snapshot, sha256: resource.sha256, size: resource.size, cancelled: { (try? check()) == nil })
      let file = try snapshots.open(resource.snapshot, sha256: resource.sha256, size: resource.size, cancelled: { (try? check()) == nil })
      defer { try? file.close() }
      let completed = try publisher.publish(job: job, snapshot: file.fileDescriptor, currentSource: { !fastCancelled() }, completedSource: validate)
      try track(completed)
      resources.append(IosSftpPhotoResource(relativePath: completed.relativePath, role: resource.role, name: resource.name,
        mimeType: resource.mimeType, sha256: resource.sha256, size: resource.size))
      try snapshots.discard(resource.snapshot)
    }
    let draft = IosSftpPhotoManifest(sourceDeviceId: device, assetId: assetId, revision: 1, resources: resources, albums: albums, favorite: stamp.favorite)
    let signature = Data(SHA256.hash(data: try IosSftpPhotoManifestCodec.encode(draft))).base64EncodedString()
    let revision = try journal.photoRevision(asset: captured.profile.target.archiveId() + ":" + assetId, signature: signature)
    let manifest = IosSftpPhotoManifest(sourceDeviceId: device, assetId: assetId, revision: revision, resources: resources, albums: albums, favorite: stamp.favorite)
    try IosSftpPhotoManifestCodec.requireReceipts(manifest, target: captured.profile.target, journal: journal, source: selection.id)
    let bytes = try IosSftpPhotoManifestCodec.encode(manifest)
    let hash = Data(SHA256.hash(data: bytes)).base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    let (snapshot, file) = try snapshots.createStaging()
    defer { try? file.close() }
    try file.write(contentsOf: bytes); try file.synchronize(); try file.close()
    try snapshots.sealStaging(snapshot, sha256: hash, size: Int64(bytes.count), cancelled: { (try? check()) == nil })
    let job = IosSftpUpload(id: String(snapshot.dropLast(9)), installation: device, target: captured.profile.target, context: captured.context,
      source: selection.id, reference: assetId + ":manifest", revision: String(revision), relativePath: "Photos/.manifests/" + manifest.filename,
      snapshot: snapshot, sha256: hash, size: Int64(bytes.count), kind: "photo_manifest", asset: assetId)
    let descriptor = try snapshots.open(snapshot, sha256: hash, size: Int64(bytes.count), cancelled: { (try? check()) == nil })
    defer { try? descriptor.close() }
    let manifestReceipt = try publisher.publish(job: job, snapshot: descriptor.fileDescriptor, currentSource: { !fastCancelled() }, completedSource: {
      _ = try validate()
      try IosSftpPhotoManifestCodec.requireReceipts(manifest, target: captured.profile.target, journal: journal, source: selection.id)
      for resource in resources {
        guard try journal.catalogResource(resource, manifest: manifest, target: captured.profile.target, source: selection.id) != nil else { throw IosSftpFailure(code: "manifest_invalid") }
      }
      return try validate()
    })
    try track(manifestReceipt)
    try journal.recordCompletedRevision(manifestReceipt, revision: stampSignature, cacheReference: cacheRef, cacheSize: 0)
    try snapshots.discard(snapshot)
  }
}
#endif
