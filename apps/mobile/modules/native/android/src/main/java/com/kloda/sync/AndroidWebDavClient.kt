package com.kloda.sync

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import okhttp3.Authenticator
import okhttp3.Call
import okhttp3.CookieJar
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okio.BufferedSink
import java.io.InputStream
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit

// `body`: bounded (64 KiB) body of a REST error reply, or of a REST reply the caller asked to collect (JSON APIs).
internal data class WebDavReply(val status: Int, val size: Long, val sha256: String, val body: ByteArray = ByteArray(0), val location: String? = null)

// `profile` is null for REST destinations (Dropbox), which use `call` with their own authorization.
internal class AndroidWebDavClient(context: Context, val profile: AndroidWebDavProfile?, private val check: () -> Unit) {
  private val allowCellular = NativeLanRoutes.allowCellular(context)
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  private val network = connectivity.activeNetwork ?: throw FilesFailure(if (allowCellular) "connection_unavailable" else "wifi_required")
  private fun currentNetwork() {
    if (cancelled) throw FilesFailure("cancelled")
    if (networkLost) throw FilesFailure(if (allowCellular) "connection_unavailable" else "wifi_required")
    check()
    val capabilities = connectivity.getNetworkCapabilities(network)
    if (connectivity.activeNetwork != network || capabilities == null || NativeLanRoutes.internetTransport(capabilities, allowCellular) == null) {
      throw FilesFailure(if (allowCellular) "connection_unavailable" else "wifi_required")
    }
  }
  private val active = ConcurrentHashMap.newKeySet<Call>()
  @Volatile private var cancelled = false
  @Volatile private var networkLost = false
  private val callbackLock = Any()
  private var callbackRefs = 0
  private var callbackRegistered = false
  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onLost(lost: Network) {
      if (lost == network) {
        networkLost = true
        active.forEach { it.cancel() }
      }
    }
  }
  private val client = OkHttpClient.Builder()
    .connectTimeout(30, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .socketFactory(network.socketFactory).dns(object : okhttp3.Dns {
      override fun lookup(hostname: String): List<java.net.InetAddress> {
        currentNetwork(); return network.getAllByName(hostname).toList()
      }
    })
    .cookieJar(CookieJar.NO_COOKIES).cache(null).authenticator(Authenticator.NONE).proxyAuthenticator(Authenticator.NONE)
    .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()

  private fun acquireNetworkCallback() {
    synchronized(callbackLock) {
      if (callbackRefs == 0 && !callbackRegistered) {
        val requestBuilder = NetworkRequest.Builder()
          .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
          .addTransportType(NetworkCapabilities.TRANSPORT_ETHERNET)
        if (allowCellular) requestBuilder.addTransportType(NetworkCapabilities.TRANSPORT_CELLULAR)
        connectivity.registerNetworkCallback(requestBuilder.build(), networkCallback)
        callbackRegistered = true
      }
      callbackRefs += 1
    }
  }

  private fun releaseNetworkCallback() {
    synchronized(callbackLock) {
      if (callbackRefs > 0) callbackRefs -= 1
      if (callbackRefs == 0 && callbackRegistered) {
        runCatching { connectivity.unregisterNetworkCallback(networkCallback) }
        callbackRegistered = false
      }
    }
  }

  fun cancel() {
    cancelled = true
    active.forEach { it.cancel() }
  }
  fun request(path: String, method: String, headers: Map<String, String> = emptyMap(),
    upload: InputStream? = null, uploadSize: Long = 0, maximum: Long = 65536,
    receive: ((ByteArray, Int) -> Unit)? = null): WebDavReply {
    val dav = requireNotNull(profile)
    return exchange(dav.url(path), method, dav.authorization(), headers, upload, uploadSize, maximum, receive)
  }
  fun collection(prefix: String): WebDavReply {
    val dav = requireNotNull(profile)
    return exchange(dav.copy(targetPath = prefix).url().newBuilder().addPathSegment("").build(), "MKCOL", dav.authorization())
  }
  // 29/3: PROPFIND Depth 1 of a folder; a 207 body streams to `receive` (at most `maximum`).
  fun propfind(folder: String, body: ByteArray, maximum: Long, receive: (ByteArray, Int) -> Unit): WebDavReply {
    val dav = requireNotNull(profile)
    return exchange(dav.url(folder).newBuilder().addPathSegment("").build(), "PROPFIND", dav.authorization(), mapOf("Depth" to "1"),
      body.inputStream(), body.size.toLong(), maximum, receive, contentType = "application/xml; charset=utf-8")
  }
  // REST APIs (Dropbox, OneDrive, Yandex): method defaults to POST, body always read. A mutation's received status stays its ACK even if its body is lost;
  // a read's interrupted body is a failure. `collect` keeps a 200 body (at most `maximum`, bounded to 64 KiB).
  fun call(url: okhttp3.HttpUrl, authorization: String?, mutation: Boolean, headers: Map<String, String> = emptyMap(),
    upload: InputStream? = null, uploadSize: Long = 0, maximum: Long = 65536, collect: Boolean = false,
    contentType: String = "application/octet-stream", receive: ((ByteArray, Int) -> Unit)? = null, method: String = "POST"): WebDavReply {
    if (collect && maximum > 65536) throw FilesFailure("invalid_request")
    return exchange(url, method, authorization, headers, upload, uploadSize, maximum, receive, Rest(mutation, collect), contentType)
  }
  private class Rest(val mutation: Boolean, val collect: Boolean)

  private fun exchange(url: okhttp3.HttpUrl, method: String, authorization: String?, headers: Map<String, String> = emptyMap(),
    upload: InputStream? = null, uploadSize: Long = 0, maximum: Long = 65536,
    receive: ((ByteArray, Int) -> Unit)? = null, rest: Rest? = null, contentType: String = "application/octet-stream"): WebDavReply {
    currentNetwork()
    if (uploadSize < 0 || maximum < 0) throw FilesFailure("invalid_request")
    val body = upload?.let { input -> object : RequestBody() {
      override fun contentType() = contentType.toMediaType()
      override fun contentLength() = uploadSize
      override fun isOneShot() = true
      override fun writeTo(sink: BufferedSink) {
        val bytes = ByteArray(262144); var count = 0L
        var lastCheckNs = System.nanoTime()
        while (true) {
          if (cancelled) throw FilesFailure("cancelled")
          if (networkLost) throw FilesFailure(if (allowCellular) "connection_unavailable" else "wifi_required")
          val now = System.nanoTime()
          if (now - lastCheckNs >= CHECK_INTERVAL_NS) {
            currentNetwork(); lastCheckNs = now
          }
          val size = input.read(bytes)
          if (size < 0) break
          if (size == 0) continue
          if (size.toLong() > uploadSize - count) throw FilesFailure("source_changed")
          sink.write(bytes, 0, size); count += size
        }
        if (count != uploadSize) throw FilesFailure("source_changed")
        currentNetwork()
      }
    } }
    val request = Request.Builder().url(url).apply { authorization?.let { header("Authorization", it) } }
    headers.forEach { (key, value) -> request.header(key, value) }
    // WebDAV methods with no payload still use an explicit empty body where OkHttp requires one.
    request.method(method, body ?: if (method in setOf("PUT", "POST", "PATCH", "PROPPATCH", "REPORT")) EmptyBody else null)
    val call = client.newCall(request.build())
    if (cancelled) throw FilesFailure("cancelled")
    if (networkLost) throw FilesFailure(if (allowCellular) "connection_unavailable" else "wifi_required")
    active.add(call)
    if (cancelled || networkLost) {
      active.remove(call)
      call.cancel()
      throw FilesFailure(if (cancelled) "cancelled" else if (allowCellular) "connection_unavailable" else "wifi_required")
    }
    var registered = false
    try {
      currentNetwork()
      acquireNetworkCallback()
      registered = true
      currentNetwork()
      call.execute().use { response ->
        if (rest != null) return restReply(response, rest, maximum, receive)
        val streamed = (method == "GET" && response.code == 200) || (method == "PROPFIND" && response.code == 207)
        if (!streamed) return WebDavReply(response.code, 0, "")
        val digest = MessageDigest.getInstance("SHA-256"); var count = 0L
        response.body?.byteStream()?.use { input ->
          val bytes = ByteArray(262144)
          var lastCheckNs = System.nanoTime()
          while (true) {
            if (cancelled) throw FilesFailure("cancelled")
            if (networkLost) throw FilesFailure(if (allowCellular) "connection_unavailable" else "wifi_required")
            val now = System.nanoTime()
            if (now - lastCheckNs >= CHECK_INTERVAL_NS) {
              currentNetwork(); lastCheckNs = now
            }
            val size = input.read(bytes)
            if (size < 0) break
            if (size == 0) continue
            if (size.toLong() > maximum - count) throw FilesFailure("review_required")
            receive?.invoke(bytes, size); digest.update(bytes, 0, size); count += size
          }
        }
        currentNetwork()
        return WebDavReply(response.code, count, AndroidWebDavProfile.encode(digest.digest()))
      }
    } catch (error: FilesFailure) { throw error }
    catch (_: java.io.IOException) {
      val code = when {
        cancelled -> "cancelled"
        networkLost -> if (allowCellular) "connection_unavailable" else "wifi_required"
        else -> "connection_unavailable"
      }
      throw FilesFailure(code)
    }
    finally {
      if (registered) releaseNetworkCallback()
      active.remove(call)
    }
  }
  // Only a 200 body reaches `receive` (a REST download); error bodies stay bounded diagnostics.
  private fun restReply(response: okhttp3.Response, rest: Rest, maximum: Long, receive: ((ByteArray, Int) -> Unit)?): WebDavReply {
    val limit = if (response.code == 200) maximum else 65536L
    val keep = rest.collect || response.code !in 200..299
    val location = if (response.code in setOf(301, 302, 303, 307, 308)) response.header("Location") else null
    val digest = MessageDigest.getInstance("SHA-256"); val kept = java.io.ByteArrayOutputStream(); var count = 0L
    try {
      response.body?.byteStream()?.use { input ->
        val bytes = ByteArray(262144)
        var lastCheckNs = System.nanoTime()
        while (true) {
          if (cancelled || networkLost) {
            if (rest.mutation) return WebDavReply(response.code, count, "", kept.toByteArray(), location)
            throw FilesFailure(if (cancelled) "cancelled" else if (allowCellular) "connection_unavailable" else "wifi_required")
          }
          val now = System.nanoTime()
          if (now - lastCheckNs >= CHECK_INTERVAL_NS) {
            currentNetwork(); lastCheckNs = now
          }
          val size = input.read(bytes)
          if (size < 0) break
          if (size == 0) continue
          if (size.toLong() > limit - count) {
            // A mutation's ACK stands; its oversized diagnostic body is simply dropped.
            if (rest.mutation) return WebDavReply(response.code, count, "", location = location) else throw FilesFailure("review_required")
          }
          if (response.code == 200) receive?.invoke(bytes, size)
          digest.update(bytes, 0, size); if (keep) kept.write(bytes, 0, size); count += size
        }
      }
      currentNetwork()
    } catch (error: java.io.IOException) {
      if (rest.mutation) return WebDavReply(response.code, count, "", kept.toByteArray(), location)
      throw error
    }
    return WebDavReply(response.code, count, AndroidWebDavProfile.encode(digest.digest()), kept.toByteArray(), location)
  }
  companion object {
    private const val CHECK_INTERVAL_NS = 500_000_000L
    private val EmptyBody = object : RequestBody() {
      override fun contentType() = "application/octet-stream".toMediaType()
      override fun contentLength() = 0L
      override fun writeTo(sink: BufferedSink) {}
    }
    fun require(reply: WebDavReply, vararg codes: Int) {
      if (reply.status in codes) return
      throw FilesFailure(when (reply.status) { 401, 403 -> "webdav_auth"; 507 -> "disk_full"; 412 -> "conflict"; else -> "webdav_response" })
    }
  }
}
