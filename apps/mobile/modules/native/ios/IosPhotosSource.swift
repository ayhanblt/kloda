import Foundation
import Photos
import UniformTypeIdentifiers
import CryptoKit
import Darwin

struct IosPhotosSelection: Equatable {
  let id: String
  let reference: String
}
struct IosPhotosAlbumReference: Codable, Equatable {
  let localIdentifier: String
  let title: String
}
struct IosPhotosResourceStamp: Codable, Equatable {
  let type: Int
  let name: String
  let uti: String
}
struct IosPhotosAssetStamp: Codable, Equatable {
  let localIdentifier: String
  let modified: Date?
  let created: Date?
  let mediaType: Int
  let mediaSubtypes: UInt
  let width: Int
  let height: Int
  let duration: Double
  let favorite: Bool
  let resources: [IosPhotosResourceStamp]
  let albums: [IosPhotosAlbumReference]
}
struct IosPhotosExportedResource {
  let role: String
  let name: String
  let mimeType: String
  let sha256: String
  let size: Int64
  let snapshot: String
}

enum IosPhotosSource {
  static let supportedSmartAlbumSubtypes: [PHAssetCollectionSubtype] = [
    .smartAlbumUserLibrary,
    .smartAlbumFavorites,
    .smartAlbumScreenshots,
    .smartAlbumVideos,
    .smartAlbumSelfPortraits,
    .smartAlbumLivePhotos,
    .smartAlbumPanoramas
  ]

  static func isSupportedCollection(_ album: PHAssetCollection) -> Bool {
    album.assetCollectionSubtype == .albumRegular || supportedSmartAlbumSubtypes.contains(album.assetCollectionSubtype)
  }

  static func currentSelections() throws -> [IosPhotosSelection] {
    guard let raw = UserDefaults.standard.object(forKey: "kloda.sync.photoSources") else { return [] }
    guard let rows = raw as? [[String: String]] else { throw failure("review_required") }
    var seen = Set<String>(), references = Set<String>()
    return try rows.map {
      guard let id = $0["id"], !id.isEmpty, let reference = $0["reference"], !reference.isEmpty,
        seen.insert(id).inserted, references.insert(reference).inserted else { throw failure("review_required") }
      return IosPhotosSelection(id: id, reference: reference)
    }
  }
  static func assets(selection: IosPhotosSelection, sinceMs: Int64? = nil) throws -> [PHAsset] {
    try permission()
    guard try currentSelections().contains(selection) else { throw failure("source_changed") }
    let options = PHFetchOptions()
    options.sortDescriptors = [NSSortDescriptor(key: "creationDate", ascending: false)]
    let result: PHFetchResult<PHAsset>
    if selection.reference == "photos-library" { result = PHAsset.fetchAssets(with: options) }
    else {
      guard let album = PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: [selection.reference], options: nil).firstObject,
        isSupportedCollection(album) else { throw failure("review_required") }
      result = PHAsset.fetchAssets(in: album, options: options)
    }
    var assets: [PHAsset] = []
    result.enumerateObjects { asset, _, _ in
      guard IosBackupSince.matches(asset: asset, sinceMs: sinceMs) else { return }
      assets.append(asset)
    }
    return assets
  }
  static func estimatedAllSourceBytes(files: [IosFilesSelection]? = nil, sinceMs: Int64? = IosBackupSince.current()) -> Int64 {
    var total: Int64 = 0
    let fileSelections = files ?? ((try? IosFilesSelection.current()) ?? [])
    for source in fileSelections {
      guard let scanned = try? IosSourceScanner().scanDirectory(
        bookmark: source.bookmark,
        excludedPaths: IosDirectoryBrowser.exclusionSet(for: source.id),
        sinceMs: sinceMs
      ) else { continue }
      for item in scanned where item.size > 0 { total += item.size }
    }
    return total
  }
  static func availableDiskSpaceBytes() -> Int64? {
    let url = URL(fileURLWithPath: NSHomeDirectory())
    return (try? url.resourceValues(forKeys: [.volumeAvailableCapacityKey]))?.volumeAvailableCapacity.map(Int64.init)
  }
  static func albums(asset: PHAsset) throws -> [IosPhotosAlbumReference] {
    try permission()
    let result = PHAssetCollection.fetchAssetCollectionsContaining(asset, with: .album, options: nil)
    var albums: [IosPhotosAlbumReference] = []
    var invalid = false
    result.enumerateObjects { album, _, _ in
      guard album.assetCollectionSubtype == .albumRegular else { invalid = true; return }
      guard let title = album.localizedTitle, validName(title) else {
        invalid = true; return
      }
      albums.append(IosPhotosAlbumReference(localIdentifier: album.localIdentifier, title: title))
    }
    guard !invalid, albums.count <= 32, Set(albums.map(\.localIdentifier)).count == albums.count else {
      throw failure("review_required")
    }
    return albums.sorted { $0.localIdentifier < $1.localIdentifier }
  }
  static func isReliableRevision(_ revision: String) -> Bool {
    guard let idx = revision.lastIndex(of: ":") else { return false }
    guard let modified = Int64(revision[revision.index(after: idx)...]) else { return false }
    return modified > 0
  }
  static func stampSignature(_ stamp: IosPhotosAssetStamp) throws -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    encoder.dateEncodingStrategy = .millisecondsSince1970
    let data = try encoder.encode(stamp)
    return IosFilesTransfer.encode(Data(SHA256.hash(data: data)))
  }
  static func stamp(asset: PHAsset) throws -> IosPhotosAssetStamp {
    try permission()
    let resources = try resourceList(asset)
    return try IosPhotosAssetStamp(localIdentifier: asset.localIdentifier, modified: asset.modificationDate,
      created: asset.creationDate, mediaType: asset.mediaType.rawValue, mediaSubtypes: asset.mediaSubtypes.rawValue,
      width: asset.pixelWidth, height: asset.pixelHeight, duration: asset.duration, favorite: asset.isFavorite,
      resources: resources.map { IosPhotosResourceStamp(type: $0.type.rawValue, name: $0.originalFilename,
        uti: $0.uniformTypeIdentifier) }, albums: albums(asset: asset))
  }
  static func validate(stamp expected: IosPhotosAssetStamp) throws {
    try permission()
    guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [expected.localIdentifier], options: nil).firstObject,
      try stamp(asset: asset) == expected else { throw failure("source_changed") }
  }
  static func export(asset: PHAsset, allowNetwork: Bool = false, check: @escaping () throws -> Void,
    snapshots: IosFilesSnapshot) throws -> [IosPhotosExportedResource] {
    try check()
    let before = try stamp(asset: asset)
    let resources = try resourceList(asset)
    var exported: [IosPhotosExportedResource] = []
    do {
      for resource in resources {
        try check()
        let value = try stream(resource, allowNetwork: allowNetwork, check: check, snapshots: snapshots)
        exported.append(value)
      }
      try check()
      try validate(stamp: before)
      return exported
    } catch {
      for value in exported { try? snapshots.discard(value.snapshot) }
      throw error
    }
  }
  private static let originalMediaTypes: Set<PHAssetResourceType> = [
    .photo, .video, .audio, .alternatePhoto, .pairedVideo
  ]
  private static func resourceList(_ asset: PHAsset) throws -> [PHAssetResource] {
    let all = PHAssetResource.assetResources(for: asset)
    let resources = all
      .filter { originalMediaTypes.contains($0.type) }
      .sorted { $0.type.rawValue < $1.type.rawValue }
    guard !resources.isEmpty, (1...8).contains(resources.count),
      Set(resources.map { $0.type.rawValue }).count == resources.count,
      resources.allSatisfy({ $0.assetLocalIdentifier == asset.localIdentifier
        && validName($0.originalFilename) && UTType($0.uniformTypeIdentifier)?.preferredMIMEType != nil }) else {
      throw failure("review_required")
    }
    if asset.mediaSubtypes.contains(.photoLive) {
      let types = Set(resources.map(\.type))
      guard types.contains(.photo) && types.contains(.pairedVideo) else {
        throw failure("review_required")
      }
    }
    return resources
  }
  private static func stream(_ resource: PHAssetResource, allowNetwork: Bool, check: @escaping () throws -> Void,
    snapshots: IosFilesSnapshot) throws -> IosPhotosExportedResource {
    guard let mime = UTType(resource.uniformTypeIdentifier)?.preferredMIMEType else { throw failure("review_required") }
    let (name, handle) = try snapshots.createStaging()
    var retained = false
    defer { try? handle.close(); if !retained { try? snapshots.discard(name) } }
    let state = StreamState(handle: handle, check: check, enforceDiskFloor: allowNetwork)
    let manager = PHAssetResourceManager.default()
    let options = PHAssetResourceRequestOptions()
    options.isNetworkAccessAllowed = allowNetwork
    let request = manager.requestData(for: resource, options: options,
      dataReceivedHandler: { state.receive($0) }, completionHandler: { state.finish($0) })
    var cancelled = false
    while !state.wait() {
      do { try check() } catch { state.fail(error) }
      if state.failed && !cancelled { manager.cancelDataRequest(request); cancelled = true }
    }
    let (total, hash) = try state.result()
    try check()
    guard fchmod(handle.fileDescriptor, 0o400) == 0, fsync(handle.fileDescriptor) == 0 else {
      throw IosFilesSource.ioFailure()
    }
    let meta = try IosFilesSource.metadata(handle.fileDescriptor)
    guard meta.st_size == total else {
      throw failure("source_changed")
    }
    snapshots.markFreshlyStaged(name)
    try check()
    retained = true
    return IosPhotosExportedResource(role: "resource-\(resource.type.rawValue)", name: resource.originalFilename,
      mimeType: mime, sha256: hash, size: total, snapshot: name)
  }
  static func remotePhotoPath(role: String, name: String) -> String {
    switch role {
    case "original", "resource-1", "resource-2": return "Photos/" + name
    case "resource-5", "resource-6": return "Photos/Edited/" + name
    case "resource-9", "resource-10": return "Photos/Live/" + name
    default: return "Photos/" + role + "/" + name
    }
  }
  private static func validName(_ text: String) -> Bool {
    !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && text.utf16.count <= 255
      && text != "." && text != ".." && !text.unicodeScalars.contains {
        $0 == "/" || $0 == "\\" || $0.value < 32 || (127...159).contains($0.value)
      }
  }
  private static func permission() throws {
    let status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
    if status == .authorized || status == .limited { return }
    throw failure("photo_permission_lost")
  }
  private static func failure(_ code: String) -> IosPairingFailure { .native(code) }

  private final class StreamState {
    private static let diskFloorBytes: Int64 = 150_000_000
    private static let diskCheckStride: Int64 = 4_194_304
    private let condition = NSCondition()
    private let handle: FileHandle
    private let check: () throws -> Void
    private let enforceDiskFloor: Bool
    private var error: Error?
    private var done = false
    private var count: Int64 = 0
    private var nextDiskCheck: Int64 = diskCheckStride
    private var digest = SHA256()
    private var lastCheck: CFAbsoluteTime = 0
    init(handle: FileHandle, check: @escaping () throws -> Void, enforceDiskFloor: Bool = false) {
      self.handle = handle; self.check = check; self.enforceDiskFloor = enforceDiskFloor
    }
    var failed: Bool { condition.lock(); defer { condition.unlock() }; return error != nil }
    func fail(_ value: Error) { condition.lock(); defer { condition.unlock() }; if error == nil { error = value } }
    func receive(_ data: Data) {
      condition.lock(); defer { condition.unlock() }
      guard error == nil, !done else { return }
      do {
        let now = CFAbsoluteTimeGetCurrent()
        if now - lastCheck >= 0.5 {
          try check()
          lastCheck = now
        }
        let (next, overflow) = count.addingReportingOverflow(Int64(data.count))
        guard !overflow else { throw IosPhotosSource.failure("review_required") }
        if enforceDiskFloor && next >= nextDiskCheck {
          nextDiskCheck = next + Self.diskCheckStride
          if let free = IosPhotosSource.availableDiskSpaceBytes(), free < Self.diskFloorBytes {
            throw IosPhotosSource.failure("local_storage_full")
          }
        }
        try data.withUnsafeBytes { bytes in
          var offset = 0
          while offset < bytes.count {
            let innerNow = CFAbsoluteTimeGetCurrent()
            if innerNow - lastCheck >= 0.5 {
              try check()
              lastCheck = innerNow
            }
            let written = Darwin.write(handle.fileDescriptor, bytes.baseAddress!.advanced(by: offset), min(262_144, bytes.count - offset))
            if written < 0 && errno == EINTR { continue }
            guard written > 0 else {
              throw errno == ENOSPC ? IosPhotosSource.failure("local_storage_full") : IosFilesSource.ioFailure()
            }
            offset += written
          }
          digest.update(bufferPointer: bytes)
        }
        count = next
      } catch { self.error = error }
    }
    func finish(_ value: Error?) {
      condition.lock(); defer { condition.unlock() }
      if error == nil, let ns = value as NSError? {
        if ns.domain == PHPhotosErrorDomain && ns.code == PHPhotosError.networkAccessRequired.rawValue {
          error = IosPhotosSource.failure("icloud_network_required")
        } else {
          error = IosPhotosSource.failure("source_unavailable")
        }
      }
      done = true; condition.broadcast()
    }
    func wait() -> Bool {
      condition.lock(); defer { condition.unlock() }
      if !done { _ = condition.wait(until: Date(timeIntervalSinceNow: 0.05)) }
      return done
    }
    func result() throws -> (Int64, String) {
      condition.lock(); defer { condition.unlock() }
      if let error { throw error }
      guard done else { throw IosPhotosSource.failure("source_unavailable") }
      return (count, IosFilesSource.encoded(Data(digest.finalize())))
    }
  }
}
