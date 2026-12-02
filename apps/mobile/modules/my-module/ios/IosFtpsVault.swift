#if KLODA_FTPS_NATIVE
import Foundation
import Security

// App-bound password custody; unrelated Kloda device identity/key/pins are never used.
enum IosFtpsVault {
  private static func query() throws -> [String: Any] {
    guard let bundle = Bundle.main.bundleIdentifier, !bundle.isEmpty else { throw IosFtpsFailure(code: "storage_failure") }
    return [kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: bundle + ".ftps.native.v1",
      kSecAttrAccount as String: "profile", kSecAttrSynchronizable as String: false]
  }
  static func read() throws -> IosFtpsProfile? {
    var request = try query()
    request[kSecReturnData as String] = true
    request[kSecReturnAttributes as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    var item: CFTypeRef?
    let status = SecItemCopyMatching(request as CFDictionary, &item)
    if status == errSecItemNotFound { return nil }
    guard status == errSecSuccess, let row = item as? [String: Any],
      let data = row[kSecValueData as String] as? Data, data.count <= 65536 else { throw failure(status) }
    if (row[kSecAttrAccessible as String] as? String) != (kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String) {
      _ = SecItemUpdate(try query() as CFDictionary,
        [kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly] as CFDictionary)
    }
    do { return try IosFtpsProfile.decode(data) }
    catch { throw IosFtpsFailure(code: "storage_failure") }
  }
  static func write(_ profile: IosFtpsProfile) throws {
    try profile.validate()
    _ = try read() // Refuse to overwrite unreadable custody.
    let data = try JSONEncoder().encode(profile)
    guard data.count <= 65536 else { throw IosFtpsFailure(code: "storage_failure") }
    var attributes: [String: Any] = [kSecValueData as String: data,
      kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
    let identity = try query()
    var status = SecItemUpdate(identity as CFDictionary, attributes as CFDictionary)
    if status == errSecItemNotFound {
      for (key, value) in identity { attributes[key] = value }
      status = SecItemAdd(attributes as CFDictionary, nil)
    }
    guard status == errSecSuccess else { throw failure(status) }
    guard try read() == profile else { throw IosFtpsFailure(code: "storage_failure") }
  }
  static func delete() throws {
    let status = SecItemDelete(try query() as CFDictionary)
    guard status == errSecSuccess || status == errSecItemNotFound else { throw failure(status) }
  }
  private static func failure(_ status: OSStatus) -> IosFtpsFailure {
    IosFtpsFailure(code: status == errSecInteractionNotAllowed || status == errSecNotAvailable ? "credential_locked" : "storage_failure")
  }
}

#endif
