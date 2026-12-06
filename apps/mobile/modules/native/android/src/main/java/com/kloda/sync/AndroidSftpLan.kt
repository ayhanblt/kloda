package com.kloda.sync

import android.content.Context
import android.net.Network
import android.os.Build
import android.os.Looper
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.system.StructPollfd
import org.json.JSONObject
import java.net.InetSocketAddress

// Native OS evidence + exact family/network/source-bound socket; no DNS or fallback.
internal class AndroidSftpLan(context: Context) : AutoCloseable {
  private val routes = NativeLanRoutes(context)
  fun publish(profiles: AndroidSftpProfiles, job: SftpUpload, snapshot: ParcelFileDescriptor, completedSource: (() -> Boolean)? = null, currentSource: () -> Boolean) {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SftpFailure("worker_required")
    // NativeLanRoutes exposes route type proof on API33+; older SDKs remain blocked.
    if (Build.VERSION.SDK_INT < 33) throw SftpFailure("lan_unavailable")
    job.validate()
    val captured = profiles.capture() ?: throw SftpFailure("profile_missing")
    if (captured.profile.target != job.target || captured.context != job.context || !currentSource()) throw SftpFailure("context_changed")
    withSocket(job.target, {
      if (!profiles.current(captured) || !currentSource()) throw SftpFailure("context_changed")
    }) { socket, current -> profiles.publishBound(job, snapshot, socket, current) { current() && (completedSource ?: currentSource)() } }
  }
  fun withSocket(target: SftpTarget, admission: () -> Unit, body: (ParcelFileDescriptor, () -> Boolean) -> Unit) =
    withBoundSocket(target.address, target.port, admission, body)
  fun probeFingerprint(address: String, port: Int): String {
    if (port !in 1..65535) throw SftpFailure("sftp_fields")
    var result = ""
    withBoundSocket(address, port, {}) { socket, _ ->
      val wire = try { socket.detachFd() } catch (_: Exception) { throw SftpFailure("snapshot_io_failed") }
      val reply = try { SftpNativeEngine.probeFingerprint(address, port, wire) }
        catch (_: UnsatisfiedLinkError) {
          ParcelFileDescriptor.adoptFd(wire).close()
          throw SftpFailure("engine_unavailable")
        }
      if (reply.startsWith("ERR:")) {
        val code = reply.removePrefix("ERR:")
        throw SftpFailure(if (code == "8" || code == "2") "lan_unavailable" else "native_$code")
      }
      result = reply
    }
    return result
  }
  private fun withBoundSocket(address: String, port: Int, admission: () -> Unit, body: (ParcelFileDescriptor, () -> Boolean) -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SftpFailure("worker_required")
    if (Build.VERSION.SDK_INT < 33) throw SftpFailure("lan_unavailable")
    admission()
    val binding = routes.snapshot(address)
    val evidence = JSONObject(binding)
    val family = if (address.contains(':')) OsConstants.AF_INET6 else OsConstants.AF_INET
    val peer = Os.inet_pton(family, address) ?: throw SftpFailure("lan_unavailable")
    val local = Os.inet_pton(family, evidence.getString("local")) ?: throw SftpFailure("lan_unavailable")
    // Java dual-stack Socket may expose a mapped-v6 peer to Rust for a v4 request.
    val socket = Os.socket(family, OsConstants.SOCK_STREAM or OsConstants.SOCK_NONBLOCK or OsConstants.SOCK_CLOEXEC, 0)
    try {
      Network.fromNetworkHandle(evidence.getLong("network")).bindSocket(socket)
      Os.bind(socket, local, 0)
      val currentCheck = {
        admission()
        if (routes.snapshot(address) != binding) throw SftpFailure("context_changed")
      }
      currentCheck()
      val deadline = SystemClock.elapsedRealtime() + 5000
      try { Os.connect(socket, peer, port) }
      catch (error: ErrnoException) {
        if (error.errno !in listOf(OsConstants.EINPROGRESS, OsConstants.EALREADY, OsConstants.EINTR)) throw error
        val poll = StructPollfd().apply { fd = socket; events = OsConstants.POLLOUT.toShort() }
        while (true) {
          currentCheck()
          val remaining = deadline - SystemClock.elapsedRealtime()
          if (remaining <= 0) throw SftpFailure("connection_unavailable")
          try { if (Os.poll(arrayOf(poll), remaining.coerceAtMost(25).toInt()) == 0) continue }
          catch (interrupted: ErrnoException) { if (interrupted.errno == OsConstants.EINTR) continue else throw interrupted }
          if (poll.revents.toInt() and (OsConstants.POLLERR or OsConstants.POLLHUP or OsConstants.POLLNVAL) != 0) throw SftpFailure("connection_unavailable")
          if (poll.revents.toInt() and OsConstants.POLLOUT != 0) break
        }
      }
      val actual = Os.getpeername(socket) as? InetSocketAddress
      val own = Os.getsockname(socket) as? InetSocketAddress
      if (actual?.address != peer || actual.port != port || own?.address != local || own.port <= 0 ||
        SystemClock.elapsedRealtime() >= deadline) throw SftpFailure("context_changed")
      // The SFTP engine may close its session after verified bytes; Completed rechecks OS authority, not TCP liveness.
      ParcelFileDescriptor.dup(socket).use { body(it) { currentCheck(); true } }
    } finally { Os.close(socket) }
  }
  override fun close() = routes.close()
}
