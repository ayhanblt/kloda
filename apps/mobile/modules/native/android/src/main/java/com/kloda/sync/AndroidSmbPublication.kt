package com.kloda.sync

import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

// Loaded only by its native owner from the bundled pinned library; no JS entry point.
internal object SmbNativeEngine {
  @JvmStatic external fun readBound(json: String, output: Int, socket: Int, receipt: SmbNativeReceipt): Int
  @JvmStatic external fun publishBound(json: String, snapshot: Int, socket: Int, receipt: SmbNativeReceipt): Int
  @JvmStatic external fun publish(json: String, snapshot: Int, receipt: SmbNativeReceipt): Int
  @JvmStatic external fun openSession(json: String, socket: Int, receipt: SmbNativeReceipt): Long
  @JvmStatic external fun publishSession(handle: Long, json: String, snapshot: Int, receipt: SmbNativeReceipt): Int
  @JvmStatic external fun closeSession(handle: Long): Int
}
internal interface SmbNativeReceipt { fun onEvent(event: Int, bytes: Long): Int }
internal object AndroidSmbPublication {
  fun run(journal: AndroidSmbJournal, job: SmbUpload, snapshot: ParcelFileDescriptor, password: String, current: () -> Boolean) {
    execute(journal, job, snapshot, password, current, null, current)
  }
  fun runBound(journal: AndroidSmbJournal, job: SmbUpload, snapshot: ParcelFileDescriptor, password: String,
    socket: ParcelFileDescriptor, current: () -> Boolean, completed: () -> Boolean = current) = socket.use {
    execute(journal, job, snapshot, password, current, it, completed)
  }
  fun openSession(journal: AndroidSmbJournal, job: SmbUpload, password: String,
    socket: ParcelFileDescriptor, current: () -> Boolean): Long = socket.use {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SmbFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    val wire = try { it.detachFd() } catch (_: Exception) { throw SmbFailure("snapshot_io_failed") }
    val receipt = object : SmbNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0 && journal.mutationGeneration() == startGen && current()) 0 else 1
      } catch (_: Exception) { 1 }
    }
    val handle = try { SmbNativeEngine.openSession(json, wire, receipt) }
      catch (_: UnsatisfiedLinkError) {
        ParcelFileDescriptor.adoptFd(wire).close()
        throw SmbFailure("engine_unavailable")
      }
    if (handle <= 0L) throw SmbFailure("native_${if (handle < 0L) -handle else 3}")
    handle
  }
  fun closeSession(handle: Long) {
    if (handle > 0L) runCatching { SmbNativeEngine.closeSession(handle) }
  }
  fun transferSession(handle: Long, journal: AndroidSmbJournal, job: SmbUpload, snapshot: ParcelFileDescriptor,
    password: String, current: () -> Boolean): LanNativeTransferResult {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SmbFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    val file = try { ParcelFileDescriptor.dup(snapshot.fileDescriptor).detachFd() }
      catch (_: Exception) { runCatching { journal.markIssue(job, 2) }; throw SmbFailure("snapshot_io_failed") }
    var hadWireAck = false
    val receipt = object : SmbNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0) { if (journal.mutationGeneration() == startGen && current()) 0 else 1 }
        else { hadWireAck = true; journal.record(job, event, bytes); 0 }
      } catch (_: Exception) { 1 }
    }
    val result = try { SmbNativeEngine.publishSession(handle, json, file, receipt) }
      catch (_: UnsatisfiedLinkError) {
        ParcelFileDescriptor.adoptFd(file).close()
        runCatching { journal.markIssue(job, 8) }; throw SmbFailure("engine_unavailable")
      }
    return LanNativeTransferResult(result, hadWireAck)
  }
  fun runSession(handle: Long, journal: AndroidSmbJournal, job: SmbUpload, snapshot: ParcelFileDescriptor,
    password: String, current: () -> Boolean, completed: () -> Boolean = current,
    alreadyInserted: Boolean = false, allowPreAckRetry: Boolean = false): SessionPublishResult {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SmbFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    if (!alreadyInserted) journal.insert(job)
    val file = try { ParcelFileDescriptor.dup(snapshot.fileDescriptor).detachFd() }
      catch (_: Exception) { runCatching { journal.markIssue(job, 2) }; throw SmbFailure("snapshot_io_failed") }
    var hadWireAck = false
    val receipt = object : SmbNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0) { if (journal.mutationGeneration() == startGen && current()) 0 else 1 }
        else { hadWireAck = true; journal.record(job, event, bytes); 0 }
      } catch (_: Exception) { 1 }
    }
    val result = try { SmbNativeEngine.publishSession(handle, json, file, receipt) }
      catch (_: UnsatisfiedLinkError) {
        ParcelFileDescriptor.adoptFd(file).close()
        runCatching { journal.markIssue(job, 8) }; throw SmbFailure("engine_unavailable")
      }
    if (result != 0) {
      if (allowPreAckRetry && !hadWireAck && result == 3) {
        return SessionPublishResult(hadWireAck = false, retryNeeded = true)
      }
      runCatching { journal.markIssue(job, result) }
      throw SmbFailure("native_$result")
    }
    try { journal.complete(job, completed) }
    catch (error: Exception) { runCatching { journal.markIssue(job, 4) }; throw error }
    return SessionPublishResult(hadWireAck)
  }
  fun request(job: SmbUpload, password: String): String {
    job.validate()
    if (password.toByteArray().size > 4096 || password.contains('\u0000')) throw SmbFailure("invalid_request")
    val hash = Base64.decode(job.sha256, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    if (hash.size != 32) throw SmbFailure("invalid_request")
    val path = if (job.target.root.isEmpty()) job.relativePath else job.target.root + "/" + job.relativePath
    return JSONObject().put("address", job.target.address).put("port", job.target.port).put("share", job.target.share)
      .put("username", job.target.username).put("password", password).put("domain", job.target.domain)
      .put("operationId", job.id).put("finalPath", path).put("size", job.size.toString())
      .put("sha256", JSONArray(hash.map { it.toInt() and 255 })).put("responseTimeoutMs", 5000).toString()
  }
  private fun execute(journal: AndroidSmbJournal, job: SmbUpload, snapshot: ParcelFileDescriptor, password: String,
    current: () -> Boolean, socket: ParcelFileDescriptor?, completed: () -> Boolean) {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SmbFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    journal.insert(job)
    val transferred = try { ParcelFileDescriptor.dup(snapshot.fileDescriptor).detachFd() }
      catch (error: Exception) { runCatching { journal.markIssue(job, 2) }; throw SmbFailure("snapshot_io_failed") }
    val connected = try { socket?.detachFd() }
      catch (error: Exception) {
        ParcelFileDescriptor.adoptFd(transferred).close()
        runCatching { journal.markIssue(job, 2) }; throw SmbFailure("snapshot_io_failed")
      }
    val receipt = object : SmbNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0) { if (journal.mutationGeneration() == startGen && current()) 0 else 1 }
        else { journal.record(job, event, bytes); 0 }
      } catch (error: Exception) { 1 }
    }
    val result = try {
      if (connected != null) SmbNativeEngine.publishBound(json, transferred, connected, receipt)
      else SmbNativeEngine.publish(json, transferred, receipt)
    } catch (error: UnsatisfiedLinkError) {
      ParcelFileDescriptor.adoptFd(transferred).close()
      if (connected != null) ParcelFileDescriptor.adoptFd(connected).close()
      runCatching { journal.markIssue(job, 8) }
      throw SmbFailure("engine_unavailable")
    }
    if (result != 0) { runCatching { journal.markIssue(job, result) }; throw SmbFailure("native_$result") }
    try { journal.complete(job, completed) }
    catch (error: Exception) { runCatching { journal.markIssue(job, 4) }; throw error }
  }
}
