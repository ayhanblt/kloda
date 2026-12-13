use super::{handles, principal, security};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::{
    ffi::OsString,
    fs::File,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::AsRawHandle,
    },
    path::{Component, Path, PathBuf, Prefix},
    ptr::null_mut,
    sync::LazyLock,
};
use windows_sys::{
    core::GUID,
    Win32::{
        Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
        Storage::FileSystem::*,
        System::Com::CoTaskMemFree,
        UI::Shell::{FOLDERID_LocalAppData, FOLDERID_RoamingAppData, SHGetKnownFolderPath},
    },
};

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
    let known_local = known_folder(&FOLDERID_LocalAppData)?;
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
    let local = resolve_local_root(known_local, msix_package_family_name());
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
    let role = legacy.parent().ok_or(PairingError::StorageFailure)?.join("pairing-generations");
    let generation = directory.parent() == Some(role.as_path())
        && directory.file_name().and_then(|v| v.to_str()).is_some_and(super::generation::generation_name);
    if directory != legacy && directory != role && !generation
    {
        return Err(PairingError::StorageFailure);
    }
    Ok(folders)
}

pub(super) fn compiled_legacy() -> Result<&'static Path> {
    let folders = FOLDERS.as_ref().map_err(|error| *error)?;
    Ok(if cfg!(feature = "desktop-production") { &folders.production } else { &folders.development })
}

pub(super) fn create_directory(path: &Path) -> Result<()> {
    let name = wide(path)?;
    principal::with_attributes(true, |attributes| {
        if unsafe { CreateDirectoryW(name.as_ptr(), attributes) } == 0 {
            let code = unsafe { GetLastError() };
            if code != ERROR_ALREADY_EXISTS {
                diagnostic::record(
                    Some(Operation::CreateDirectory),
                    PairingError::StorageFailure,
                    Some(code),
                );
                return Err(PairingError::StorageFailure);
            }
        }
        Ok(())
    })
}

fn create_inherited_directory(path: &Path) -> Result<()> {
    let name = wide(path)?;
    if unsafe { CreateDirectoryW(name.as_ptr(), null_mut()) } == 0 {
        let code = unsafe { GetLastError() };
        if code != ERROR_ALREADY_EXISTS {
            diagnostic::record(
                Some(Operation::CreateDirectory),
                PairingError::StorageFailure,
                Some(code),
            );
            return Err(PairingError::StorageFailure);
        }
    }
    Ok(())
}

fn should_create_msix_ancestor(ancestor: &Path, local_root: &Path, is_msix: bool) -> bool {
    is_msix && (ancestor == local_root || local_root.parent() == Some(ancestor))
}

pub(super) fn directories_profile() -> Result<Vec<File>> {
    let folders = FOLDERS.as_ref().map_err(|error| *error)?;
    let profile = compiled_legacy()?.parent().ok_or(PairingError::StorageFailure)?;
    diagnostic::validation(Operation::LocalSyntax, local_syntax(profile))?;
    let is_msix = msix_package_family_name().is_some();
    let mut handles = Vec::with_capacity(profile.components().count());
    let ancestors: Vec<_> = profile.ancestors().collect();
    for ancestor in ancestors.into_iter().rev() {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        let mut file = handles::open(
            ancestor,
            FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
            FILE_SHARE_READ,
            OPEN_EXISTING,
            true,
            false,
        )?;
        let create_msix = should_create_msix_ancestor(ancestor, &folders.local, is_msix);
        if file.is_none() && (ancestor == profile || create_msix) {
            if create_msix {
                create_inherited_directory(ancestor)?;
            } else {
                create_directory(ancestor)?;
            }
            file = handles::open(
                ancestor,
                FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
                FILE_SHARE_READ,
                OPEN_EXISTING,
                true,
                false,
            )?;
        }
        let Some(file) = file else {
            diagnostic::record(
                Some(Operation::MissingAncestor),
                PairingError::StorageFailure,
                None,
            );
            return Err(PairingError::StorageFailure);
        };
        if handles.is_empty() {
            handles::local_ntfs(&file, ancestor)?;
        }
        if ancestor == folders.local || ancestor == profile {
            security::user_directory(file.as_raw_handle())?;
        }
        handles.push(file);
    }
    Ok(handles)
}

pub(super) fn directories(directory: &Path, create: bool) -> Result<Vec<File>> {
    let folders = diagnostic::validation(Operation::PathSelectionValidation, selection(directory))?;
    if create && directory != compiled_legacy()? {
        return Err(PairingError::StorageFailure);
    }
    let profile = compiled_legacy()?.parent().ok_or(PairingError::StorageFailure)?;
    let is_msix = msix_package_family_name().is_some();
    let mut handles = Vec::with_capacity(directory.components().count());
    let ancestors: Vec<_> = directory.ancestors().collect();
    for ancestor in ancestors.into_iter().rev() {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        let mut file = handles::open(
            ancestor,
            FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
            FILE_SHARE_READ,
            OPEN_EXISTING,
            true,
            false,
        )?;
        let create_msix = create && should_create_msix_ancestor(ancestor, &folders.local, is_msix);
        if file.is_none() && create && (ancestor == profile || ancestor == directory || create_msix) {
            if create_msix {
                create_inherited_directory(ancestor)?;
            } else {
                create_directory(ancestor)?;
            }
            file = handles::open(
                ancestor,
                FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
                FILE_SHARE_READ,
                OPEN_EXISTING,
                true,
                false,
            )?;
        }
        let Some(file) = file else {
            diagnostic::record(
                Some(Operation::MissingAncestor),
                PairingError::StorageFailure,
                None,
            );
            return Err(PairingError::StorageFailure);
        };
        if handles.is_empty() {
            handles::local_ntfs(&file, ancestor)?;
        }
        if ancestor == folders.local || ancestor == profile {
            security::user_directory(file.as_raw_handle())?;
        }
        if ancestor == directory || (ancestor.starts_with(profile) && ancestor != profile) {
            security::protected(file.as_raw_handle(), true, false)?;
        }
        // Denying WRITE/DELETE sharing pins every checked ancestor for the owner lifetime.
        handles.push(file);
    }
    Ok(handles)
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
mod tests {
    use super::*;

    #[test]
    fn leaf_allowlist_still_rejects_partial_and_unknown_files() {
        for name in [
            "epoch",
            "initialized",
            "owner.lock",
            "listener-port",
            "certificate.der",
            "pairing.sqlite3",
            "pairing.sqlite3-wal",
            "pairing.sqlite3-shm",
            "pairing.sqlite3-journal",
        ] {
            assert_eq!(leaf(Path::new(name)), Ok(()));
        }
        for name in [
            "epoch.pending",
            "certificate.der.pending",
            "unrecognized",
            "",
        ] {
            assert_eq!(leaf(Path::new(name)), Err(PairingError::StorageFailure));
        }
    }

    #[test]
    fn resolve_local_root_maps_msix_package_family_to_local_cache() {
        let base = PathBuf::from(r"C:\Users\Alice\AppData\Local");
        assert_eq!(resolve_local_root(base.clone(), None), base);
        assert_eq!(
            resolve_local_root(
                base,
                Some(OsString::from("Kloda.SecurePhotosSync_8wekyb3d8bbwe"))
            ),
            PathBuf::from(
                r"C:\Users\Alice\AppData\Local\Packages\Kloda.SecurePhotosSync_8wekyb3d8bbwe\LocalCache\Local"
            )
        );
    }

    #[test]
    fn should_create_msix_ancestor_targets_only_local_cache_hierarchy_under_msix() {
        let local_root = PathBuf::from(
            r"C:\Users\Alice\AppData\Local\Packages\Kloda.SecurePhotosSync_8wekyb3d8bbwe\LocalCache\Local",
        );
        let local_cache = PathBuf::from(
            r"C:\Users\Alice\AppData\Local\Packages\Kloda.SecurePhotosSync_8wekyb3d8bbwe\LocalCache",
        );
        let pkg_dir = PathBuf::from(
            r"C:\Users\Alice\AppData\Local\Packages\Kloda.SecurePhotosSync_8wekyb3d8bbwe",
        );
        let app_data = PathBuf::from(r"C:\Users\Alice\AppData\Local");
        let profile = local_root.join("com.kloda.desktop");

        assert!(should_create_msix_ancestor(&local_cache, &local_root, true));
        assert!(should_create_msix_ancestor(&local_root, &local_root, true));
        assert!(!should_create_msix_ancestor(&pkg_dir, &local_root, true));
        assert!(!should_create_msix_ancestor(&app_data, &local_root, true));
        assert!(!should_create_msix_ancestor(&profile, &local_root, true));
        assert!(!should_create_msix_ancestor(&local_cache, &local_root, false));
        assert!(!should_create_msix_ancestor(&local_root, &local_root, false));
    }
}

#[cfg(test)]
pub(super) fn fixture_base() -> Result<PathBuf> {
    Ok(FOLDERS.as_ref().map_err(|error| *error)?.local.clone())
}
