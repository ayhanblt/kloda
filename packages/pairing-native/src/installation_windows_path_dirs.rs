use super::super::{handles, principal, security};
use super::{
    compiled_legacy, local_syntax, msix_package_family_name, path_starts_with_ignore_case,
    same_path_ignore_case, selection, wide, FOLDERS,
};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::{fs::File, os::windows::io::AsRawHandle, path::Path, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_ALREADY_EXISTS},
    Storage::FileSystem::*,
};

pub(in super::super) fn create_directory(path: &Path) -> Result<()> {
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

pub(super) fn should_create_msix_ancestor(
    ancestor: &Path,
    local_root: &Path,
    is_msix: bool,
) -> bool {
    is_msix
        && (same_path_ignore_case(ancestor, local_root)
            || local_root
                .parent()
                .is_some_and(|parent| same_path_ignore_case(ancestor, parent)))
}

pub(super) fn ancestor_share_mode(ancestor: &Path, profile: &Path) -> u32 {
    if path_starts_with_ignore_case(ancestor, profile) && !same_path_ignore_case(ancestor, profile)
    {
        // Kloda's own protected authority directories: deny DELETE sharing.
        FILE_SHARE_READ | FILE_SHARE_WRITE
    } else {
        // Shared OS/user/MSIX/Electron ancestors (C:\ through com.kloda.desktop):
        // allow coexistence with Explorer, Electron/Chromium, AV/EDR, and corporate apps;
        // NTFS still pins every ancestor against rename/delete while descendant handles are open.
        FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE
    }
}

pub(in super::super) fn directories_profile() -> Result<Vec<File>> {
    let folders = FOLDERS.as_ref().map_err(|error| *error)?;
    let profile = compiled_legacy()?
        .parent()
        .ok_or(PairingError::StorageFailure)?;
    diagnostic::validation(Operation::LocalSyntax, local_syntax(profile))?;
    let is_msix = msix_package_family_name().is_some();
    let mut handles = Vec::with_capacity(profile.components().count());
    let ancestors: Vec<_> = profile.ancestors().collect();
    for ancestor in ancestors.into_iter().rev() {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        let share = ancestor_share_mode(ancestor, profile);
        let mut file = handles::open(
            ancestor,
            FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
            share,
            OPEN_EXISTING,
            true,
            false,
        )?;
        let create_msix = should_create_msix_ancestor(ancestor, &folders.local, is_msix);
        if file.is_none() && (same_path_ignore_case(ancestor, profile) || create_msix) {
            if create_msix {
                create_inherited_directory(ancestor)?;
            } else {
                create_directory(ancestor)?;
            }
            file = handles::open(
                ancestor,
                FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
                share,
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
        if same_path_ignore_case(ancestor, &folders.local)
            || same_path_ignore_case(ancestor, profile)
        {
            security::user_directory(file.as_raw_handle())?;
        }
        handles.push(file);
    }
    Ok(handles)
}

pub(in super::super) fn directories(directory: &Path, create: bool) -> Result<Vec<File>> {
    let folders = diagnostic::validation(Operation::PathSelectionValidation, selection(directory))?;
    if create && !same_path_ignore_case(directory, compiled_legacy()?) {
        return Err(PairingError::StorageFailure);
    }
    let profile = compiled_legacy()?
        .parent()
        .ok_or(PairingError::StorageFailure)?;
    let is_msix = msix_package_family_name().is_some();
    let mut handles = Vec::with_capacity(directory.components().count());
    let ancestors: Vec<_> = directory.ancestors().collect();
    for ancestor in ancestors.into_iter().rev() {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        let share = ancestor_share_mode(ancestor, profile);
        let mut file = handles::open(
            ancestor,
            FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
            share,
            OPEN_EXISTING,
            true,
            false,
        )?;
        let create_msix = create && should_create_msix_ancestor(ancestor, &folders.local, is_msix);
        if file.is_none()
            && create
            && (same_path_ignore_case(ancestor, profile)
                || same_path_ignore_case(ancestor, directory)
                || create_msix)
        {
            if create_msix {
                create_inherited_directory(ancestor)?;
            } else {
                create_directory(ancestor)?;
            }
            file = handles::open(
                ancestor,
                FILE_READ_DATA | FILE_READ_ATTRIBUTES | READ_CONTROL,
                share,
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
        if same_path_ignore_case(ancestor, &folders.local)
            || same_path_ignore_case(ancestor, profile)
        {
            security::user_directory(file.as_raw_handle())?;
        }
        if same_path_ignore_case(ancestor, directory)
            || (path_starts_with_ignore_case(ancestor, profile)
                && !same_path_ignore_case(ancestor, profile))
        {
            security::protected(file.as_raw_handle(), true, false)?;
        }
        // Retaining handles on every checked ancestor pins the path in NTFS for the owner lifetime.
        handles.push(file);
    }
    Ok(handles)
}
