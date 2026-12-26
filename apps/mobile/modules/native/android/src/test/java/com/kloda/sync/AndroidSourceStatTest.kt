package com.kloda.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidSourceStatTest {
  @Test
  fun isReliableTimestamp_acceptsNanosecondsAndOldCoarseTimestamps() {
    val withMtimeNsec = SourceFileStat(dev = 1, ino = 2, size = 100, mtimeSec = 1700000000, mtimeNsec = 500, ctimeSec = 1700000000, ctimeNsec = 0)
    assertTrue(withMtimeNsec.isReliableTimestamp(nowSec = 1700000000))

    val withCtimeNsec = SourceFileStat(dev = 1, ino = 2, size = 100, mtimeSec = 1700000000, mtimeNsec = 0, ctimeSec = 1700000000, ctimeNsec = 42)
    assertTrue(withCtimeNsec.isReliableTimestamp(nowSec = 1700000000))

    val freshCoarse = SourceFileStat(dev = 1, ino = 2, size = 100, mtimeSec = 1700000000, mtimeNsec = 0, ctimeSec = 1700000000, ctimeNsec = 0)
    assertFalse(freshCoarse.isReliableTimestamp(nowSec = 1700000001))
    assertFalse(freshCoarse.isReliableTimestamp(nowSec = 1700000002))
    assertTrue(freshCoarse.isReliableTimestamp(nowSec = 1700000003))

    val oldCoarseFreshCtime = SourceFileStat(dev = 1, ino = 2, size = 100, mtimeSec = 1699999000, mtimeNsec = 0, ctimeSec = 1700000000, ctimeNsec = 0)
    assertFalse(oldCoarseFreshCtime.isReliableTimestamp(nowSec = 1700000001))
    assertTrue(oldCoarseFreshCtime.isReliableTimestamp(nowSec = 1700000003))

    val missingMtime = SourceFileStat(dev = 1, ino = 2, size = 100, mtimeSec = 0, mtimeNsec = 0, ctimeSec = 0, ctimeNsec = 0)
    assertFalse(missingMtime.isReliableTimestamp(nowSec = 1700000000))
  }

  @Test
  fun equality_detectsMetadataChanges() {
    val base = SourceFileStat(dev = 1, ino = 2, size = 100, mtimeSec = 1700000000, mtimeNsec = 10, ctimeSec = 1700000000, ctimeNsec = 20)
    assertEquals(base, base.copy())
    assertNotEquals(base, base.copy(ino = 3))
    assertNotEquals(base, base.copy(size = 101))
    assertNotEquals(base, base.copy(mtimeNsec = 11))
    assertNotEquals(base, base.copy(ctimeNsec = 21))
  }
}
