package com.kloda.sync

import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

internal class AndroidWebDavParallelExecutor(maxConcurrency: Int) {
  private val limit = maxOf(1, maxConcurrency)
  private val stateLock = Object()
  private var availablePermits = limit
  private val inFlightKeys = mutableSetOf<String>()
  private var fatal: Throwable? = null
  private var nonFatal: String? = null
  private val threadIndex = AtomicInteger(1)
  private val pool = if (limit > 1) {
    Executors.newFixedThreadPool(limit) { runnable ->
      Thread(runnable, "kloda-webdav-worker-${threadIndex.getAndIncrement()}").apply { isDaemon = true }
    }
  } else null

  val errorCode: String?
    get() = synchronized(stateLock) { nonFatal }

  fun submit(conflictKey: String? = null, heavy: Boolean = false, task: () -> Unit) {
    if (limit <= 1) {
      try {
        task()
      } catch (error: Throwable) {
        if (isFatal(error)) throw error
        synchronized(stateLock) { nonFatal = (error as FilesFailure).code }
      }
      return
    }
    val cost = if (heavy) limit else 1
    val key = conflictKey?.takeIf { it.isNotEmpty() }
    synchronized(stateLock) {
      while (fatal == null && (availablePermits < cost || (key != null && key in inFlightKeys))) {
        stateLock.wait()
      }
      fatal?.let { throw it }
      availablePermits -= cost
      if (key != null) inFlightKeys.add(key)
    }
    try {
      requireNotNull(pool).execute {
        try {
          task()
        } catch (error: Throwable) {
          synchronized(stateLock) {
            if (isFatal(error)) {
              if (fatal == null) fatal = error
            } else {
              nonFatal = (error as FilesFailure).code
            }
            stateLock.notifyAll()
          }
        } finally {
          synchronized(stateLock) {
            availablePermits += cost
            if (key != null) inFlightKeys.remove(key)
            stateLock.notifyAll()
          }
        }
      }
    } catch (error: Throwable) {
      synchronized(stateLock) {
        availablePermits += cost
        if (key != null) inFlightKeys.remove(key)
        stateLock.notifyAll()
      }
      throw error
    }
  }

  fun awaitAll() {
    val activePool = pool
    if (activePool != null) {
      activePool.shutdown()
      var interrupted = false
      while (true) {
        try {
          if (activePool.awaitTermination(1, TimeUnit.HOURS)) break
        } catch (_: InterruptedException) {
          interrupted = true
        }
      }
      if (interrupted) Thread.currentThread().interrupt()
    }
    synchronized(stateLock) { fatal }?.let { throw it }
  }

  companion object {
    const val HEAVY_THRESHOLD_BYTES = 16L * 1024L * 1024L
    private val FATAL_CODES = setOf(
      "cancelled", "settings_changed", "connection_unavailable", "storage_failure", "local_storage_full"
    )

    private fun isFatal(error: Throwable): Boolean = when {
      error is FilesFailure -> error.code in FATAL_CODES
      error is SecurityException -> true
      error is android.database.sqlite.SQLiteException -> true
      error is Exception && isLocalStorageFull(error) -> true
      else -> true
    }
  }
}
