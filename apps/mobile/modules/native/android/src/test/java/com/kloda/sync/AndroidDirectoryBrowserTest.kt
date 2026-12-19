package com.kloda.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class AndroidDirectoryBrowserTest {
  @Test
  fun normalizeRelativePath_acceptsValidPathsAndTrimsOuterSlashes() {
    assertEquals("Cache", AndroidDirectoryBrowser.normalizeRelativePath("Cache"))
    assertEquals("Work/tmp", AndroidDirectoryBrowser.normalizeRelativePath("/Work/tmp/"))
    assertEquals("a/b/c.txt", AndroidDirectoryBrowser.normalizeRelativePath("a/b/c.txt"))
  }

  @Test
  fun normalizeRelativePath_rejectsEmptyTraversalBackslashControlAndOversized() {
    val invalid = listOf(
      "",
      "/",
      "///",
      "a//b",
      ".",
      "..",
      "a/./b",
      "a/../b",
      "../secret",
      "a\\b",
      "bad\u0000name",
      "bad\nname",
      "x".repeat(4097)
    )
    for (candidate in invalid) {
      try {
        AndroidDirectoryBrowser.normalizeRelativePath(candidate)
        fail("Expected backup_path_rejected for '$candidate'")
      } catch (error: FilesFailure) {
        assertEquals("backup_path_rejected", error.code)
      }
    }
  }

  @Test
  fun normalizeRelativePath_checksUtf8ByteLength() {
    val twoByteEach = "é".repeat(2049) // 4098 UTF-8 bytes
    try {
      AndroidDirectoryBrowser.normalizeRelativePath(twoByteEach)
      fail("Expected backup_path_rejected for >4096 UTF-8 bytes")
    } catch (error: FilesFailure) {
      assertEquals("backup_path_rejected", error.code)
    }
  }

  @Test
  fun normalizeBrowsePath_allowsRootAndRejectsTraversal() {
    assertEquals("", AndroidDirectoryBrowser.normalizeBrowsePath(""))
    assertEquals("", AndroidDirectoryBrowser.normalizeBrowsePath("/"))
    assertEquals("Work/Docs", AndroidDirectoryBrowser.normalizeBrowsePath("/Work/Docs/"))
    try {
      AndroidDirectoryBrowser.normalizeBrowsePath("Work/../Private")
      fail("Expected backup_path_rejected")
    } catch (error: FilesFailure) {
      assertEquals("backup_path_rejected", error.code)
    }
  }

  @Test
  fun isExcluded_matchesExactAndDescendantsOnly() {
    val excluded = setOf("Cache", "Work/tmp")
    assertTrue(AndroidDirectoryBrowser.isExcluded("Cache", excluded))
    assertTrue(AndroidDirectoryBrowser.isExcluded("Cache/sub/file.bin", excluded))
    assertTrue(AndroidDirectoryBrowser.isExcluded("Work/tmp", excluded))
    assertTrue(AndroidDirectoryBrowser.isExcluded("Work/tmp/a.txt", excluded))

    assertFalse(AndroidDirectoryBrowser.isExcluded("Cache2", excluded))
    assertFalse(AndroidDirectoryBrowser.isExcluded("Cache2/file.bin", excluded))
    assertFalse(AndroidDirectoryBrowser.isExcluded("Work", excluded))
    assertFalse(AndroidDirectoryBrowser.isExcluded("Work/tmp2/a.txt", excluded))
    assertFalse(AndroidDirectoryBrowser.isExcluded("Cache", emptySet()))
  }

  @Test
  fun normalizeExclusionList_deduplicatesAndSorts() {
    val result = AndroidDirectoryBrowser.normalizeExclusionList(
      listOf("/Work/tmp/", "Cache", "Work/tmp", "Alpha")
    )
    assertEquals(listOf("Alpha", "Cache", "Work/tmp"), result)
  }

  @Test
  fun sortEntries_placesDirectoriesFirstThenSortedByName() {
    val entries = listOf(
      AndroidDirectoryBrowser.DirectoryEntry("z.txt", "z.txt", false, 10, 1, "text/plain"),
      AndroidDirectoryBrowser.DirectoryEntry("beta", "beta", true, 0, 1, "vnd.android.document/directory"),
      AndroidDirectoryBrowser.DirectoryEntry("A.txt", "A.txt", false, 20, 1, "text/plain"),
      AndroidDirectoryBrowser.DirectoryEntry("Alpha", "Alpha", true, 0, 1, "vnd.android.document/directory")
    )
    assertEquals(
      listOf("Alpha", "beta", "A.txt", "z.txt"),
      AndroidDirectoryBrowser.sortEntries(entries).map { it.name }
    )
  }

  @Test
  fun initialDocumentId_mapsPresetsByApiLevel() {
    assertEquals("primary:Documents", DirectoryPickerContract.initialDocumentId("documents", 26))
    assertEquals("primary:DCIM/Camera", DirectoryPickerContract.initialDocumentId("dcim", 29))
    assertEquals("primary:WhatsApp/Media", DirectoryPickerContract.initialDocumentId("whatsapp", 29))
    assertEquals(
      "primary:Android/media/com.whatsapp/WhatsApp/Media",
      DirectoryPickerContract.initialDocumentId("whatsapp", 30)
    )
    assertNull(DirectoryPickerContract.initialDocumentId("unknown", 34))
    assertNull(DirectoryPickerContract.initialDocumentId(null, 34))
  }
}
