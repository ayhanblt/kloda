use super::{windows_encoding, Owned};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use windows_sys::{
    core::PCWSTR,
    Win32::{
        Foundation::{
            NTE_BAD_ALGID, NTE_DEVICE_NOT_FOUND, NTE_NOT_SUPPORTED, TBS_E_TPM_NOT_FOUND,
            TPM_20_E_ASYMMETRIC, TPM_20_E_CURVE, TPM_20_E_ECC_CURVE, TPM_20_E_SCHEME,
        },
        Security::Cryptography::*,
    },
};

// Windows 11 PCP KSP sets NCRYPT_TPM12_PROVIDER (0x0001_0000) alongside NCRYPT_PCP_SIGNATURE_KEY.
const NCRYPT_TPM12_PROVIDER_FLAG: u32 = 0x0001_0000;

pub(super) struct Failure {
    pub(super) op: Option<Operation>,
    pub(super) err: PairingError,
    pub(super) win32: Option<u32>,
    pub(super) fallback: bool,
}

impl Failure {
    pub(super) fn record_and_err(self) -> PairingError {
        diagnostic::record(self.op, self.err, self.win32);
        self.err
    }
}

pub(super) fn validate_common_ecdsa_p256(key: &Owned) -> std::result::Result<(), Failure> {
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
        || dword(
            key,
            NCRYPT_KEY_TYPE_PROPERTY,
            Operation::IdentityGetProperty,
        )? != 0
        || dword(
            key,
            NCRYPT_KEY_USAGE_PROPERTY,
            Operation::IdentityGetProperty,
        )? != NCRYPT_ALLOW_SIGNING_FLAG
        || dword(
            key,
            NCRYPT_EXPORT_POLICY_PROPERTY,
            Operation::IdentityGetProperty,
        )? != 0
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

pub(super) fn validate_tpm(key: &Owned) -> std::result::Result<(), Failure> {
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

pub(super) fn validate_software(key: &Owned) -> std::result::Result<(), Failure> {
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

pub(super) fn dword(
    object: &Owned,
    property: PCWSTR,
    op: Operation,
) -> std::result::Result<u32, Failure> {
    let mut bytes = [0u8; 4];
    get_exact(object, property, &mut bytes, op)?;
    Ok(u32::from_le_bytes(bytes))
}

pub(super) fn set_dword(
    key: &Owned,
    property: PCWSTR,
    value: u32,
) -> std::result::Result<(), Failure> {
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

pub(super) fn require_handle(object: &Owned, op: Operation) -> std::result::Result<(), Failure> {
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

pub(super) fn status_raw(code: i32) -> std::result::Result<(), Failure> {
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

pub(super) fn status(code: i32, op: Operation) -> std::result::Result<(), Failure> {
    status_raw(code).map_err(|mut failure| {
        failure.op = Some(op);
        failure
    })
}
