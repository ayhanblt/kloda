package com.kloda.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidBackupSinceTest {
  @Test
  fun photosTimestampPrefersDateTakenThenModifiedThenAdded() {
    val taken = 1_766_000_000_123L
    val modSec = 1_765_000_000L
    val addSec = 1_764_000_000L

    assertEquals(taken, AndroidPhotosSources.effectiveTimestampMs(taken, modSec, addSec))
    assertEquals(modSec * 1000L, AndroidPhotosSources.effectiveTimestampMs(null, modSec, addSec))
    assertEquals(modSec * 1000L, AndroidPhotosSources.effectiveTimestampMs(0L, modSec, addSec))
    assertEquals(addSec * 1000L, AndroidPhotosSources.effectiveTimestampMs(0L, 0L, addSec))
    assertEquals(addSec * 1000L, AndroidPhotosSources.effectiveTimestampMs(null, null, addSec))
    assertNull(AndroidPhotosSources.effectiveTimestampMs(null, 0L, 0L))
    assertNull(AndroidPhotosSources.effectiveTimestampMs(-1L, -2L, -3L))
  }

  @Test
  fun photosTimestampHandlesOverflowSafely() {
    assertEquals(Long.MAX_VALUE, AndroidPhotosSources.effectiveTimestampMs(null, Long.MAX_VALUE, null))
    assertEquals(Long.MAX_VALUE, AndroidPhotosSources.effectiveTimestampMs(null, null, Long.MAX_VALUE))
  }

  @Test
  fun photosFilterHandlesBoundaryAndMissingTimestamps() {
    val cutoff = 1_766_000_000_000L
    assertTrue(AndroidPhotosSources.matchesBackupSince(null, null, null, null))
    assertTrue(AndroidPhotosSources.matchesBackupSince(cutoff - 1L, null, null, null))
    assertTrue(AndroidPhotosSources.matchesBackupSince(null, 0L, 0L, cutoff))
    assertTrue(AndroidPhotosSources.matchesBackupSince(cutoff, null, null, cutoff))
    assertTrue(AndroidPhotosSources.matchesBackupSince(cutoff + 1L, null, null, cutoff))
    assertFalse(AndroidPhotosSources.matchesBackupSince(cutoff - 1L, cutoff / 1000L + 10L, null, cutoff))
    assertTrue(AndroidPhotosSources.matchesBackupSince(0L, cutoff / 1000L, null, cutoff))
    assertFalse(AndroidPhotosSources.matchesBackupSince(0L, cutoff / 1000L - 1L, null, cutoff))
  }

  @Test
  fun safFilterIncludesUnknownOrNonPositiveLastModified() {
    val cutoff = 1_766_000_000_000L
    assertTrue(AndroidSafSourceScanner.matchesBackupSince(cutoff - 1000L, null))
    assertTrue(AndroidSafSourceScanner.matchesBackupSince(0L, cutoff))
    assertTrue(AndroidSafSourceScanner.matchesBackupSince(-100L, cutoff))
    assertTrue(AndroidSafSourceScanner.matchesBackupSince(cutoff, cutoff))
    assertTrue(AndroidSafSourceScanner.matchesBackupSince(cutoff + 1L, cutoff))
    assertFalse(AndroidSafSourceScanner.matchesBackupSince(cutoff - 1L, cutoff))
  }
}
