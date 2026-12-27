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
internal class AndroidFtpsLan(context: Context) : AutoCloseable {
  private val routes = NativeLanRoutes(context)
  private class ActiveSession(
    val handle: Long,
    val target: FtpsTarget,
    val context: String,
    val binding: String,
    @Volatile var lastRouteCheckMs: Long,
  )
  @Volatile private var activeSession: ActiveSession? = null

  fun closeSession() {
    val old = activeSession
    activeSession = null
    if (old != null) AndroidFtpsPublication.closeSession(old.handle)
  }

  private fun routeValid(address: String, session: ActiveSession, force: Boolean = false): Boolean {
    val now = SystemClock.elapsedRealtime()
    if (!force && now - session.lastRouteCheckMs < 2000L) return true
    if (routes.snapshot(address) != session.binding) return false
    session.lastRouteCheckMs = now
    return true
  }

  fun hasReusableSession(job: FtpsUpload): Boolean {
    val reused = activeSession ?: return false
    val ok = reused.target == job.target && reused.context == job.context &&
      runCatching { routeValid(job.target.address, reused, force = true) }.getOrDefault(false)
    if (!ok) closeSession()
    return ok
  }

  fun openActiveSession(profiles: AndroidFtpsProfiles, job: FtpsUpload, currentSource: () -> Boolean) {
    if (Looper.myLooper() == Looper.getMainLooper()) throw FtpsFailure("worker_required")
    if (Build.VERSION.SDK_INT < 33) throw FtpsFailure("lan_unavailable")
    job.validate()
    val captured = profiles.capture() ?: throw FtpsFailure("profile_missing")
    if (captured.profile.target != job.target || captured.context != job.context || !currentSource()) throw FtpsFailure("context_changed")
    val binding = routes.snapshot(job.target.address)
    val socket = openBoundSocket(job.target.address, job.target.port, binding, currentSource)
    val openCheck = { currentSource() && routes.snapshot(job.target.address) == binding }
    val handle = profiles.openSession(job, socket,
      connect = { address, port -> connectData(job.target, address, port, openCheck) },
      currentSourceAndRoute = openCheck)
    activeSession = ActiveSession(handle, job.target, job.context, binding, SystemClock.elapsedRealtime())
  }

  fun transferActiveSession(profiles: AndroidFtpsProfiles, job: FtpsUpload, snapshot: ParcelFileDescriptor,
    currentSource: () -> Boolean): LanNativeTransferResult {
    val session = activeSession ?: throw FtpsFailure("lan_unavailable")
    val currentFn = { currentSource() && routeValid(job.target.address, session) }
    return profiles.transferSession(session.handle, job, snapshot,
      connect = { address, port -> connectData(job.target, address, port, currentFn) },
      currentSourceAndRoute = currentFn)
  }

  fun completeActiveSession(profiles: AndroidFtpsProfiles, job: FtpsUpload, completedSource: () -> Boolean) {
    val session = activeSession ?: throw FtpsFailure("context_changed")
    profiles.completeJob(job) { routeValid(job.target.address, session, force = true) && completedSource() }
  }

  fun publish(profiles: AndroidFtpsProfiles, job: FtpsUpload, snapshot: ParcelFileDescriptor,
    completedSource: (() -> Boolean)? = null, currentSource: () -> Boolean) {
    if (Looper.myLooper() == Looper.getMainLooper()) throw FtpsFailure("worker_required")
    if (Build.VERSION.SDK_INT < 33) throw FtpsFailure("lan_unavailable")
    job.validate()
    val reusable = hasReusableSession(job)
    var lastTransferCause: Exception? = null
    try {
      AndroidSyncEngineClient.runLanPublish(
        family = AndroidSyncEngineClient.FAMILY_LAN_FTPS,
        jobId = job.id,
        target = job.target.archiveId(),
        binding = job.context,
        reuseKnown = false,
        alreadyInserted = false,
        allowPreAckRetry = reusable,
        hasOpenSession = reusable,
        errorCode = { (it as? FtpsFailure)?.code ?: AndroidFtpsQueue.code(it as? Exception ?: RuntimeException(it)) },
        handlers = AndroidSyncEngineClient.LanPublishHandlers(
          checkContext = {
            val captured = profiles.capture() ?: throw FtpsFailure("profile_missing")
            if (captured.profile.target != job.target || captured.context != job.context || !currentSource()) {
              throw FtpsFailure("context_changed")
            }
          },
          checkPrior = { AndroidSyncEngineClient.LanPriorResult.None },
          verifyRemoteCompleted = { false },
          validateSource = {},
          recordVerification = { _, _ -> },
          insertJob = { profiles.validateAndInsert(job) },
          openSession = { openActiveSession(profiles, job, currentSource) },
          closeSession = { closeSession() },
          executeTransfer = {
            val res = transferActiveSession(profiles, job, snapshot, currentSource)
            lastTransferCause = res.cause
            if (res.nativeCode == 0) AndroidSyncEngineClient.LanTransferResult.Transferred
            else AndroidSyncEngineClient.LanTransferResult.NativeFailed(res.nativeCode, res.hadWireAck)
          },
          completeJob = { completeActiveSession(profiles, job, completedSource ?: currentSource) },
          markIssue = { code -> profiles.markIssue(job, code) },
        ),
      )
    } catch (error: AndroidSyncEngineClient.LanEngineFailure) {
      throw FtpsFailure(error.code, error.jobId).also { f -> (lastTransferCause ?: error.cause)?.let(f::initCause) }
    }
  }

  private fun openBoundSocket(address: String, port: Int, binding: String, currentSource: () -> Boolean): ParcelFileDescriptor {
    val evidence = JSONObject(binding)
    val family = if (address.contains(':')) OsConstants.AF_INET6 else OsConstants.AF_INET
    val peer = Os.inet_pton(family, address) ?: throw FtpsFailure("lan_unavailable")
    val local = Os.inet_pton(family, evidence.getString("local")) ?: throw FtpsFailure("lan_unavailable")
    val socket = Os.socket(family, OsConstants.SOCK_STREAM or OsConstants.SOCK_NONBLOCK or OsConstants.SOCK_CLOEXEC, 0)
    try {
      Network.fromNetworkHandle(evidence.getLong("network")).bindSocket(socket)
      Os.bind(socket, local, 0)
      if (!currentSource() || routes.snapshot(address) != binding) throw FtpsFailure("context_changed")
      val deadline = SystemClock.elapsedRealtime() + 5000
      try { Os.connect(socket, peer, port) }
      catch (error: ErrnoException) {
        if (error.errno !in listOf(OsConstants.EINPROGRESS, OsConstants.EALREADY, OsConstants.EINTR)) throw error
        val poll = StructPollfd().apply { fd = socket; events = OsConstants.POLLOUT.toShort() }
        while (true) {
          if (!currentSource() || routes.snapshot(address) != binding) throw FtpsFailure("context_changed")
          val remaining = deadline - SystemClock.elapsedRealtime()
          if (remaining <= 0) throw FtpsFailure("connection_unavailable")
          try { if (Os.poll(arrayOf(poll), remaining.coerceAtMost(25).toInt()) == 0) continue }
          catch (interrupted: ErrnoException) { if (interrupted.errno == OsConstants.EINTR) continue else throw interrupted }
          if (poll.revents.toInt() and (OsConstants.POLLERR or OsConstants.POLLHUP or OsConstants.POLLNVAL) != 0) throw FtpsFailure("connection_unavailable")
          if (poll.revents.toInt() and OsConstants.POLLOUT != 0) break
        }
      }
      val actual = Os.getpeername(socket) as? InetSocketAddress
      val own = Os.getsockname(socket) as? InetSocketAddress
      if (actual?.address != peer || actual.port != port || own?.address != local || own.port <= 0 ||
        SystemClock.elapsedRealtime() >= deadline) throw FtpsFailure("context_changed")
      return ParcelFileDescriptor.dup(socket)
    } finally { Os.close(socket) }
  }

  fun withSocket(target: FtpsTarget, admission: () -> Unit, body: (ParcelFileDescriptor, () -> Boolean) -> Unit) {
    if (Looper.myLooper() == Looper.getMainLooper()) throw FtpsFailure("worker_required")
    if (Build.VERSION.SDK_INT < 33) throw FtpsFailure("lan_unavailable")
    admission()
    val binding = routes.snapshot(target.address)
    var lastCheckMs = SystemClock.elapsedRealtime()
    val checkNow = {
      admission()
      if (routes.snapshot(target.address) != binding) throw FtpsFailure("context_changed")
      lastCheckMs = SystemClock.elapsedRealtime()
    }
    val checkThrottled = {
      admission()
      val now = SystemClock.elapsedRealtime()
      if (now - lastCheckMs >= 2000L) {
        if (routes.snapshot(target.address) != binding) throw FtpsFailure("context_changed")
        lastCheckMs = now
      }
    }
    openBoundSocket(target.address, target.port, binding) { checkNow(); true }.use { fd ->
      body(fd) { checkThrottled(); true }
    }
  }

  fun connectData(target: FtpsTarget, address: String, port: Int, current: () -> Boolean): Int {
    if (address != target.address || port !in 1..65535) throw FtpsFailure("data_peer_rejected")
    var fd = -1
    return try {
      if (!current()) throw FtpsFailure("context_changed")
      withSocket(target.copy(port = port), { if (!current()) throw FtpsFailure("context_changed") }) { socket, dataCurrent ->
        if (!dataCurrent() || !current()) throw FtpsFailure("context_changed")
        fd = socket.detachFd()
        if (!current()) throw FtpsFailure("context_changed")
      }
      fd
    } catch (error: Exception) { if (fd >= 0) runCatching { ParcelFileDescriptor.adoptFd(fd).close() }; throw error }
  }

  override fun close() {
    closeSession()
    routes.close()
  }
}
