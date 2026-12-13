package com.kloda.sync

import android.content.Context
import android.os.UserManager
import android.content.pm.PackageManager
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyInfo
import android.security.keystore.KeyProperties
import android.security.keystore.StrongBoxUnavailableException
import android.util.Log
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec

/** Pure hardware-key policy checks, extracted for JVM unit testing without Android KeyStore. */
internal object KlodaPairingKeyPolicy {
    fun validateKeyAttributes(
        keySize: Int,
        origin: Int,
        purposes: Int,
        isUserAuthenticationRequired: Boolean,
        digests: Set<String>,
    ): String? {
        if (keySize != 256) return "invalid_key_size"
        if (origin != KeyProperties.ORIGIN_GENERATED) return "invalid_origin"
        if (purposes != KeyProperties.PURPOSE_SIGN) return "invalid_purposes"
        if (isUserAuthenticationRequired) return "user_auth_required"
        if (digests != setOf(KeyProperties.DIGEST_SHA256)) return "invalid_digests"
        return null
    }

    fun classifyHardwareSecurity(
        sdkInt: Int,
        securityLevel: Int,
        isInsideSecureHardware: Boolean,
    ): Pair<String, String?> {
        if (sdkInt >= 31) {
            return when (securityLevel) {
                KeyProperties.SECURITY_LEVEL_STRONGBOX -> "strongbox" to null
                KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT -> "hardware_tee" to null
                // Upgraded Keymaster HAL devices (e.g. Xiaomi/MIUI Android 12+) report UNKNOWN_SECURE (-2) for hardware-backed keys.
                KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE -> "secure_hardware" to null
                else -> "native_unsupported" to "unsupported_security_level:$securityLevel"
            }
        }
        return if (isInsideSecureHardware) {
            "secure_hardware" to null
        } else {
            "native_unsupported" to "not_inside_secure_hardware"
        }
    }
}

/** Native JNI object only: this is not an Expo module or a JS signing API. */
internal class KlodaPairingPlatform(context: Context) {
    companion object {
        private const val TAG = "KlodaPairing"
        @Volatile
        var lastFailureReason: String? = null
            private set
    }

    private val applicationContext = context.applicationContext
    private val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    private var alias: String? = null
    private var privateKey: PrivateKey? = null
    private val routes = NativeLanRoutes(applicationContext)

    fun nativeRouteSnapshot(peer: String): String = routes.snapshot(peer)
    fun nativeNetworkClass(unused: String): String {
        require(unused.isEmpty())
        val connectivity = applicationContext.getSystemService(android.net.ConnectivityManager::class.java)
            ?: return "none"
        return NativeLanRoutes.networkClass(connectivity)
    }
    fun nativeDirectory(unused: String): String {
        require(unused.isEmpty())
        return java.io.File(applicationContext.noBackupFilesDir, "pairing").absolutePath
    }
    @Synchronized fun nativeClose(unused: String): String {
        require(unused.isEmpty())
        try {
            routes.close()
        } finally {
            privateKey = null
            alias = null
        }
        return "closed"
    }

    private fun requireUnlocked() {
        val manager = applicationContext.getSystemService(UserManager::class.java)
            ?: throw IllegalStateException("identity_unavailable")
        check(manager.isUserUnlocked) { "identity_unavailable" }
    }

    @Synchronized fun nativeCreateIdentity(tag: String): String = open(tag, true)
    @Synchronized fun nativeOpenIdentity(tag: String): String = open(tag, false)

    private fun recordFailure(reason: String, code: String): String {
        lastFailureReason = reason
        Log.w(TAG, "open failed: reason=$reason")
        return code
    }

    private fun open(tag: String, create: Boolean): String {
        if (!tag.matches(Regex("com\\.kloda\\.pairing\\.v1\\.[0-9a-f]{64}"))) {
            return recordFailure("invalid_tag_format", "identity_unavailable")
        }
        if (alias != null && alias != tag) {
            return recordFailure("alias_mismatch", "identity_unavailable")
        }
        return try {
            requireUnlocked()
            if (!store.containsAlias(tag)) {
                if (!create) return recordFailure("missing_alias", "continuity_lost")
                generate(tag)
            }
            val key = store.getKey(tag, null) as? PrivateKey
                ?: return recordFailure("missing_private_key", "identity_unavailable")
            val info = KeyFactory.getInstance("EC", "AndroidKeyStore").getKeySpec(key, KeyInfo::class.java)
            val attrFailure = KlodaPairingKeyPolicy.validateKeyAttributes(
                keySize = info.keySize,
                origin = info.origin,
                purposes = info.purposes,
                isUserAuthenticationRequired = info.isUserAuthenticationRequired,
                digests = info.digests.toSet(),
            )
            if (attrFailure != null) return recordFailure(attrFailure, "native_unsupported")
            val securityLevel = if (Build.VERSION.SDK_INT >= 31) info.securityLevel else KeyProperties.SECURITY_LEVEL_UNKNOWN
            @Suppress("DEPRECATION")
            val insideSecureHardware = info.isInsideSecureHardware
            val (hardware, securityFailure) = KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = Build.VERSION.SDK_INT,
                securityLevel = securityLevel,
                isInsideSecureHardware = insideSecureHardware,
            )
            if (securityFailure != null) return recordFailure(securityFailure, hardware)
            val public = store.getCertificate(tag)?.publicKey as? ECPublicKey
                ?: return recordFailure("missing_public_key", "identity_unavailable")
            val expected = java.security.AlgorithmParameters.getInstance("EC").apply {
                init(ECGenParameterSpec("secp256r1"))
            }.getParameterSpec(java.security.spec.ECParameterSpec::class.java)
            if (public.params.order != expected.order || public.params.generator != expected.generator ||
                public.params.curve != expected.curve || public.params.cofactor != expected.cofactor) {
                return recordFailure("invalid_ec_params", "native_unsupported")
            }
            alias = tag
            privateKey = key
            lastFailureReason = null
            hardware
        } catch (error: Exception) {
            recordFailure("exception:${error::class.java.simpleName}", "identity_unavailable")
        }
    }

    private fun generate(tag: String) {
        if (Build.VERSION.SDK_INT >= 28 && applicationContext.packageManager.hasSystemFeature(PackageManager.FEATURE_STRONGBOX_KEYSTORE)) {
            try { generateKey(tag, true); return }
            catch (_: StrongBoxUnavailableException) {
                // Only creation may choose another hardware implementation. Never replace a key.
                if (store.containsAlias(tag)) throw IllegalStateException("identity_unavailable")
            }
        }
        generateKey(tag, false)
    }

    private fun generateKey(tag: String, strongBox: Boolean) {
        val builder = KeyGenParameterSpec.Builder(tag, KeyProperties.PURPOSE_SIGN)
            .setAlgorithmParameterSpec(ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(false)
        if (Build.VERSION.SDK_INT >= 28) {
            builder.setIsStrongBoxBacked(strongBox)
            // AfterFirstUnlock background backup support; CE storage + UserManager.isUserUnlocked protects BFU.
            builder.setUnlockedDeviceRequired(false)
        }
        KeyPairGenerator.getInstance("EC", "AndroidKeyStore").apply { initialize(builder.build()) }.generateKeyPair()
    }

    @Synchronized fun nativePublicSpki(unused: ByteArray): ByteArray {
        require(unused.isEmpty())
        val tag = alias ?: throw IllegalStateException("identity_unavailable")
        return store.getCertificate(tag)?.publicKey?.encoded ?: throw IllegalStateException("identity_unavailable")
    }

    @Synchronized fun nativeSign(message: ByteArray): ByteArray {
        require(message.size in 1..4096)
        requireUnlocked()
        val key = privateKey ?: throw IllegalStateException("identity_unavailable")
        return Signature.getInstance("SHA256withECDSA").run { initSign(key); update(message); sign() }
    }
}
