use super::{identity, windows_encoding, HardwareSigner, Identity, WindowsKeyProvider};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use ring::digest::{digest, SHA256};
use std::{
    ptr,
    sync::{Arc, Mutex},
};
use windows_sys::{
    core::PCWSTR,
    Win32::{
        Foundation::{
            NTE_BAD_ALGID, NTE_BAD_KEYSET, NTE_DEVICE_NOT_FOUND, NTE_NOT_SUPPORTED,
            TBS_E_TPM_NOT_FOUND, TPM_20_E_ASYMMETRIC, TPM_20_E_CURVE, TPM_20_E_ECC_CURVE,
            TPM_20_E_SCHEME,
        },
        Security::Cryptography::*,
    },
};

// Windows 11 PCP KSP sets NCRYPT_TPM12_PROVIDER (0x0001_0000) alongside NCRYPT_PCP_SIGNATURE_KEY.
const NCRYPT_TPM12_PROVIDER_FLAG: u32 = 0x0001_0000;

// NCrypt handles are process-owned opaque integers, not COM/thread-affine pointers.
// The key and its provider remain owned together; field order frees key first.
// All post-publication key access is serialized; Arc drain precedes destruction.
struct Owned(NCRYPT_HANDLE);
impl Drop for Owned {
    fn drop(&mut self) {
        if self.0 != 0 {
            unsafe {
                NCryptFreeObject(self.0);
            }
        }
    }
}
struct Handles {
    key: Owned,
    _provider: Owned,
}
struct TpmKey(Mutex<Handles>);
impl HardwareSigner for TpmKey {
    fn sign_native(&self, message: &[u8]) -> Result<Vec<u8>> {
        let hash = digest(&SHA256, message);
        let handles = self
            .0
            .lock()
            .map_err(|_| PairingError::IdentityUnavailable)?;
        let mut raw = [0u8; 64];
        let mut written = 0;
        // CNG ECDSA signs the prehash with no padding, returning IEEE P1363 r||s.
        // Only certificate TBS and rustls CertificateVerify reach this native trait.
        status_raw(unsafe {
            NCryptSignHash(
                handles.key.0,
                ptr::null(),
                hash.as_ref().as_ptr(),
                32,
                raw.as_mut_ptr(),
                64,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        })
        .map_err(|f| f.err)?;
        if written != 64 {
            return Err(PairingError::IdentityUnavailable);
        }
        windows_encoding::signature_der(&raw)
    }
}

struct Failure {
    op: Option<Operation>,
    err: PairingError,
    win32: Option<u32>,
    fallback: bool,
}

impl Failure {
    fn record_and_err(self) -> PairingError {
        diagnostic::record(self.op, self.err, self.win32);
        self.err
    }
}

fn encode_name(tag: &str) -> Result<[u16; 86]> {
    // Internal ASCII alias is 21 prefix bytes plus 64 hex bytes; retain a NUL.
    let mut name = [0u16; 86];
    for (index, unit) in tag.encode_utf16().enumerate() {
        *name
            .get_mut(index)
            .filter(|_| index < 85)
            .ok_or(PairingError::IdentityUnavailable)? = unit;
    }
    Ok(name)
}

pub(super) fn open(tag: &str, create: bool, provider: WindowsKeyProvider) -> Result<Identity> {
    let name = encode_name(tag)?;
    match (provider, create) {
        (WindowsKeyProvider::Tpm, false) => open_tpm(&name, false).map_err(Failure::record_and_err),
        (WindowsKeyProvider::Tpm, true) => match open_tpm(&name, true) {
            Ok(id) => Ok(id),
            Err(failure) if failure.fallback => {
                open_software_ksp(&name, true).map_err(Failure::record_and_err)
            }
            Err(failure) => Err(failure.record_and_err()),
        },
        (WindowsKeyProvider::SoftwareKsp, _) => {
            open_software_ksp(&name, create).map_err(Failure::record_and_err)
        }
    }
}

fn open_tpm(name: &[u16; 86], create: bool) -> std::result::Result<Identity, Failure> {
    let mut provider = Owned(0);
    status(
        unsafe { NCryptOpenStorageProvider(&mut provider.0, MS_PLATFORM_CRYPTO_PROVIDER, 0) },
        Operation::IdentityOpenProvider,
    )?;
    require_handle(&provider, Operation::IdentityOpenProvider)?;
    let implementation = dword(&provider, NCRYPT_IMPL_TYPE_PROPERTY, Operation::IdentityProviderProperty)?;
    if implementation & NCRYPT_IMPL_HARDWARE_FLAG == 0
        || implementation & (NCRYPT_IMPL_SOFTWARE_FLAG | NCRYPT_IMPL_VIRTUAL_ISOLATION_FLAG) != 0
    {
        return Err(Failure {
            op: Some(Operation::IdentityProviderProperty),
            err: PairingError::NativeUnsupported,
            win32: None,
            fallback: true,
        });
    }
    let key = open_or_create_key(&provider, name, create, true)?;
    validate_tpm(&key)?;
    export_identity(provider, key, "windows_tpm")
}

fn open_software_ksp(name: &[u16; 86], create: bool) -> std::result::Result<Identity, Failure> {
    let mut provider = Owned(0);
    status(
        unsafe { NCryptOpenStorageProvider(&mut provider.0, MS_KEY_STORAGE_PROVIDER, 0) },
        Operation::IdentityOpenProvider,
    )?;
    require_handle(&provider, Operation::IdentityOpenProvider)?;
    let implementation = dword(&provider, NCRYPT_IMPL_TYPE_PROPERTY, Operation::IdentityProviderProperty)?;
    if implementation & NCRYPT_IMPL_SOFTWARE_FLAG == 0 {
        return Err(Failure {
            op: Some(Operation::IdentityProviderProperty),
            err: PairingError::NativeUnsupported,
            win32: None,
            fallback: false,
        });
    }
    let key = open_or_create_key(&provider, name, create, false)?;
    validate_software(&key)?;
    export_identity(provider, key, "windows_software_ksp")
}

fn open_or_create_key(
    provider: &Owned,
    name: &[u16; 86],
    create: bool,
    tpm: bool,
) -> std::result::Result<Owned, Failure> {
    let mut key = Owned(0);
    let opened =
        unsafe { NCryptOpenKey(provider.0, &mut key.0, name.as_ptr(), 0, NCRYPT_SILENT_FLAG) };
    if opened == NTE_BAD_KEYSET {
        if !create {
            return Err(Failure {
                op: Some(Operation::IdentityOpenKey),
                err: PairingError::ContinuityLost,
                win32: Some(opened as u32),
                fallback: false,
            });
        }
        // Release any partial failed-open handle before requesting a new one.
        drop(key);
        let created = generate(provider, name, tpm)?;
        // Reopen the persisted key so KSP populates Length and confirms round-trip persistence.
        drop(created);
        key = Owned(0);
        status(
            unsafe { NCryptOpenKey(provider.0, &mut key.0, name.as_ptr(), 0, NCRYPT_SILENT_FLAG) },
            Operation::IdentityOpenKey,
        )?;
    } else {
        status(opened, Operation::IdentityOpenKey)?;
    }
    require_handle(&key, Operation::IdentityOpenKey)?;
    Ok(key)
}

fn export_identity(
    provider: Owned,
    key: Owned,
    class: &'static str,
) -> std::result::Result<Identity, Failure> {
    let mut blob = [0u8; 72];
    let mut written = 0;
    // The only export is the ECC public blob; never request a private/opaque blob.
    status(
        unsafe {
            NCryptExportKey(
                key.0,
                0,
                BCRYPT_ECCPUBLIC_BLOB,
                ptr::null(),
                blob.as_mut_ptr(),
                72,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        },
        Operation::IdentityExportPublicKey,
    )?;
    if written != 72 {
        return Err(Failure {
            op: Some(Operation::IdentityExportPublicKey),
            err: PairingError::IdentityUnavailable,
            win32: None,
            fallback: false,
        });
    }
    let public = windows_encoding::public_spki(&blob).map_err(|err| Failure {
        op: Some(Operation::IdentityExportPublicKey),
        err,
        win32: None,
        fallback: false,
    })?;
    Ok(identity(
        public,
        Arc::new(TpmKey(Mutex::new(Handles {
            key,
            _provider: provider,
        }))),
        class,
    ))
}

fn generate(provider: &Owned, name: &[u16], tpm: bool) -> std::result::Result<Owned, Failure> {
    let mut key = Owned(0);
    // Named current-user key. No OVERWRITE, MACHINE, or VBS flags.
    // No PIN, migration password, archiving policy or user-presence UI is set.
    status(
        unsafe {
            NCryptCreatePersistedKey(
                provider.0,
                &mut key.0,
                BCRYPT_ECDSA_P256_ALGORITHM,
                name.as_ptr(),
                0,
                0,
            )
        },
        Operation::IdentityCreateKey,
    )?;
    require_handle(&key, Operation::IdentityCreateKey)?;
    set_dword(&key, NCRYPT_KEY_USAGE_PROPERTY, NCRYPT_ALLOW_SIGNING_FLAG)?;
    if tpm {
        set_dword(
            &key,
            NCRYPT_PCP_KEY_USAGE_POLICY_PROPERTY,
            NCRYPT_PCP_SIGNATURE_KEY,
        )?;
    }
    // Leaving NCRYPT_EXPORT_POLICY_PROPERTY unset creates a non-exportable key.
    // Read and reject any nonzero policy in validate* below.
    status(
        unsafe { NCryptFinalizeKey(key.0, NCRYPT_SILENT_FLAG) },
        Operation::IdentityFinalizeKey,
    )?;
    Ok(key)
}

fn validate_common_ecdsa_p256(key: &Owned) -> std::result::Result<(), Failure> {
    let mut algorithm = [0u8; 22];
    let algorithm_len = get_bounded(key, NCRYPT_ALGORITHM_PROPERTY, &mut algorithm)?;
    let utf16_eq = |bytes: &[u8], expected: &str| {
        bytes
            .chunks_exact(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .eq(expected.encode_utf16().chain(Some(0)))
    };
    let is_ecdsa_p256 = algorithm_len == 22 && utf16_eq(&algorithm[..22], "ECDSA_P256");
    let is_ecdsa_generic = algorithm_len == 12 && utf16_eq(&algorithm[..12], "ECDSA");
    if is_ecdsa_generic {
        let mut curve = [0u8; 18];
        get_exact(
            key,
            NCRYPT_ECC_CURVE_NAME_PROPERTY,
            &mut curve,
            Operation::IdentityGetProperty,
        )?;
        if !utf16_eq(&curve, "nistP256") {
            return Err(Failure {
                op: Some(Operation::IdentityGetProperty),
                err: PairingError::NativeUnsupported,
                win32: None,
                fallback: true,
            });
        }
    } else if !is_ecdsa_p256 {
        return Err(Failure {
            op: Some(Operation::IdentityGetProperty),
            err: PairingError::NativeUnsupported,
            win32: None,
            fallback: true,
        });
    }
    if dword(key, NCRYPT_LENGTH_PROPERTY, Operation::IdentityGetProperty)? != 256
        || dword(key, NCRYPT_KEY_TYPE_PROPERTY, Operation::IdentityGetProperty)? != 0
        || dword(key, NCRYPT_KEY_USAGE_PROPERTY, Operation::IdentityGetProperty)?
            != NCRYPT_ALLOW_SIGNING_FLAG
        || dword(key, NCRYPT_EXPORT_POLICY_PROPERTY, Operation::IdentityGetProperty)? != 0
    {
        return Err(Failure {
            op: Some(Operation::IdentityGetProperty),
            err: PairingError::NativeUnsupported,
            win32: None,
            fallback: true,
        });
    }
    Ok(())
}

fn validate_tpm(key: &Owned) -> std::result::Result<(), Failure> {
    validate_common_ecdsa_p256(key)?;
    let usage_policy = dword(
        key,
        NCRYPT_PCP_KEY_USAGE_POLICY_PROPERTY,
        Operation::IdentityGetProperty,
    )?;
    let valid_usage_policy = usage_policy == NCRYPT_PCP_SIGNATURE_KEY
        || usage_policy == (NCRYPT_PCP_SIGNATURE_KEY | NCRYPT_TPM12_PROVIDER_FLAG);
    if !valid_usage_policy {
        return Err(Failure {
            op: Some(Operation::IdentityGetProperty),
            err: PairingError::NativeUnsupported,
            win32: None,
            fallback: true,
        });
    }
    // PCP BOOLEAN properties are one byte (not Win32 BOOL/DWORD). ExportAllowed
    // also marks imported keys whose private material previously existed outside TPM.
    for property in [
        NCRYPT_PCP_EXPORT_ALLOWED_PROPERTY,
        NCRYPT_PCP_PASSWORD_REQUIRED_PROPERTY,
    ] {
        let mut flag = [0u8; 1];
        get_exact(key, property, &mut flag, Operation::IdentityGetProperty)?;
        if flag[0] != 0 {
            return Err(Failure {
                op: Some(Operation::IdentityGetProperty),
                err: PairingError::NativeUnsupported,
                win32: None,
                fallback: true,
            });
        }
    }
    Ok(())
}

fn validate_software(key: &Owned) -> std::result::Result<(), Failure> {
    validate_common_ecdsa_p256(key)
}

fn get_bounded(
    object: &Owned,
    property: PCWSTR,
    out: &mut [u8],
) -> std::result::Result<usize, Failure> {
    let mut written = 0;
    status(
        unsafe {
            NCryptGetProperty(
                object.0,
                property,
                out.as_mut_ptr(),
                out.len() as u32,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        },
        Operation::IdentityGetProperty,
    )?;
    let written = written as usize;
    if written == 0 || written > out.len() || written % 2 != 0 {
        return Err(Failure {
            op: Some(Operation::IdentityGetProperty),
            err: PairingError::IdentityUnavailable,
            win32: None,
            fallback: false,
        });
    }
    Ok(written)
}

fn get_exact(
    object: &Owned,
    property: PCWSTR,
    out: &mut [u8],
    op: Operation,
) -> std::result::Result<(), Failure> {
    let mut written = 0;
    status(
        unsafe {
            NCryptGetProperty(
                object.0,
                property,
                out.as_mut_ptr(),
                out.len() as u32,
                &mut written,
                NCRYPT_SILENT_FLAG,
            )
        },
        op,
    )?;
    if written as usize != out.len() {
        return Err(Failure {
            op: Some(op),
            err: PairingError::IdentityUnavailable,
            win32: None,
            fallback: false,
        });
    }
    Ok(())
}
fn dword(object: &Owned, property: PCWSTR, op: Operation) -> std::result::Result<u32, Failure> {
    let mut bytes = [0u8; 4];
    get_exact(object, property, &mut bytes, op)?;
    Ok(u32::from_le_bytes(bytes))
}
fn set_dword(key: &Owned, property: PCWSTR, value: u32) -> std::result::Result<(), Failure> {
    status(
        unsafe {
            NCryptSetProperty(
                key.0,
                property,
                value.to_le_bytes().as_ptr(),
                4,
                NCRYPT_SILENT_FLAG,
            )
        },
        Operation::IdentitySetProperty,
    )
}
fn require_handle(object: &Owned, op: Operation) -> std::result::Result<(), Failure> {
    if object.0 == 0 {
        Err(Failure {
            op: Some(op),
            err: PairingError::IdentityUnavailable,
            win32: None,
            fallback: false,
        })
    } else {
        Ok(())
    }
}
fn status_raw(code: i32) -> std::result::Result<(), Failure> {
    match code {
        0 => Ok(()),
        NTE_NOT_SUPPORTED | NTE_BAD_ALGID | NTE_DEVICE_NOT_FOUND | TBS_E_TPM_NOT_FOUND
        | TPM_20_E_ASYMMETRIC | TPM_20_E_CURVE | TPM_20_E_ECC_CURVE | TPM_20_E_SCHEME => {
            Err(Failure {
                op: None,
                err: PairingError::NativeUnsupported,
                win32: Some(code as u32),
                fallback: true,
            })
        }
        // Access, lockout, device-not-ready, silent-context and transient TPM errors
        // never trigger creation, reset or a different provider on reopen.
        _ => Err(Failure {
            op: None,
            err: PairingError::IdentityUnavailable,
            win32: Some(code as u32),
            fallback: windows_encoding::is_tpm_fallback_status(code),
        }),
    }
}
fn status(code: i32, op: Operation) -> std::result::Result<(), Failure> {
    status_raw(code).map_err(|mut failure| {
        failure.op = Some(op);
        failure
    })
}
