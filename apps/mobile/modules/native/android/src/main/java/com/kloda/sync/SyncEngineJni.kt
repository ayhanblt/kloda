package com.kloda.sync

/**
 * Thin JNI entry points for the pure Sans-IO `kloda_sync_engine` core (ADR0030).
 *
 * On Android devices/emulators, always loads unified `libkloda_core.so`.
 * On desktop JVM unit tests, loads the host cdylib specified by `kloda.syncEngine.hostLibPath`.
 */
internal object SyncEngineJni {
  init {
    val vmName = System.getProperty("java.vm.name").orEmpty()
    val runtimeName = System.getProperty("java.runtime.name").orEmpty()
    val isAndroid = vmName.contains("Dalvik", ignoreCase = true) ||
      runtimeName.contains("Android", ignoreCase = true)
    val hostLib = System.getProperty("kloda.syncEngine.hostLibPath").orEmpty()
    if (!isAndroid && hostLib.isNotEmpty()) {
      System.load(hostLib)
    } else {
      System.loadLibrary("kloda_core")
    }
  }

  @JvmStatic external fun create(input: ByteArray): Long
  @JvmStatic external fun nextAction(handle: Long): ByteArray?
  @JvmStatic external fun reportOutcome(handle: Long, input: ByteArray): Int
  @JvmStatic external fun destroy(handle: Long): Int
  @JvmStatic external fun eval(input: ByteArray): ByteArray?
}
