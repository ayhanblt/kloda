//! Safe cleanup for provably unactivated Generation #1 bootstrap leftovers.
use super::super::{handles, path, security};
use crate::error::Result;
use crate::installation_generation_record::{self as record, NamespaceRole};
use crate::installation_windows_bootstrap_recovery::{self as recovery, ObservedBootstrap};
use std::fs::{self, File};
use std::io::Read;
use std::os::windows::io::AsRawHandle;
use std::path::{Path, PathBuf};
use windows_sys::Win32::Foundation::GENERIC_READ;
use windows_sys::Win32::Storage::FileSystem::{FILE_SHARE_NONE, OPEN_EXISTING, READ_CONTROL};

fn remove_file_if_present(file_path: &Path) -> std::io::Result<()> {
    match fs::remove_file(file_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

fn remove_dir_if_present(dir_path: &Path) -> std::io::Result<()> {
    match fs::remove_dir(dir_path) {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => Err(err),
    }
}

pub(super) fn cleanup_verified_paths(
    legacy: &Path,
    role_root: &Path,
    gen_dir: Option<&Path>,
) -> std::io::Result<()> {
    if let Some(dir) = gen_dir {
        for leaf in recovery::BOOTSTRAP_GEN_FILES {
            remove_file_if_present(&dir.join(leaf))?;
        }
        remove_dir_if_present(dir)?;
    }
    remove_file_if_present(&role_root.join("intent-0000000000000001"))?;
    remove_file_if_present(&role_root.join("owner.lock"))?;
    remove_dir_if_present(role_root)?;
    remove_file_if_present(&legacy.join("owner.lock"))?;
    remove_dir_if_present(legacy)?;
    Ok(())
}

fn read_dir_entries(dir: &Path, files_only: bool) -> Option<Vec<String>> {
    let mut names = Vec::new();
    for entry in fs::read_dir(dir).ok()? {
        if names.len() >= 16 {
            return None;
        }
        let entry = entry.ok()?;
        let file_type = entry.file_type().ok()?;
        if file_type.is_symlink() || (files_only && !file_type.is_file()) {
            return None;
        }
        let name = entry.file_name().into_string().ok()?;
        names.push(name);
    }
    Some(names)
}

fn acquire_zero_lock(file_path: &Path) -> Option<File> {
    let file = handles::open(
        file_path,
        GENERIC_READ | READ_CONTROL,
        FILE_SHARE_NONE,
        OPEN_EXISTING,
        false,
        false,
    )
    .ok()??;
    security::protected(file.as_raw_handle(), false, false).ok()?;
    if file.metadata().ok()?.len() != 0 {
        return None;
    }
    Some(file)
}

fn read_protected_intent(file_path: &Path) -> Option<(File, [u8; record::LEN])> {
    let mut file = handles::open(
        file_path,
        GENERIC_READ | READ_CONTROL,
        FILE_SHARE_NONE,
        OPEN_EXISTING,
        false,
        false,
    )
    .ok()??;
    security::protected(file.as_raw_handle(), false, false).ok()?;
    if file.metadata().ok()?.len() != record::LEN as u64 {
        return None;
    }
    let mut bytes = [0u8; record::LEN];
    file.read_exact(&mut bytes).ok()?;
    Some((file, bytes))
}

/// Detects and removes a provably unactivated Generation #1 bootstrap leftover
/// (e.g. from a prior failed first launch or crash before `Activation` was written).
/// Never removes any activated, multi-generation, legacy, or tampered installation.
pub(super) fn try_clean_unactivated_gen1(
    legacy: &Path,
    role_root: &Path,
    legacy_exists: bool,
    role_exists: bool,
) -> Result<bool> {
    let legacy_names = if legacy_exists {
        let Some(names) = read_dir_entries(legacy, true) else {
            return Ok(false);
        };
        Some(names)
    } else {
        None
    };
    let role_names = if role_exists {
        let Some(names) = read_dir_entries(role_root, false) else {
            return Ok(false);
        };
        Some(names)
    } else {
        None
    };
    // Fast path: activated or legacy installations return immediately without touching locks.
    if !recovery::looks_like_unactivated_gen1_names(
        legacy_names.as_deref(),
        role_names.as_deref(),
    ) {
        return Ok(false);
    }

    let mut locks: Vec<File> = Vec::new();
    let mut ancestors: Vec<File> = Vec::new();

    if let Some(names) = &legacy_names {
        let Ok(pins) = path::directories(legacy, false) else {
            return Ok(false);
        };
        ancestors.extend(pins);
        if names.iter().any(|n| n == "owner.lock") {
            let Some(lock) = acquire_zero_lock(&legacy.join("owner.lock")) else {
                return Ok(false);
            };
            locks.push(lock);
        }
    }

    let mut intent_bytes: Option<[u8; record::LEN]> = None;
    let mut gen_dir_name: Option<String> = None;
    let mut gen_dir_path: Option<PathBuf> = None;
    let mut gen_names: Option<Vec<String>> = None;

    if let Some(names) = &role_names {
        let Ok(pins) = path::directories(role_root, false) else {
            return Ok(false);
        };
        ancestors.extend(pins);
        if names.iter().any(|n| n == "owner.lock") {
            let Some(lock) = acquire_zero_lock(&role_root.join("owner.lock")) else {
                return Ok(false);
            };
            locks.push(lock);
        }
        if names.iter().any(|n| n == "intent-0000000000000001") {
            let Some((file, bytes)) =
                read_protected_intent(&role_root.join("intent-0000000000000001"))
            else {
                return Ok(false);
            };
            locks.push(file);
            intent_bytes = Some(bytes);
        }
        if let Some(name) = names.iter().find(|n| recovery::is_generation_name(n)) {
            let dir = role_root.join(name);
            let Ok(pins) = path::directories(&dir, false) else {
                return Ok(false);
            };
            ancestors.extend(pins);
            let Some(entries) = read_dir_entries(&dir, true) else {
                return Ok(false);
            };
            if entries.iter().any(|n| n == "owner.lock") {
                let Some(lock) = acquire_zero_lock(&dir.join("owner.lock")) else {
                    return Ok(false);
                };
                locks.push(lock);
            }
            gen_dir_name = Some(name.clone());
            gen_dir_path = Some(dir);
            gen_names = Some(entries);
        }
    }

    let role = if cfg!(feature = "desktop-production") {
        NamespaceRole::Production
    } else {
        NamespaceRole::Development
    };
    let cleanable = recovery::is_unactivated_gen1(&ObservedBootstrap {
        role,
        legacy_entries: legacy_names.as_deref(),
        role_entries: role_names.as_deref(),
        intent_bytes: intent_bytes.as_ref().map(|b| b.as_slice()),
        gen_dir_name: gen_dir_name.as_deref(),
        gen_entries: gen_names.as_deref(),
    });
    if !cleanable {
        return Ok(false);
    }

    // Release all exclusive file and directory handles before removing verified paths.
    drop(locks);
    drop(ancestors);
    cleanup_verified_paths(legacy, role_root, gen_dir_path.as_deref())
        .map_err(super::super::super::storage)?;
    Ok(true)
}
