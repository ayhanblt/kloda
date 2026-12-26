package com.kloda.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class AndroidWebDavParallelExecutorTest {
  @Test
  fun smallItems_runUpToMaxConcurrency() {
    val executor = AndroidWebDavParallelExecutor(3)
    val allEntered = CountDownLatch(3)
    val current = AtomicInteger(0)
    val peak = AtomicInteger(0)

    repeat(3) { index ->
      executor.submit(conflictKey = "file-$index.jpg", heavy = false) {
        val active = current.incrementAndGet()
        peak.accumulateAndGet(active, ::maxOf)
        allEntered.countDown()
        assertTrue("Expected 3 concurrent workers", allEntered.await(5, TimeUnit.SECONDS))
        current.decrementAndGet()
      }
    }
    executor.awaitAll()
    assertEquals(3, peak.get())
  }

  @Test
  fun heavyItem_runsExclusively() {
    val executor = AndroidWebDavParallelExecutor(3)
    val active = AtomicInteger(0)
    val overlapWhileHeavy = AtomicBoolean(false)
    val heavyActive = AtomicBoolean(false)

    executor.submit(conflictKey = "small-1.jpg", heavy = false) {
      val c = active.incrementAndGet()
      if (heavyActive.get() && c > 1) overlapWhileHeavy.set(true)
      Thread.sleep(60)
      active.decrementAndGet()
    }
    executor.submit(conflictKey = "video.mp4", heavy = true) {
      heavyActive.set(true)
      val c = active.incrementAndGet()
      if (c > 1) overlapWhileHeavy.set(true)
      Thread.sleep(80)
      active.decrementAndGet()
      heavyActive.set(false)
    }
    executor.submit(conflictKey = "small-2.jpg", heavy = false) {
      val c = active.incrementAndGet()
      if (heavyActive.get() && c > 1) overlapWhileHeavy.set(true)
      Thread.sleep(40)
      active.decrementAndGet()
    }
    executor.awaitAll()
    assertEquals(false, overlapWhileHeavy.get())
  }

  @Test
  fun identicalConflictKey_neverOverlaps() {
    val executor = AndroidWebDavParallelExecutor(3)
    val keyActive = AtomicInteger(0)
    val overlap = AtomicBoolean(false)

    repeat(3) {
      executor.submit(conflictKey = "img_0001.jpg", heavy = false) {
        if (keyActive.incrementAndGet() > 1) overlap.set(true)
        Thread.sleep(50)
        keyActive.decrementAndGet()
      }
    }
    executor.awaitAll()
    assertEquals(false, overlap.get())
  }

  @Test
  fun fatalError_drainsActiveWorkersAndPreservesFirstFatal() {
    val executor = AndroidWebDavParallelExecutor(3)
    val workerStarted = CountDownLatch(1)
    val workerFinished = AtomicBoolean(false)
    val firstFailed = CountDownLatch(1)

    var thrown: FilesFailure? = null
    try {
      executor.submit(conflictKey = "b.jpg") {
        workerStarted.countDown()
        assertTrue(firstFailed.await(5, TimeUnit.SECONDS))
        Thread.sleep(60)
        workerFinished.set(true)
      }
      assertTrue(workerStarted.await(5, TimeUnit.SECONDS))
      executor.submit(conflictKey = "a.jpg") {
        firstFailed.countDown()
        throw FilesFailure("connection_unavailable")
      }
      assertTrue(firstFailed.await(5, TimeUnit.SECONDS))
      Thread.sleep(20)
      executor.submit(conflictKey = "c.jpg") { Thread.sleep(10) }
      executor.awaitAll()
    } catch (error: FilesFailure) {
      thrown = error
    } finally {
      runCatching { executor.awaitAll() }
    }
    assertEquals("connection_unavailable", thrown?.code)
    assertTrue("Active worker must finish before awaitAll returns", workerFinished.get())
  }

  @Test
  fun nonFatalError_recordsErrorCodeAndContinues() {
    val executor = AndroidWebDavParallelExecutor(2)
    val completed = AtomicInteger(0)

    executor.submit(conflictKey = "bad.jpg") { throw FilesFailure("conflict") }
    executor.submit(conflictKey = "good.jpg") {
      Thread.sleep(20)
      completed.incrementAndGet()
    }
    executor.awaitAll()
    assertEquals("conflict", executor.errorCode)
    assertEquals(1, completed.get())
  }

  @Test
  fun serialFallback_handlesNonFatalAndFatalIdentically() {
    val executor = AndroidWebDavParallelExecutor(1)
    val completed = AtomicInteger(0)

    executor.submit(conflictKey = "bad.jpg") { throw FilesFailure("conflict") }
    executor.submit(conflictKey = "good.jpg") { completed.incrementAndGet() }
    assertEquals("conflict", executor.errorCode)
    assertEquals(1, completed.get())

    var thrown: FilesFailure? = null
    try {
      executor.submit(conflictKey = "fatal.jpg") { throw FilesFailure("connection_unavailable") }
    } catch (error: FilesFailure) {
      thrown = error
    }
    assertEquals("connection_unavailable", thrown?.code)
  }
}
