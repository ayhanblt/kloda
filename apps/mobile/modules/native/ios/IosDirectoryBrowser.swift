import Foundation
import UniformTypeIdentifiers

enum IosDirectoryBrowser {
  static let exclusionsKey = "kloda.sync.directoryExclusions"
  private static let directorySourcesKey = "kloda.sync.directorySources"
  private static let summaryLimit = 2000

  static func exclusions(for sourceId: String) -> [String] {
    guard !sourceId.isEmpty else { return [] }
    let map = UserDefaults.standard.dictionary(forKey: exclusionsKey) as? [String: [String]] ?? [:]
    return (map[sourceId] ?? []).sorted()
  }

  static func exclusionSet(for sourceId: String) -> Set<String> {
    Set(exclusions(for: sourceId))
  }

  static func allExclusions() -> [String: [String]] {
    let raw = UserDefaults.standard.dictionary(forKey: exclusionsKey) as? [String: [String]] ?? [:]
    var normalized: [String: [String]] = [:]
    for (key, paths) in raw {
      let sorted = Array(Set(paths)).sorted()
      if !sorted.isEmpty {
        normalized[key] = sorted
      }
    }
    return normalized
  }

  static func setExclusions(sourceId: String, paths: [String]) throws -> [String] {
    guard !sourceId.isEmpty else { throw IosPairingFailure.native("invalid_request") }
    var validated: [String] = []
    validated.reserveCapacity(paths.count)
    for path in paths {
      validated.append(try IosFilesSource.components(path).joined(separator: "/"))
    }
    let cleaned = Array(Set(validated)).sorted()
    try IosWebDavContext.mutate {
      let defaults = UserDefaults.standard
      var map = defaults.dictionary(forKey: exclusionsKey) as? [String: [String]] ?? [:]
      if cleaned.isEmpty {
        map.removeValue(forKey: sourceId)
      } else {
        map[sourceId] = cleaned
      }
      defaults.set(map, forKey: exclusionsKey)
    }
    IosAutomaticCoordinator.shared.settingsChanged()
    return cleaned
  }

  static func removeExclusions(for sourceId: String) {
    guard !sourceId.isEmpty else { return }
    let defaults = UserDefaults.standard
    var map = defaults.dictionary(forKey: exclusionsKey) as? [String: [String]] ?? [:]
    guard map.removeValue(forKey: sourceId) != nil else { return }
    defaults.set(map, forKey: exclusionsKey)
  }

  static func isExcluded(_ relativePath: String, excluded: Set<String>) -> Bool {
    if excluded.isEmpty { return false }
    if excluded.contains(relativePath) { return true }
    var cursor = relativePath[...]
    while let slash = cursor.lastIndex(of: "/") {
      cursor = cursor[..<slash]
      if excluded.contains(String(cursor)) { return true }
    }
    return false
  }

  static func listDirectory(sourceId: String, relativePath: String) throws -> [[String: Any]] {
    try withDirectoryRoot(sourceId: sourceId, relativePath: relativePath) { root, target in
      let keys: [URLResourceKey] = [
        .isDirectoryKey,
        .isRegularFileKey,
        .isSymbolicLinkKey,
        .fileSizeKey,
        .contentModificationDateKey,
        .contentTypeKey
      ]
      let children: [URL]
      do {
        children = try FileManager.default.contentsOfDirectory(
          at: target,
          includingPropertiesForKeys: keys,
          options: [.skipsHiddenFiles]
        )
      } catch {
        throw IosPairingFailure.native("source_unavailable")
      }

      var entries: [(isDir: Bool, name: String, payload: [String: Any])] = []
      entries.reserveCapacity(children.count)
      for child in children {
        guard let values = try? child.resourceValues(forKeys: Set(keys)) else { continue }
        if values.isSymbolicLink == true { continue }
        let isDir = values.isDirectory == true
        if !isDir && values.isRegularFile != true { continue }
        guard let rel = Self.relativePath(of: child, under: root),
              (try? IosFilesSource.components(rel)) != nil else {
          continue
        }
        let name = child.lastPathComponent
        let sizeBytes: Int64 = isDir ? 0 : Int64(max(0, values.fileSize ?? 0))
        let lastModified: Int64 = values.contentModificationDate.map { date in
          let ms = date.timeIntervalSince1970 * 1000.0
          return ms.isFinite ? Int64(ms.rounded()) : 0
        } ?? 0
        let mimeType: String = isDir
          ? ""
          : (values.contentType?.preferredMIMEType ?? "application/octet-stream")

        entries.append((
          isDir: isDir,
          name: name,
          payload: [
            "name": name,
            "relativePath": rel,
            "isDirectory": isDir,
            "sizeBytes": sizeBytes,
            "lastModified": lastModified,
            "mimeType": mimeType
          ]
        ))
      }

      entries.sort { lhs, rhs in
        if lhs.isDir != rhs.isDir { return lhs.isDir && !rhs.isDir }
        let order = lhs.name.localizedCaseInsensitiveCompare(rhs.name)
        if order != .orderedSame { return order == .orderedAscending }
        return lhs.name < rhs.name
      }

      return entries.map(\.payload)
    }
  }

  static func getDirectorySummary(sourceId: String, relativePath: String) throws -> [String: Any] {
    try withDirectoryRoot(sourceId: sourceId, relativePath: relativePath) { _, target in
      let keys: [URLResourceKey] = [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey]
      var enumerationError: Error?
      guard let enumerator = FileManager.default.enumerator(
        at: target,
        includingPropertiesForKeys: keys,
        options: [.skipsHiddenFiles],
        errorHandler: { _, error in
          enumerationError = error
          return false
        }
      ) else {
        throw IosPairingFailure.native("source_unavailable")
      }

      var itemCount = 0
      var totalBytes: Int64 = 0
      var truncated = false
      for case let itemUrl as URL in enumerator {
        guard let values = try? itemUrl.resourceValues(forKeys: Set(keys)) else { continue }
        if values.isSymbolicLink == true {
          enumerator.skipDescendants()
          continue
        }
        guard values.isRegularFile == true else { continue }
        if itemCount >= summaryLimit {
          truncated = true
          break
        }
        itemCount += 1
        totalBytes += Int64(max(0, values.fileSize ?? 0))
      }
      if enumerationError != nil {
        throw IosPairingFailure.native("source_unavailable")
      }
      return [
        "itemCount": itemCount,
        "totalBytes": totalBytes,
        "truncated": truncated
      ]
    }
  }

  private static func withDirectoryRoot<T>(
    sourceId: String,
    relativePath: String,
    body: (URL, URL) throws -> T
  ) throws -> T {
    guard !sourceId.isEmpty,
          let sources = UserDefaults.standard.array(forKey: directorySourcesKey) as? [[String: String]],
          let source = sources.first(where: { $0["id"] == sourceId }),
          let bookmark = source["reference"],
          let bookmarkData = Data(base64Encoded: bookmark) else {
      throw IosPairingFailure.native("source_unavailable")
    }
    var stale = false
    let root: URL
    do {
      root = try URL(resolvingBookmarkData: bookmarkData, bookmarkDataIsStale: &stale)
    } catch {
      throw IosPairingFailure.native("source_unavailable")
    }
    guard !stale, root.isFileURL, root.startAccessingSecurityScopedResource() else {
      throw IosPairingFailure.native("source_unavailable")
    }
    defer { root.stopAccessingSecurityScopedResource() }

    let dirKeys: Set<URLResourceKey> = [.isSymbolicLinkKey, .isDirectoryKey]
    guard let rootValues = try? root.resourceValues(forKeys: dirKeys),
          rootValues.isSymbolicLink != true,
          rootValues.isDirectory == true else {
      throw IosPairingFailure.native("local_path_rejected")
    }

    var target = root
    if !relativePath.isEmpty {
      let parts = try IosFilesSource.components(relativePath)
      for part in parts {
        target = target.appendingPathComponent(part, isDirectory: true)
        guard let values = try? target.resourceValues(forKeys: dirKeys) else {
          throw IosPairingFailure.native("source_unavailable")
        }
        if values.isSymbolicLink == true {
          throw IosPairingFailure.native("local_path_rejected")
        }
        guard values.isDirectory == true else {
          throw IosPairingFailure.native("source_unavailable")
        }
      }
    }

    return try body(root, target)
  }

  private static func relativePath(of itemUrl: URL, under root: URL) -> String? {
    let base = root.standardizedFileURL.pathComponents
    let components = itemUrl.standardizedFileURL.pathComponents
    guard components.starts(with: base), components.count > base.count else { return nil }
    return components.dropFirst(base.count).joined(separator: "/")
  }
}
