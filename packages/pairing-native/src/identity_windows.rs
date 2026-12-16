use super::{identity, windows_encoding, HardwareSigner, Identity, WindowsKeyProvider};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::Operation;
use ring::digest::{digest, SHA256};
use std::{
    ptr,
    sync::{Arc, Mutex},
};
use windows_sys::Win32::{Foundation::NTE_BAD_KEYSET, Security::Cryptography::*};

#[path = "identity_windows_validate.rs"]
mod validate;
use validate::{
    dword, require_handle, set_dword, status, status_raw, validate_software, validate_tpm, Failure,
};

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
    let implementation = dword(
        &provider,
        NCRYPT_IMPL_TYPE_PROPERTY,
        Operation::IdentityProviderProperty,
    )?;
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
    let implementation = dword(
        &provider,
        NCRYPT_IMPL_TYPE_PROPERTY,
        Operation::IdentityProviderProperty,
    )?;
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
