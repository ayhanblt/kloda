package com.kloda.sync

import android.os.ParcelFileDescriptor
import android.content.Context
import java.util.concurrent.ConcurrentHashMap

internal class AndroidWebDavTransport(private val context: Context, private val profile: AndroidWebDavProfile,
  private val snapshots: AndroidFilesSnapshots, private val check: () -> Unit) : AndroidBackupTransport {
  private val client = AndroidWebDavClient(context, profile, check)
  private val directories = ConcurrentHashMap.newKeySet<String>()
  private val dirLock = Any()
  private val targetKey = profile.targetId()
  @Volatile private var omitIfNoneMatch = omitIfNoneMatchTargets.contains(targetKey)
  override fun cancel() = client.cancel()
  override fun inspect(path: String, job: WebDavUpload): String {
    val reply = client.request(path, "GET", maximum = job.size)
    if (reply.status == 404) return "missing"
    AndroidWebDavClient.require(reply, 200)
    return if (reply.sha256 == job.sha256 && reply.size == job.size) "match" else "mismatch"
  }
  override fun upload(path: String, job: WebDavUpload) {
    if (!snapshots.webdav) throw FilesFailure("snapshot_unavailable")
    snapshots.openForUpload(job.snapshot, FilesDigest(job.sha256, job.size)).use { descriptor ->
      prepareParents(path)
      val put: (Map<String, String>) -> WebDavReply = { headers ->
        val own = ParcelFileDescriptor.dup(descriptor.fileDescriptor)
        android.system.Os.lseek(own.fileDescriptor, 0, android.system.OsConstants.SEEK_SET)
        ParcelFileDescriptor.AutoCloseInputStream(own).use { stream ->
          client.request(path, "PUT", headers, stream, job.size)
        }
      }
      if (omitIfNoneMatch) {
        AndroidWebDavClient.require(put(emptyMap()), 201)
      } else {
        val reply = put(mapOf("If-None-Match" to "*"))
        if (reply.status == 412 && inspect(path, job) == "missing") {
          AndroidWebDavClient.require(put(emptyMap()), 201)
          omitIfNoneMatch = true
          omitIfNoneMatchTargets.add(targetKey)
        } else {
          AndroidWebDavClient.require(reply, 201)
        }
      }
    }
  }
  override fun move(from: String, to: String) {
    val reply = client.request(from, "MOVE", mapOf("Destination" to profile.url(to).toString(), "Overwrite" to "F"))
    AndroidWebDavClient.require(reply, 201)
  }
  override fun download(path: String, job: WebDavUpload, receive: (ByteArray, Int) -> Unit): WebDavReply =
    client.request(path, "GET", maximum = job.size, receive = receive).also { AndroidWebDavClient.require(it, 200) }
  // 29/3: PROPFIND Depth 1, at most 4 MiB of multistatus XML.
  override fun list(folder: String): List<RemoteChild> {
    val body = java.io.ByteArrayOutputStream()
    val reply = client.propfind(folder, AndroidWebDavListing.REQUEST.toByteArray(Charsets.UTF_8), 4L shl 20) { bytes, size -> body.write(bytes, 0, size) }
    if (reply.status == 404) return emptyList()
    AndroidWebDavClient.require(reply, 207)
    return AndroidWebDavListing.children(body.toByteArray(), profile.url(folder).newBuilder().addPathSegment("").build())
  }
  private fun prepareParents(path: String) {
    val parts = profile.targetPath.split('/').filter { it.isNotEmpty() } + path.split('/').dropLast(1)
    if (parts.isEmpty()) return
    val full = parts.joinToString("/")
    if (full in directories) return
    synchronized(dirLock) {
      for (index in 1..parts.size) {
        check()
        val prefix = parts.take(index).joinToString("/")
        if (prefix in directories) continue
        val reply = client.collection(prefix)
        AndroidWebDavClient.require(reply, 201, 405); directories.add(prefix)
      }
    }
  }
  companion object {
    private val omitIfNoneMatchTargets = ConcurrentHashMap.newKeySet<String>()
  }
}
