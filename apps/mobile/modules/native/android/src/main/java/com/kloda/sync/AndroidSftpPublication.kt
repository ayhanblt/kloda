package com.kloda.sync

import android.os.Looper
import android.os.ParcelFileDescriptor
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

internal object SftpNativeEngine {
  @JvmStatic external fun readBound(json: String, output: Int, socket: Int, receipt: SftpNativeReceipt): Int
  @JvmStatic external fun publishBound(json: String, snapshot: Int, socket: Int, receipt: SftpNativeReceipt): Int
  @JvmStatic external fun probeFingerprint(address: String, port: Int, socket: Int): String
  @JvmStatic external fun openSession(json: String, socket: Int, receipt: SftpNativeReceipt): Long
  @JvmStatic external fun publishSession(handle: Long, json: String, snapshot: Int, receipt: SftpNativeReceipt): Int
  @JvmStatic external fun closeSession(handle: Long): Int
}
internal interface SftpNativeReceipt { fun onEvent(event: Int, bytes: Long): Int }
internal data class SessionPublishResult(val hadWireAck: Boolean, val retryNeeded: Boolean = false)
internal data class LanNativeTransferResult(val nativeCode: Int, val hadWireAck: Boolean, val cause: Exception? = null)
internal object AndroidSftpPublication {
  fun request(job: SftpUpload, password: String): String {
    job.validate()
    if (password.toByteArray().size > 4096 || password.contains('\u0000')) throw SftpFailure("invalid_request")
    val hash = Base64.decode(job.sha256, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
    if (hash.size != 32) throw SftpFailure("invalid_request")
    return JSONObject().put("address", job.target.address).put("port", job.target.port).put("fingerprint", job.target.fingerprint)
      .put("root", job.target.root).put("username", job.target.username).put("password", password)
      .put("operationId", job.id).put("finalPath", job.relativePath).put("size", job.size.toString())
      .put("sha256", JSONArray(hash.map { it.toInt() and 255 })).put("responseTimeoutMs", 5000).toString()
  }
  fun openSession(journal: AndroidSftpJournal, job: SftpUpload, password: String,
    socket: ParcelFileDescriptor, current: () -> Boolean): Long = socket.use {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SftpFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    val wire = try { it.detachFd() } catch (_: Exception) { throw SftpFailure("snapshot_io_failed") }
    val receipt = object : SftpNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0 && journal.mutationGeneration() == startGen && current()) 0 else 1
      } catch (_: Exception) { 1 }
    }
    val handle = try { SftpNativeEngine.openSession(json, wire, receipt) }
      catch (_: UnsatisfiedLinkError) {
        ParcelFileDescriptor.adoptFd(wire).close()
        throw SftpFailure("engine_unavailable")
      }
    if (handle <= 0L) throw SftpFailure("native_${if (handle < 0L) -handle else 8}")
    handle
  }
  fun closeSession(handle: Long) {
    if (handle > 0L) runCatching { SftpNativeEngine.closeSession(handle) }
  }
  fun transferSession(handle: Long, journal: AndroidSftpJournal, job: SftpUpload, snapshot: ParcelFileDescriptor,
    password: String, current: () -> Boolean): LanNativeTransferResult {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SftpFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    val file = try { ParcelFileDescriptor.dup(snapshot.fileDescriptor).detachFd() }
      catch (_: Exception) { runCatching { journal.markIssue(job, 2) }; throw SftpFailure("snapshot_io_failed") }
    var hadWireAck = false
    val receipt = object : SftpNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0) { if (journal.mutationGeneration() == startGen && current()) 0 else 1 }
        else { hadWireAck = true; journal.record(job, event, bytes); 0 }
      } catch (_: Exception) { 1 }
    }
    val result = try { SftpNativeEngine.publishSession(handle, json, file, receipt) }
      catch (_: UnsatisfiedLinkError) {
        ParcelFileDescriptor.adoptFd(file).close()
        runCatching { journal.markIssue(job, 8) }; throw SftpFailure("engine_unavailable")
      }
    return LanNativeTransferResult(result, hadWireAck)
  }
  fun runSession(handle: Long, journal: AndroidSftpJournal, job: SftpUpload, snapshot: ParcelFileDescriptor,
    password: String, current: () -> Boolean, completed: () -> Boolean = current,
    alreadyInserted: Boolean = false, allowPreAckRetry: Boolean = false): SessionPublishResult {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SftpFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    if (!alreadyInserted) journal.insert(job)
    val file = try { ParcelFileDescriptor.dup(snapshot.fileDescriptor).detachFd() }
      catch (_: Exception) { runCatching { journal.markIssue(job, 2) }; throw SftpFailure("snapshot_io_failed") }
    var hadWireAck = false
    val receipt = object : SftpNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0) { if (journal.mutationGeneration() == startGen && current()) 0 else 1 }
        else { hadWireAck = true; journal.record(job, event, bytes); 0 }
      } catch (_: Exception) { 1 }
    }
    val result = try { SftpNativeEngine.publishSession(handle, json, file, receipt) }
      catch (_: UnsatisfiedLinkError) {
        ParcelFileDescriptor.adoptFd(file).close()
        runCatching { journal.markIssue(job, 8) }; throw SftpFailure("engine_unavailable")
      }
    if (result != 0) {
      if (allowPreAckRetry && !hadWireAck && result == 8) {
        return SessionPublishResult(hadWireAck = false, retryNeeded = true)
      }
      runCatching { journal.markIssue(job, result) }
      throw SftpFailure("native_$result")
    }
    try { journal.complete(job, completed) }
    catch (error: Exception) { runCatching { journal.markIssue(job, 4) }; throw error }
    return SessionPublishResult(hadWireAck)
  }
  fun runBound(journal: AndroidSftpJournal, job: SftpUpload, snapshot: ParcelFileDescriptor, password: String,
    socket: ParcelFileDescriptor, current: () -> Boolean, completed: () -> Boolean = current) = socket.use {
    if (Looper.myLooper() == Looper.getMainLooper()) throw SftpFailure("worker_required")
    val json = request(job, password)
    val startGen = journal.mutationGeneration()
    journal.insert(job)
    val file = try { ParcelFileDescriptor.dup(snapshot.fileDescriptor).detachFd() }
      catch (_: Exception) { runCatching { journal.markIssue(job, 2) }; throw SftpFailure("snapshot_io_failed") }
    val wire = try { it.detachFd() } catch (_: Exception) {
      ParcelFileDescriptor.adoptFd(file).close(); runCatching { journal.markIssue(job, 2) }; throw SftpFailure("snapshot_io_failed")
    }
    val receipt = object : SftpNativeReceipt {
      override fun onEvent(event: Int, bytes: Long): Int = try {
        if (event == 0) { if (journal.mutationGeneration() == startGen && current()) 0 else 1 }
        else { journal.record(job, event, bytes); 0 }
      } catch (_: Exception) { 1 }
    }
    val result = try { SftpNativeEngine.publishBound(json, file, wire, receipt) }
      catch (_: UnsatisfiedLinkError) {
        ParcelFileDescriptor.adoptFd(file).close(); ParcelFileDescriptor.adoptFd(wire).close()
        runCatching { journal.markIssue(job, 8) }; throw SftpFailure("engine_unavailable")
      }
    if (result != 0) { runCatching { journal.markIssue(job, result) }; throw SftpFailure("native_$result") }
    try { journal.complete(job, completed) }
    catch (error: Exception) { runCatching { journal.markIssue(job, 4) }; throw error }
  }
}
