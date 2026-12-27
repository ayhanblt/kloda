package com.kloda.sync

import android.content.Context
import android.os.ParcelFileDescriptor
import java.util.UUID

internal data class SmbProfileCapture(val profile: AndroidSmbProfile, val context: String)

// Native-only custody owner; source and OS-route authority are separate mandatory checks.
internal class AndroidSmbProfiles(context: Context, private val journal: AndroidSmbJournal) {
  private val vault = AndroidSmbVault(context)
  fun save(target: SmbTarget, password: String): AndroidSmbProfile = synchronized(AndroidSyncJournal.sourceLock) {
    val profile = AndroidSmbProfile(target.copy(profileGeneration = UUID.randomUUID().toString(),
      credentialGeneration = UUID.randomUUID().toString()), password)
    profile.validate()
    vault.read() // Do not overwrite unreadable custody or rotate its known context.
    journal.prepareProfile(profile.target)
    vault.write(profile)
    journal.confirmProfile(profile.target)
    profile
  }
  fun capture(): SmbProfileCapture? = synchronized(AndroidSyncJournal.sourceLock) {
    val profile = vault.read()
    if (profile == null) {
      if (journal.hasProfile()) throw SmbFailure("storage_failure")
      return@synchronized null
    }
    if (!journal.profileCurrent(profile.target)) throw SmbFailure("context_changed")
    SmbProfileCapture(profile, journal.context())
  }
  fun current(value: SmbProfileCapture): Boolean = synchronized(AndroidSyncJournal.sourceLock) {
    journal.context() == value.context && journal.profileCurrent(value.profile.target) && vault.read() == value.profile
  }
  fun publishBound(job: SmbUpload, snapshot: ParcelFileDescriptor, socket: ParcelFileDescriptor,
    currentSourceAndRoute: () -> Boolean, completedSource: () -> Boolean = currentSourceAndRoute) = socket.use {
    val captured = capture() ?: throw SmbFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw SmbFailure("context_changed")
    val startGen = journal.mutationGeneration()
    AndroidSmbPublication.runBound(journal, job, snapshot, captured.profile.password, it,
      current = { journal.mutationGeneration() == startGen && currentSourceAndRoute() },
      completed = { current(captured) && completedSource() })
  }
  fun markIssue(job: SmbUpload, code: Int) { runCatching { journal.markIssue(job, code) } }
  fun validateAndInsert(job: SmbUpload) {
    val captured = capture() ?: throw SmbFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw SmbFailure("context_changed")
    AndroidSmbPublication.request(job, captured.profile.password)
    journal.insert(job)
  }
  fun transferSession(handle: Long, job: SmbUpload, snapshot: ParcelFileDescriptor,
    currentSourceAndRoute: () -> Boolean): LanNativeTransferResult {
    val captured = capture() ?: throw SmbFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw SmbFailure("context_changed")
    val startGen = journal.mutationGeneration()
    return AndroidSmbPublication.transferSession(handle, journal, job, snapshot, captured.profile.password) {
      journal.mutationGeneration() == startGen && currentSourceAndRoute()
    }
  }
  fun completeJob(job: SmbUpload, completedSource: () -> Boolean) {
    val captured = capture() ?: throw SmbFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw SmbFailure("context_changed")
    journal.complete(job) { current(captured) && completedSource() }
  }
  fun openSession(job: SmbUpload, socket: ParcelFileDescriptor, currentSourceAndRoute: () -> Boolean): Long {
    val captured = capture() ?: throw SmbFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw SmbFailure("context_changed")
    val startGen = journal.mutationGeneration()
    return AndroidSmbPublication.openSession(journal, job, captured.profile.password, socket) {
      journal.mutationGeneration() == startGen && currentSourceAndRoute()
    }
  }
  fun publishSession(handle: Long, job: SmbUpload, snapshot: ParcelFileDescriptor,
    currentSourceAndRoute: () -> Boolean, completedSource: () -> Boolean = currentSourceAndRoute,
    alreadyInserted: Boolean = false, allowPreAckRetry: Boolean = false): SessionPublishResult {
    val captured = capture() ?: throw SmbFailure("profile_missing")
    if (job.target != captured.profile.target || job.context != captured.context) throw SmbFailure("context_changed")
    val startGen = journal.mutationGeneration()
    return AndroidSmbPublication.runSession(handle, journal, job, snapshot, captured.profile.password,
      current = { journal.mutationGeneration() == startGen && currentSourceAndRoute() },
      completed = { current(captured) && completedSource() },
      alreadyInserted = alreadyInserted, allowPreAckRetry = allowPreAckRetry)
  }
}
