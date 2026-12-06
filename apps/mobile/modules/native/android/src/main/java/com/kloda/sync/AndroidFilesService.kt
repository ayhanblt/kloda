package com.kloda.sync

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.wifi.WifiManager
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** Only a visible UI request may start this non-exported, non-restarting service. */
class AndroidFilesService : Service() {
  @Volatile private var retiring = false
  private var wakeLock: PowerManager.WakeLock? = null
  private var wifiLock: WifiManager.WifiLock? = null
  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    activate()
  }

  private fun acquireLocks() {
    runCatching {
      if (wakeLock?.isHeld != true) {
        val power = getSystemService(PowerManager::class.java)
        wakeLock = power?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "kloda:backup-sync")?.apply {
          setReferenceCounted(false)
          acquire(6L * 60L * 60L * 1000L)
        }
      }
    }
    runCatching {
      if (wifiLock?.isHeld != true) {
        val wifi = applicationContext.getSystemService(WifiManager::class.java)
        val mode = if (Build.VERSION.SDK_INT >= 29) WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        else @Suppress("DEPRECATION") WifiManager.WIFI_MODE_FULL_HIGH_PERF
        wifiLock = wifi?.createWifiLock(mode, "kloda:backup-wifi")?.apply {
          setReferenceCounted(false)
          acquire()
        }
      }
    }
  }

  private fun releaseLocks() {
    runCatching { wakeLock?.let { if (it.isHeld) it.release() } }
    wakeLock = null
    runCatching { wifiLock?.let { if (it.isHeld) it.release() } }
    wifiLock = null
  }

  private fun activate() {
    try {
      val manager = getSystemService(NotificationManager::class.java)
      if (Build.VERSION.SDK_INT >= 26) manager.createNotificationChannel(
        NotificationChannel(CHANNEL, getString(R.string.kloda_backup_channel), NotificationManager.IMPORTANCE_LOW))
      val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(this, CHANNEL) else Notification.Builder(this)
      val open = packageManager.getLaunchIntentForPackage(packageName)
      val notification = builder.setSmallIcon(R.drawable.ic_stat_kloda)
        .setColor(0xFF9A6640.toInt())
        .setContentTitle(getString(R.string.kloda_backup_title))
        .setContentText(getString(R.string.kloda_backup_body)).setOngoing(true).setOnlyAlertOnce(true)
        .apply { open?.let { setContentIntent(PendingIntent.getActivity(this@AndroidFilesService, 0, it,
          PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)) } }
        .build()
      if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
      else startForeground(NOTIFICATION, notification)
      acquireLocks()
      synchronized(gate) {
        val request = current
        if (retiring || request == null || request.stopped) {
          request?.takeIf { it.service == null }?.let { it.stopped = true; it.ready.countDown() }
          retiring = true
          releaseLocks()
          stopSelf()
        }
        else { request.service = this; request.ready.countDown() }
      }
    } catch (_: Exception) {
      releaseLocks()
      synchronized(gate) { current?.let { it.stopped = true; it.ready.countDown() } }
      stopSelf()
    }
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!running()) activate()
    return START_NOT_STICKY
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    interrupt()
    stopSelf()
  }

  override fun onDestroy() {
    interrupt()
    releaseLocks()
    stopForeground(STOP_FOREGROUND_REMOVE)
    super.onDestroy()
  }

  private fun interrupt() = synchronized(gate) {
    retiring = true
    releaseLocks()
    holders.clear()
    if (current?.service === this) {
      current?.stopped = true
      current = null
      // Never join JNI or journal work on the Android main thread.
      AndroidPairingRuntime.files?.requestPause()
      AndroidWebDavRuntime.onServiceInterrupted()
      AndroidSmbRuntime.onServiceInterrupted()
      AndroidSftpRuntime.onServiceInterrupted()
      AndroidFtpsRuntime.onServiceInterrupted()
    }
  }

  companion object {
    private const val CHANNEL = "kloda-backup"
    private const val NOTIFICATION = 2701
    private val gate = Any()
    private val holders = mutableSetOf<String>()
    private class Request {
      val ready = CountDownLatch(1)
      @Volatile var service: AndroidFilesService? = null
      @Volatile var stopped = false
    }
    @Volatile private var current: Request? = null

    internal fun running(): Boolean = current?.let { !it.stopped && it.service != null } == true
    internal fun hasHolder(holder: String): Boolean = synchronized(gate) { holder in holders && current?.stopped != true }

    internal fun acquire(context: Context, holder: String = "pc") {
      val (request, start) = synchronized(gate) {
        holders.add(holder)
        val existing = current
        if (existing != null && !existing.stopped) existing to false
        else Request().also { current = it } to true
      }
      if (request.service != null && !request.stopped) return
      try {
        if (start) {
          val intent = Intent(context, AndroidFilesService::class.java)
          if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
        }
        if (!request.ready.await(4, TimeUnit.SECONDS) || request.stopped || request.service == null)
          throw FilesFailure("background_unavailable")
      } catch (_: Exception) {
        release(holder)
        throw FilesFailure("background_unavailable")
      }
    }

    internal fun release(holder: String = "pc") {
      val service = synchronized(gate) {
        holders.remove(holder)
        if (holders.isNotEmpty()) return
        current?.let {
          it.stopped = true; current = null; it.ready.countDown()
          it.service?.also { service -> service.retiring = true }
        }
      }
      service?.stopSelf()
    }

    internal fun stop() = release("pc")
  }
}
