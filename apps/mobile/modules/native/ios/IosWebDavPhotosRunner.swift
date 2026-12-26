import Foundation
import Photos
import CryptoKit
import Darwin

final class IosWebDavPhotosRunner {
  let publisher: IosWebDavPublisher
  let maxConcurrency: Int
  private(set) var errorCode: String?
  init(publisher: IosWebDavPublisher, maxConcurrency: Int = 1) {
    self.publisher = publisher
    self.maxConcurrency = max(1, maxConcurrency)
  }
  func run() throws {
    var seen = Set<String>()
    for selection in try IosPhotosSource.currentSelections() {
      try publisher.check()
      let assets: [PHAsset]
      do { assets = try IosPhotosSource.assets(selection: selection, sinceMs: IosBackupSince.current()) }
      catch { errorCode = IosWebDavFilesRunner.code(error); continue }
      let executor = IosWebDavParallelExecutor(maxConcurrency: maxConcurrency)
      var drained = false
      defer {
        if !drained {
          try? executor.awaitAll()
          if let code = executor.errorCode { errorCode = code }
        }
      }
      for asset in assets where seen.insert(asset.localIdentifier).inserted {
        try publisher.check()
        let stamp: IosPhotosAssetStamp
        let stampSignature: String
        let cacheRef = "photo-asset:" + asset.localIdentifier
        let device: String
        let assetId: String
        let manifestIdentity: String
        let cached: IosWebDavUpload?
        do {
          let journal = publisher.journal
          let database = journal.database
          stamp = try IosPhotosSource.stamp(asset: asset)
          stampSignature = try IosPhotosSource.stampSignature(stamp)
          device = try database.photoIdentity("installation", "photos-v1")
          assetId = try database.photoIdentity("asset", asset.localIdentifier)
          manifestIdentity = "photos:" + device + ":" + assetId + ":manifest"
          cached = try journal.completedForUnchangedRevision(
            target: publisher.target, source: selection.id, reference: cacheRef,
            revision: stampSignature, size: nil, sourceIdentity: manifestIdentity,
            extraPendingReferences: stamp.resources.flatMap { resource -> [String] in
              let role = "resource-\(resource.type)"
              let current = IosPhotosSource.remotePhotoPath(role: role, name: resource.name)
              let legacy = "Photos/\(role)/\(resource.name)"
              return current == legacy ? [current] : [current, legacy]
            })
        } catch {
          let code = IosWebDavFilesRunner.code(error)
          if ["cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full"].contains(code) { throw error }
          errorCode = code
          continue
        }
        if let cached {
          do { try publisher.trackCompleted(cached) }
          catch {
            let code = IosWebDavFilesRunner.code(error)
            if ["cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full"].contains(code) { throw error }
            errorCode = code
          }
          continue
        }
        let conflictKeys = stamp.resources.map { $0.name.lowercased() }
        let heavy = asset.mediaType == .video
        try executor.submit(conflictKeys: conflictKeys, heavy: heavy) {
          try self.publishUncached(
            asset: asset, selection: selection, stamp: stamp, stampSignature: stampSignature,
            cacheRef: cacheRef, device: device, assetId: assetId, manifestIdentity: manifestIdentity
          )
        }
      }
      drained = true
      defer {
        if let code = executor.errorCode { errorCode = code }
      }
      try executor.awaitAll()
    }
  }
  private func publishUncached(asset: PHAsset, selection: IosPhotosSelection, stamp: IosPhotosAssetStamp,
    stampSignature: String, cacheRef: String, device: String, assetId: String, manifestIdentity: String) throws {
    let journal = publisher.journal
    let database = journal.database
    let target = publisher.target
    let albums = try IosPhotosSource.albums(asset: asset).map { album in
      try IosPhotoAlbum(id: database.photoIdentity("album", album.localIdentifier), name: album.title)
    }
    let exported = try IosPhotosSource.export(asset: asset, check: publisher.check, snapshots: publisher.snapshots)
    func path(_ resource: IosPhotosExportedResource) -> String {
      IosPhotosSource.remotePhotoPath(role: resource.role, name: resource.name)
    }
    defer {
      for resource in exported {
        // On a journal read failure retain bytes; insertion/ACK uncertainty cannot authorize cleanup.
        if let rows = try? journal.candidates(target: target, source: selection.id, reference: path(resource)),
          !rows.contains(where: { $0.snapshot == resource.snapshot }) { try? publisher.snapshots.discard(resource.snapshot) }
      }
    }
    let draftResources = exported.map { resource in
      IosWebDavPhotoResource(relativePath: path(resource), role: resource.role, name: resource.name,
        mimeType: resource.mimeType, sha256: resource.sha256, size: resource.size)
    }
    let draft = IosWebDavPhotoManifest(sourceDeviceId: device, assetId: assetId, revision: 1,
      resources: draftResources, albums: albums, favorite: asset.isFavorite)
    let signature = IosWebDavClient.encode(Data(SHA256.hash(data: try IosWebDavPhotoManifestCodec.encode(draft))))
    // DAV metadata revisions cannot oscillate the PC sidecar's revision history.
    let revision = try database.photoRevision(asset: "webdav:" + target + ":" + assetId, signature: signature)
    var resources: [IosWebDavPhotoResource] = []
    for resource in exported {
      let remote = path(resource)
      let completed = try publisher.publish(source: selection.id, reference: remote, path: remote, revision: String(revision),
        sha256: resource.sha256, size: resource.size, sourceIdentity: "photos:" + device + ":" + assetId + ":" + resource.role, kind: "photo_resource", prepare: { resource.snapshot },
        validate: { try IosPhotosSource.validate(stamp: stamp); try self.publisher.check() })
      resources.append(IosWebDavPhotoResource(relativePath: try journal.publication(completed), role: resource.role, name: resource.name,
        mimeType: resource.mimeType, sha256: resource.sha256, size: resource.size))
    }
    let manifest = IosWebDavPhotoManifest(sourceDeviceId: device, assetId: assetId, revision: revision,
      resources: resources, albums: albums, favorite: asset.isFavorite)
    try IosWebDavPhotoManifestCodec.requireReceipts(manifest, target: target, journal: journal, source: selection.id)
    let bytes = try IosWebDavPhotoManifestCodec.encode(manifest)
    let hash = IosWebDavClient.encode(Data(SHA256.hash(data: bytes)))
    let remote = "Photos/.manifests/" + manifest.filename
    let manifestCompleted = try publisher.publish(source: selection.id, reference: remote, path: remote, revision: String(revision), sha256: hash, size: Int64(bytes.count), sourceIdentity: manifestIdentity, kind: "photo_manifest", prepare: {
      let (name, file) = try self.publisher.snapshots.createStaging()
      do {
        try file.write(contentsOf: bytes); try file.synchronize()
        guard fcntl(file.fileDescriptor, F_FULLFSYNC) == 0 else { throw IosFilesSource.ioFailure() }
        try file.close(); return name
      } catch { try? file.close(); try? self.publisher.snapshots.discard(name); throw error }
    }, validate: {
      try IosPhotosSource.validate(stamp: stamp); try self.publisher.check()
      try IosWebDavPhotoManifestCodec.requireReceipts(manifest, target: target, journal: journal, source: selection.id)
      for resource in resources {
        guard try journal.photoReceipt(target: target, source: selection.id, path: resource.relativePath,
          identity: "photos:" + device + ":" + assetId + ":" + resource.role, hash: resource.sha256, size: resource.size) != nil else { throw IosWebDavFailure.code("manifest_invalid") }
      }
    })
    try journal.recordCompletedRevision(manifestCompleted, revision: stampSignature, cacheReference: cacheRef, cacheSize: 0)
  }
}
