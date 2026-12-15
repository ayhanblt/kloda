use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::{
    ffi::OsString,
    fs::File,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::null_mut,
    sync::LazyLock,
};
use windows_sys::{
    core::GUID,
    Win32::{
        Foundation::INVALID_HANDLE_VALUE,
        Storage::FileSystem::{
            CreateFileW, GetFinalPathNameByHandleW, FILE_FLAG_BACKUP_SEMANTICS,
            FILE_FLAG_OPEN_REPARSE_POINT, FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES,
            FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, VOLUME_NAME_DOS,
        },
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_LocalAppData, FOLDERID_RoamingAppData, SHGetKnownFolderPath},
    },
};

#[path = "installation_windows_path_dirs.rs"]
mod dirs;
pub(super) use dirs::{create_directory, directories, directories_profile};

#[link(name = "kernel32")]
extern "system" {
    fn GetCurrentPackageFamilyName(
        package_family_name_length: *mut u32,
        package_family_name: *mut u16,
    ) -> i32;
    fn CompareStringOrdinal(
        lp_string1: *const u16,
        cch_count1: i32,
        lp_string2: *const u16,
        cch_count2: i32,
        b_ignore_case: i32,
    ) -> i32;
}

pub(super) fn same_wide_path_ignore_case(left: &[u16], right: &[u16]) -> bool {
    const CSTR_EQUAL: i32 = 2;
    if left.len() != right.len() || left.len() > i32::MAX as usize {
        return false;
    }
    unsafe {
        CompareStringOrdinal(
            left.as_ptr(),
            left.len() as i32,
            right.as_ptr(),
            right.len() as i32,
            1,
        ) == CSTR_EQUAL
    }
}

pub(super) fn same_path_ignore_case(left: &Path, right: &Path) -> bool {
    let left_wide: Vec<u16> = left.as_os_str().encode_wide().collect();
    let right_wide: Vec<u16> = right.as_os_str().encode_wide().collect();
    same_wide_path_ignore_case(&left_wide, &right_wide)
}

pub(super) fn path_starts_with_ignore_case(path: &Path, prefix: &Path) -> bool {
    let mut path_components = path.components();
    for prefix_component in prefix.components() {
        let Some(path_component) = path_components.next() else {
            return false;
        };
        let left: Vec<u16> = path_component.as_os_str().encode_wide().collect();
        let right: Vec<u16> = prefix_component.as_os_str().encode_wide().collect();
        if !same_wide_path_ignore_case(&left, &right) {
            return false;
        }
    }
    true
}

// Align known-folder casing with NTFS on-disk casing (matching Node's realpathSync) without
// ever following reparse points or adopting a redirected path.
fn normalize_existing_case_only(path: PathBuf) -> PathBuf {
    let Ok(expected) = wide(&path) else {
        return path;
    };
    let handle = unsafe {
        CreateFileW(
            expected.as_ptr(),
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            null_mut(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return path;
    }
    let file = unsafe { File::from_raw_handle(handle) };
    let mut actual = vec![0u16; expected.len() + 1];
    let length = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            actual.as_mut_ptr(),
            actual.len() as u32,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        )
    } as usize;
    let expected_no_nul = &expected[..expected.len() - 1];
    if length == expected_no_nul.len()
        && length > 4
        && same_wide_path_ignore_case(&actual[..length], expected_no_nul)
    {
        // Strip the leading `\\?\` prefix returned by VOLUME_NAME_DOS.
        PathBuf::from(OsString::from_wide(&actual[4..length]))
    } else {
        path
    }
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
