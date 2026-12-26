package com.kloda.sync

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AndroidFastResumeCacheTest {
  @Test
  fun isReliableRevision_requiresPositiveModifiedTimestamp() {
    assertFalse(AndroidPhotosSources.isReliableRevision(""))
    assertFalse(AndroidPhotosSources.isReliableRevision("100:0"))
    assertFalse(AndroidPhotosSources.isReliableRevision("100:-1"))
    assertFalse(AndroidPhotosSources.isReliableRevision("abc"))
    assertFalse(AndroidPhotosSources.isReliableRevision("100:"))
    assertTrue(AndroidPhotosSources.isReliableRevision("100:1700000000"))
    assertTrue(AndroidPhotosSources.isReliableRevision("0:1700000000000"))
  }

  @Test
  fun revisionKey_changesWhenPhotoMetadataChanges() {
    val base = PhotoSourceMetadata(
      sourceDeviceId = "dev-1",
      assetId = "asset-1",
      name = "IMG_0001.JPG",
      mimeType = "image/jpeg",
      albums = listOf(PhotoAlbum("a1", "Trips")),
      favorite = false
    )
    val k1 = AndroidPhotosSources.revisionKey("1024:1700000000", base)
    val k1Repeat = AndroidPhotosSources.revisionKey("1024:1700000000", base)
    assertEquals(k1, k1Repeat)

    val kFav = AndroidPhotosSources.revisionKey("1024:1700000000", base.copy(favorite = true))
    assertNotEquals(k1, kFav)

    val kAlbum = AndroidPhotosSources.revisionKey("1024:1700000000", base.copy(albums = listOf(PhotoAlbum("a2", "Family"))))
    assertNotEquals(k1, kAlbum)

    val kName = AndroidPhotosSources.revisionKey("1024:1700000000", base.copy(name = "IMG_0001_renamed.JPG"))
    assertNotEquals(k1, kName)

    val kRev = AndroidPhotosSources.revisionKey("1024:1700000001", base)
    assertNotEquals(k1, kRev)
  }
}
