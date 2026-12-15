use super::dirs::{ancestor_share_mode, should_create_msix_ancestor};
use super::*;
use windows_sys::Win32::Storage::FileSystem::{
    FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
};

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
    assert!(!should_create_msix_ancestor(
        &local_cache,
        &local_root,
        false
    ));
    assert!(!should_create_msix_ancestor(
        &local_root,
        &local_root,
        false
    ));
    let mixed_case = PathBuf::from(
        r"c:\users\alice\appdata\local\packages\kloda.securephotossync_8wekyb3d8bbwe\localcache\local",
    );
    assert!(should_create_msix_ancestor(&mixed_case, &local_root, true));
}

#[test]
fn ancestor_share_mode_allows_coexistence_on_shared_ancestors_and_blocks_delete_on_authority() {
    let profile = PathBuf::from(
        r"C:\Users\Alice\AppData\Local\Packages\AyhanBulut.Kloda_5xwxzqvff59f0\LocalCache\Local\com.kloda.desktop",
    );
    let shared_mode = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    let authority_mode = FILE_SHARE_READ | FILE_SHARE_WRITE;

    for shared in [
        r"C:\",
        r"C:\Users",
        r"C:\Users\Alice",
        r"C:\Users\Alice\AppData\Local",
        r"C:\Users\Alice\AppData\Local\Packages\AyhanBulut.Kloda_5xwxzqvff59f0\LocalCache\Local",
        r"C:\Users\Alice\AppData\Local\Packages\AyhanBulut.Kloda_5xwxzqvff59f0\LocalCache\Local\com.kloda.desktop",
        r"c:\users\alice\appdata\local\packages\ayhanbulut.kloda_5xwxzqvff59f0\localcache\local\com.kloda.desktop",
    ] {
        assert_eq!(
            ancestor_share_mode(Path::new(shared), &profile),
            shared_mode
        );
    }

    for authority in [
        r"C:\Users\Alice\AppData\Local\Packages\AyhanBulut.Kloda_5xwxzqvff59f0\LocalCache\Local\com.kloda.desktop\pairing",
        r"C:\Users\Alice\AppData\Local\Packages\AyhanBulut.Kloda_5xwxzqvff59f0\LocalCache\Local\com.kloda.desktop\pairing-generations",
        r"c:\users\alice\appdata\local\packages\ayhanbulut.kloda_5xwxzqvff59f0\localcache\local\com.kloda.desktop\pairing-generations\g-00000000000000000000000000000001",
    ] {
        assert_eq!(
            ancestor_share_mode(Path::new(authority), &profile),
            authority_mode
        );
    }
}

#[test]
fn ordinal_case_insensitive_path_helpers_match_ntfs_rules() {
    assert!(same_path_ignore_case(
        Path::new(r"C:\Users\Ayhan.Bulut\AppData\Local"),
        Path::new(r"c:\users\ayhan.bulut\appdata\local")
    ));
    assert!(!same_path_ignore_case(
        Path::new(r"C:\Users\Ayhan\AppData\Local"),
        Path::new(r"C:\Users\Other\AppData\Local")
    ));
    assert!(path_starts_with_ignore_case(
        Path::new(r"c:\users\alice\appdata\local\com.kloda.desktop\pairing"),
        Path::new(r"C:\Users\Alice\AppData\Local\com.kloda.desktop")
    ));
    assert!(!path_starts_with_ignore_case(
        Path::new(r"C:\Users\Alice\AppData\Local\com.kloda.desktop.dev\pairing"),
        Path::new(r"C:\Users\Alice\AppData\Local\com.kloda.desktop")
    ));
}
