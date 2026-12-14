use super::dirs::should_create_msix_ancestor;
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
}
