use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::{
    ffi::OsString,
    os::windows::ffi::{OsStrExt, OsStringExt},
    path::{Component, Path, PathBuf, Prefix},
    ptr::null_mut,
    sync::LazyLock,
};
use windows_sys::{
    core::GUID,
    Win32::{
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_LocalAppData, FOLDERID_RoamingAppData, SHGetKnownFolderPath},
    },
};

#[path = "installation_windows_path_case.rs"]
mod case;
use case::normalize_existing_case_only;
pub(super) use case::same_wide_path_ignore_case;
use case::{path_starts_with_ignore_case, same_path_ignore_case};

#[path = "installation_windows_path_dirs.rs"]
mod dirs;
pub(super) use dirs::{create_directory, directories, directories_profile};

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentPackageFamilyName(
        package_family_name_length: *mut u32,
        package_family_name: *mut u16,
    ) -> i32;
}

pub(super) fn msix_package_family_name() -> Option<OsString> {
    const ERROR_INSUFFICIENT_BUFFER: i32 = 122;
    let mut len = 0u32;
    if unsafe { GetCurrentPackageFamilyName(&mut len, null_mut()) } != ERROR_INSUFFICIENT_BUFFER
        || len <= 1
        || len > 256
    {
        return None;
    }
    let mut buffer = vec![0u16; len as usize];
    if unsafe { GetCurrentPackageFamilyName(&mut len, buffer.as_mut_ptr()) } != 0 || len <= 1 {
        return None;
    }
    let trimmed = buffer
        .iter()
        .position(|&unit| unit == 0)
        .unwrap_or(buffer.len());
    (trimmed > 0).then(|| OsString::from_wide(&buffer[..trimmed]))
}

pub(crate) fn msix_package_family_name_string() -> Option<String> {
    msix_package_family_name().and_then(|value| value.into_string().ok())
}

fn resolve_local_root(known_local: PathBuf, pfn: Option<OsString>) -> PathBuf {
    match pfn {
        Some(family) => known_local
            .join("Packages")
            .join(family)
            .join("LocalCache")
            .join("Local"),
        None => known_local,
    }
}

struct Folders {
    local: PathBuf,
    development: PathBuf,
    production: PathBuf,
}
static FOLDERS: LazyLock<Result<Folders>> = LazyLock::new(|| {
    let known_local = normalize_existing_case_only(known_folder(&FOLDERID_LocalAppData)?);
    diagnostic::validation(Operation::LocalSyntax, local_syntax(&known_local))?;
    let roaming = known_folder(&FOLDERID_RoamingAppData)?
        .to_string_lossy()
        .to_lowercase();
    let normalized = known_local.to_string_lossy().to_lowercase();
    // LocalAppData redirection into the actual roaming KnownFolder is never adopted.
    if normalized == roaming || normalized.starts_with(&(roaming + "\\")) {
        diagnostic::record(
            Some(Operation::RoamingRedirection),
            PairingError::StorageFailure,
            None,
        );
        return Err(PairingError::StorageFailure);
    }
    let local = normalize_existing_case_only(resolve_local_root(
        known_local,
        msix_package_family_name(),
    ));
    diagnostic::validation(Operation::LocalSyntax, local_syntax(&local))?;
    Ok(Folders {
        development: local.join("com.kloda.desktop.dev").join("pairing"),
        production: local.join("com.kloda.desktop").join("pairing"),
        local,
    })
});
fn known_folder(id: &GUID) -> Result<PathBuf> {
    let mut pointer = null_mut();
    let status = unsafe { SHGetKnownFolderPath(id, 0, null_mut(), &mut pointer) };
    if status < 0 {
        diagnostic::record(
            Some(Operation::KnownFolder),
            PairingError::StorageFailure,
            None,
        );
    }
    let result = if status < 0 || pointer.is_null() {
        Err(PairingError::StorageFailure)
    } else {
        let mut length = 0;
        // Windows returns an allocated NUL-terminated KnownFolder string.
        while unsafe { *pointer.add(length) } != 0 {
            length += 1;
        }
        Ok(PathBuf::from(OsString::from_wide(unsafe {
            std::slice::from_raw_parts(pointer, length)
        })))
    };
    unsafe {
        CoTaskMemFree(pointer.cast());
    }
    result
}
pub(super) fn wide(path: &Path) -> Result<Vec<u16>> {
    // Extended local syntax avoids MAX_PATH truncation; caller paths never use device/UNC syntax.
    let mut value = Vec::with_capacity(path.as_os_str().len() + 5);
    value.extend("\\\\?\\".encode_utf16());
    value.extend(path.as_os_str().encode_wide());
    if value.len() >= 32764 || value[4..].contains(&0) {
        return Err(PairingError::StorageFailure);
    }
    value.push(0);
    Ok(value)
}
fn local_syntax(path: &Path) -> Result<()> {
    let mut components = path.components();
    if !matches!(components.next(), Some(Component::Prefix(prefix)) if matches!(prefix.kind(), Prefix::Disk(_)))
        || !matches!(components.next(), Some(Component::RootDir))
    {
        return Err(PairingError::StorageFailure);
    }
    for component in components {
        let Component::Normal(value) = component else {
            return Err(PairingError::StorageFailure);
        };
        let mut last = None;
        for unit in value.encode_wide() {
            if unit == 0 || unit == b':' as u16 {
                return Err(PairingError::StorageFailure);
            }
            last = Some(unit);
        }
        if matches!(last, None | Some(32 | 46)) {
            return Err(PairingError::StorageFailure);
        }
    }
    Ok(())
}
fn selection(directory: &Path) -> Result<&'static Folders> {
    let folders = FOLDERS.as_ref().map_err(|error| *error)?;
    local_syntax(directory)?;
    let legacy = compiled_legacy()?;
    let role = legacy
        .parent()
        .ok_or(PairingError::StorageFailure)?
        .join("pairing-generations");
    let generation = directory
        .parent()
        .is_some_and(|parent| same_path_ignore_case(parent, role.as_path()))
        && directory
            .file_name()
            .and_then(|v| v.to_str())
            .is_some_and(super::generation::generation_name);
    if !same_path_ignore_case(directory, legacy)
        && !same_path_ignore_case(directory, &role)
        && !generation
    {
        return Err(PairingError::StorageFailure);
    }
    Ok(folders)
}

pub(super) fn compiled_legacy() -> Result<&'static Path> {
    let folders = FOLDERS.as_ref().map_err(|error| *error)?;
    Ok(if cfg!(feature = "desktop-production") {
        &folders.production
    } else {
        &folders.development
    })
}

pub(super) fn sqlite(path: &Path) -> bool {
    matches!(
        path.file_name().and_then(|name| name.to_str()),
        Some(
            "pairing.sqlite3"
                | "pairing.sqlite3-wal"
                | "pairing.sqlite3-shm"
                | "pairing.sqlite3-journal"
        )
    )
}
pub(super) fn leaf(path: &Path) -> Result<()> {
    let result = if matches!(
        path.file_name().and_then(|name| name.to_str()),
        Some("epoch" | "initialized" | "owner.lock" | "listener-port" | "certificate.der")
    ) || sqlite(path)
    {
        Ok(())
    } else {
        Err(PairingError::StorageFailure)
    };
    diagnostic::validation(Operation::LeafNameValidation, result)
}

#[cfg(test)]
#[path = "installation_windows_path_tests.rs"]
mod tests;

#[cfg(test)]
pub(super) fn fixture_base() -> Result<PathBuf> {
    Ok(FOLDERS.as_ref().map_err(|error| *error)?.local.clone())
}
