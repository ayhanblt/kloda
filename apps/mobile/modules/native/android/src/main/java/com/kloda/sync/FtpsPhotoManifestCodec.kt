package com.kloda.sync

import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal data class FtpsPhotoResource(val relativePath: String, override val role: String, override val name: String,
  override val mimeType: String, override val sha256: String, override val size: Long) : PhotoMediaResource
internal data class FtpsPhotoManifest(override val sourceDeviceId: String, val assetId: String, val revision: Long,
  val resources: List<FtpsPhotoResource>, override val albums: List<PhotoAlbum>, override val favorite: Boolean?) : PhotoMediaManifest {
  val filename get() = "kloda-ftps-photo-v1-$sourceDeviceId-$assetId-$revision.json"
}

// ADR0022/D2; separate FTPS resource/manifest receipt contract: same-installation Completed FTPS resources only.
internal object FtpsPhotoManifestCodec {
  private fun requireValue(valid: Boolean) { if (!valid) throw FilesFailure("manifest_invalid") }
  fun encode(value: FtpsPhotoManifest): ByteArray {
    validate(value)
    val resources = JSONArray().apply { value.resources.forEach { resource -> put(JSONObject()
      .put("relativePath", resource.relativePath).put("role", resource.role).put("name", resource.name)
      .put("mimeType", resource.mimeType).put("sha256", resource.sha256).put("size", resource.size.toString())) } }
    val albums = JSONArray().apply { value.albums.forEach { put(JSONObject().put("id", it.id).put("name", it.name)) } }
    return JSONObject().put("format", "kloda-ftps-photo").put("version", 1).put("sourceDeviceId", value.sourceDeviceId)
      .put("assetId", value.assetId).put("revision", value.revision.toString()).put("resources", resources).put("albums", albums)
      .put("favorite", value.favorite ?: JSONObject.NULL).toString().toByteArray(Charsets.UTF_8).also { requireValue(it.size <= 65536) }
  }
  fun decode(bytes: ByteArray): FtpsPhotoManifest {
    try {
      val root = PhotoManifestCodec.parseObject(bytes)
      PhotoManifestCodec.keys(root, setOf("format", "version", "sourceDeviceId", "assetId", "revision", "resources", "albums", "favorite"))
      requireValue(root["format"] == "kloda-ftps-photo" && root["version"] == 1L)
      val resources = PhotoManifestCodec.list(root, "resources", 8).map { raw ->
        val row = raw as? Map<*, *> ?: throw FilesFailure("manifest_invalid")
        PhotoManifestCodec.keys(row, setOf("relativePath", "role", "name", "mimeType", "sha256", "size"))
        FtpsPhotoResource(PhotoManifestCodec.string(row, "relativePath"), PhotoManifestCodec.string(row, "role"),
          PhotoManifestCodec.string(row, "name"), PhotoManifestCodec.string(row, "mimeType"), PhotoManifestCodec.string(row, "sha256"), PhotoManifestCodec.number(row, "size"))
      }
      val albums = PhotoManifestCodec.list(root, "albums", 32).map { raw ->
        val row = raw as? Map<*, *> ?: throw FilesFailure("manifest_invalid")
        PhotoManifestCodec.keys(row, setOf("id", "name")); PhotoAlbum(PhotoManifestCodec.string(row, "id"), PhotoManifestCodec.string(row, "name"))
      }
      val favorite = root["favorite"]
      requireValue(favorite == null || favorite is Boolean)
      return FtpsPhotoManifest(PhotoManifestCodec.string(root, "sourceDeviceId"), PhotoManifestCodec.string(root, "assetId"),
        PhotoManifestCodec.number(root, "revision"), resources.toList(), albums.toList(), favorite as Boolean?).also { validate(it) }
    } catch (_: Exception) { throw FilesFailure("manifest_invalid") }
  }
  fun validate(value: FtpsPhotoManifest) {
    val opaque = Regex("[A-Za-z0-9_-]{1,128}")
    requireValue(opaque.matches(value.sourceDeviceId) && opaque.matches(value.assetId) && value.revision > 0)
    requireValue(value.resources.size in 1..8 && value.albums.size <= 32 &&
      value.resources.map { it.relativePath.lowercase(java.util.Locale.ROOT) }.toSet().size == value.resources.size &&
      value.resources.map { it.role }.toSet().size == value.resources.size && value.albums.map { it.id }.toSet().size == value.albums.size)
    value.resources.forEach { row ->
      val parts = row.relativePath.split('/')
      requireValue(row.relativePath.toByteArray().size <= 1024 && parts.size >= 2 &&
        (parts[0] == "Photos" || runCatching { UUID.fromString(parts[0]).toString().equals(parts[0], ignoreCase = true) }.getOrDefault(false)) &&
        row.relativePath.none { it == '\\' || it.isISOControl() } &&
        parts.all(::validPart) &&
        Regex("[a-z][a-z0-9_-]{0,31}").matches(row.role) && PhotoManifestCodec.validName(row.name) &&
        Regex("[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]").matches(row.sha256) && row.size >= 0 && row.mimeType.length <= 127 &&
        Regex("[a-zA-Z0-9!#$&^_.+-]+/[a-zA-Z0-9!#$&^_.+-]+").matches(row.mimeType))
    }
    value.albums.forEach { requireValue(opaque.matches(it.id) && PhotoManifestCodec.validName(it.name)) }
  }
  private fun validPart(part: String): Boolean {
    val reserved = setOf("CON", "PRN", "AUX", "NUL", "CLOCK$", "CONIN$", "CONOUT$") +
      (1..9).flatMap { listOf("COM$it", "LPT$it") }
    val base = part.substringBefore('.').trimEnd(' ').uppercase(java.util.Locale.ROOT)
    return part.isNotEmpty() && part != "." && part != ".." && part.toByteArray().size <= 255 &&
      !part.endsWith('.') && !part.endsWith(' ') && base !in reserved && part.none { it in "<>:\"|?*" }
  }
  fun requireReceipts(value: FtpsPhotoManifest, target: FtpsTarget, journal: AndroidFtpsJournal, source: String? = null) {
    validate(value)
    requireValue(value.sourceDeviceId == journal.installation())
    value.resources.forEach { requireValue(resourceReceipt(it, value, target, journal, source) != null) }
  }
  fun resourceReceipt(resource: FtpsPhotoResource, manifest: FtpsPhotoManifest, target: FtpsTarget, journal: AndroidFtpsJournal, source: String? = null): FtpsUpload? {
    validate(manifest)
    requireValue(manifest.sourceDeviceId == journal.installation() && resource in manifest.resources)
    val id = UUID.randomUUID().toString()
    val wanted = FtpsUpload(id, manifest.sourceDeviceId, target, journal.context(), source ?: resource.relativePath.substringBefore('/'),
      "${manifest.assetId}:${resource.role}", resource.sha256, resource.relativePath, "$id.snapshot", resource.sha256, resource.size,
      "photo_resource", manifest.assetId, resource.name, "${manifest.assetId}/${resource.role}", resource.mimeType)
    return journal.resourceReceipt(wanted)
  }
}
