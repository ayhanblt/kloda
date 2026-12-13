package com.kloda.sync

import android.security.keystore.KeyProperties
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class KlodaPairingPlatformTest {
    @Test
    fun classifyHardwareSecurity_acceptsStrongboxTeeAndUnknownSecureOnApi31Plus() {
        assertEquals(
            "strongbox" to null,
            KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = 31,
                securityLevel = KeyProperties.SECURITY_LEVEL_STRONGBOX,
                isInsideSecureHardware = false,
            ),
        )
        assertEquals(
            "hardware_tee" to null,
            KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = 34,
                securityLevel = KeyProperties.SECURITY_LEVEL_TRUSTED_ENVIRONMENT,
                isInsideSecureHardware = false,
            ),
        )
        assertEquals(
            "secure_hardware" to null,
            KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = 31,
                securityLevel = KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE,
                isInsideSecureHardware = false,
            ),
        )
    }

    @Test
    fun classifyHardwareSecurity_rejectsSoftwareAndUnknownWithDiagnosticOnApi31Plus() {
        assertEquals(
            "native_unsupported" to "unsupported_security_level:${KeyProperties.SECURITY_LEVEL_SOFTWARE}",
            KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = 33,
                securityLevel = KeyProperties.SECURITY_LEVEL_SOFTWARE,
                isInsideSecureHardware = true,
            ),
        )
        assertEquals(
            "native_unsupported" to "unsupported_security_level:${KeyProperties.SECURITY_LEVEL_UNKNOWN}",
            KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = 33,
                securityLevel = KeyProperties.SECURITY_LEVEL_UNKNOWN,
                isInsideSecureHardware = true,
            ),
        )
    }

    @Test
    fun classifyHardwareSecurity_usesInsideSecureHardwareBeforeApi31() {
        assertEquals(
            "secure_hardware" to null,
            KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = 30,
                securityLevel = KeyProperties.SECURITY_LEVEL_SOFTWARE,
                isInsideSecureHardware = true,
            ),
        )
        assertEquals(
            "native_unsupported" to "not_inside_secure_hardware",
            KlodaPairingKeyPolicy.classifyHardwareSecurity(
                sdkInt = 29,
                securityLevel = KeyProperties.SECURITY_LEVEL_UNKNOWN_SECURE,
                isInsideSecureHardware = false,
            ),
        )
    }

    @Test
    fun validateKeyAttributes_acceptsExpectedP256SignKeyAndDiagnosesMismatches() {
        assertNull(
            KlodaPairingKeyPolicy.validateKeyAttributes(
                keySize = 256,
                origin = KeyProperties.ORIGIN_GENERATED,
                purposes = KeyProperties.PURPOSE_SIGN,
                isUserAuthenticationRequired = false,
                digests = setOf(KeyProperties.DIGEST_SHA256),
            ),
        )
        assertEquals(
            "invalid_key_size",
            KlodaPairingKeyPolicy.validateKeyAttributes(
                keySize = 384,
                origin = KeyProperties.ORIGIN_GENERATED,
                purposes = KeyProperties.PURPOSE_SIGN,
                isUserAuthenticationRequired = false,
                digests = setOf(KeyProperties.DIGEST_SHA256),
            ),
        )
        assertEquals(
            "invalid_origin",
            KlodaPairingKeyPolicy.validateKeyAttributes(
                keySize = 256,
                origin = KeyProperties.ORIGIN_IMPORTED,
                purposes = KeyProperties.PURPOSE_SIGN,
                isUserAuthenticationRequired = false,
                digests = setOf(KeyProperties.DIGEST_SHA256),
            ),
        )
        assertEquals(
            "invalid_purposes",
            KlodaPairingKeyPolicy.validateKeyAttributes(
                keySize = 256,
                origin = KeyProperties.ORIGIN_GENERATED,
                purposes = KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY,
                isUserAuthenticationRequired = false,
                digests = setOf(KeyProperties.DIGEST_SHA256),
            ),
        )
        assertEquals(
            "user_auth_required",
            KlodaPairingKeyPolicy.validateKeyAttributes(
                keySize = 256,
                origin = KeyProperties.ORIGIN_GENERATED,
                purposes = KeyProperties.PURPOSE_SIGN,
                isUserAuthenticationRequired = true,
                digests = setOf(KeyProperties.DIGEST_SHA256),
            ),
        )
        assertEquals(
            "invalid_digests",
            KlodaPairingKeyPolicy.validateKeyAttributes(
                keySize = 256,
                origin = KeyProperties.ORIGIN_GENERATED,
                purposes = KeyProperties.PURPOSE_SIGN,
                isUserAuthenticationRequired = false,
                digests = setOf(KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA512),
            ),
        )
    }
}
