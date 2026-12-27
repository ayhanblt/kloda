package com.kloda.sync

import android.content.Context
import android.os.ParcelFileDescriptor
import java.util.UUID

internal data class FtpsProfileCapture(val profile: AndroidFtpsProfile, val context: String)

// Native-only custody owner; source and OS-route authority are separate mandatory checks.
internal class AndroidFtpsProfiles(context: Context, private val journal: AndroidFtpsJournal) {
  private val vault = AndroidFtpsVault(context)
  fun save(target: FtpsTarget, password: String): AndroidFtpsProfile = synchronized(AndroidSyncJournal.sourceLock) {
    val profile = AndroidFtpsProfile(target.copy(profileGeneration = UUID.randomUUID().toString(),
      credentialGeneration = UUID.randomUUID().toString()), password)
    profile.validate()
    vault.read() // Do not overwrite unreadable custody or rotate its known context.
    journal.prepareProfile(profile.target)
    vault.write(profile)
    journal.confirmProfile(profile.target)
    profile
  }
  fun capture(): FtpsProfileCapture? = synchronized(AndroidSyncJournal.sourceLock) {
    val profile = vault.read()
    if (profile == null) {
      if (journal.hasProfile()) throw FtpsFailure("storage_failure")
      return@synchronized null
    }
    if (!journal.profileCurrent(profile.target)) throw FtpsFailure("context_changed")
    FtpsProfileCapture(profile, journal.context())
  }
  fun current(value: FtpsProfileCapture): Boolean = synchronized(AndroidSyncJournal.sourceLock) {
    journal.context() == value.context && journal.profileCurrent(value.profile.target) && vault.read() == value.profile
  }
  fun publishBound(job: FtpsUpload, snapshot: ParcelFileDescriptor, socket: ParcelFileDescriptor, connect: (String, Int) -> Int,
    currentSourceAndRoute: () -> Boolean, completedSource: () -> Boolean = currentSourceAndRoute) = socket.use {
    val captured = capture() ?: throw FtpsFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw FtpsFailure("context_changed")
    val startGen = journal.mutationGeneration()
    AndroidFtpsPublication.runBound(journal, job, snapshot, captured.profile.password, it, connect,
      current = { journal.mutationGeneration() == startGen && currentSourceAndRoute() },
      completed = { current(captured) && completedSource() })
  }
  fun markIssue(job: FtpsUpload, code: Int) { runCatching { journal.markIssue(job, code) } }
  fun validateAndInsert(job: FtpsUpload) {
    val captured = capture() ?: throw FtpsFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw FtpsFailure("context_changed")
    AndroidFtpsPublication.request(job, captured.profile.password)
    journal.insert(job)
  }
  fun transferSession(handle: Long, job: FtpsUpload, snapshot: ParcelFileDescriptor, connect: (String, Int) -> Int,
    currentSourceAndRoute: () -> Boolean): LanNativeTransferResult {
    val captured = capture() ?: throw FtpsFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw FtpsFailure("context_changed")
    val startGen = journal.mutationGeneration()
    return AndroidFtpsPublication.transferSession(handle, journal, job, snapshot, captured.profile.password, connect) {
      journal.mutationGeneration() == startGen && currentSourceAndRoute()
    }
  }
  fun completeJob(job: FtpsUpload, completedSource: () -> Boolean) {
    val captured = capture() ?: throw FtpsFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw FtpsFailure("context_changed")
    journal.complete(job) { current(captured) && completedSource() }
  }
  fun openSession(job: FtpsUpload, socket: ParcelFileDescriptor, connect: (String, Int) -> Int,
    currentSourceAndRoute: () -> Boolean): Long {
    val captured = capture() ?: throw FtpsFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw FtpsFailure("context_changed")
    val startGen = journal.mutationGeneration()
    return AndroidFtpsPublication.openSession(journal, job, captured.profile.password, socket, connect) {
      journal.mutationGeneration() == startGen && currentSourceAndRoute()
    }
  }
  fun publishSession(handle: Long, job: FtpsUpload, snapshot: ParcelFileDescriptor, connect: (String, Int) -> Int,
    currentSourceAndRoute: () -> Boolean, completedSource: () -> Boolean = currentSourceAndRoute,
    alreadyInserted: Boolean = false, allowPreAckRetry: Boolean = false): SessionPublishResult {
    val captured = capture() ?: throw FtpsFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw FtpsFailure("context_changed")
    val startGen = journal.mutationGeneration()
    return AndroidFtpsPublication.runSession(handle, journal, job, snapshot, captured.profile.password, connect,
      current = { journal.mutationGeneration() == startGen && currentSourceAndRoute() },
      completed = { current(captured) && completedSource() },
      alreadyInserted = alreadyInserted, allowPreAckRetry = allowPreAckRetry)
  }
}
