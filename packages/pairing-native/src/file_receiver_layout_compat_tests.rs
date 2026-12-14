use super::*;

#[test]
fn trash_and_restore_handle_foreign_file_without_overwrite() {
    let (_directory, mut store, mut receiver, folder) = setup();
    let id = complete_upload(&mut receiver, &mut store, 80, "one.txt", b"safe-bytes");
    let files_dir = peer_folder(&folder).join("Files");
    assert_eq!(fs::read(files_dir.join("one.txt")).unwrap(), b"safe-bytes");

    let ids = serde_json::to_string(&vec![id.clone()]).unwrap();
    let trash_res: serde_json::Value = serde_json::from_str(
        &crate::backup_retention::mutate(&mut store, &ids, false, || Ok(())).unwrap(),
    )
    .unwrap();
    assert_eq!(trash_res["items"][0]["success"], true);
    assert!(!files_dir.join("one.txt").exists());

    fs::write(files_dir.join("one.txt"), b"user-manual-file").unwrap();
    let restore_res: serde_json::Value = serde_json::from_str(
        &crate::backup_retention::mutate(&mut store, &ids, true, || Ok(())).unwrap(),
    )
    .unwrap();
    assert_eq!(restore_res["items"][0]["success"], true);
    assert_eq!(
        fs::read(files_dir.join("one.txt")).unwrap(),
        b"user-manual-file"
    );
    assert_eq!(
        fs::read(files_dir.join("one (2).txt")).unwrap(),
        b"safe-bytes"
    );
    assert_eq!(
        backup_layout::lookup(&store.conn, &id)
            .unwrap()
            .unwrap()
            .filename,
        "one (2).txt"
    );

    crate::backup_retention::mutate(&mut store, &ids, false, || Ok(())).unwrap();
    assert_eq!(
        fs::read(files_dir.join("one.txt")).unwrap(),
        b"user-manual-file"
    );
    assert!(!files_dir.join("one (2).txt").exists());
}

#[cfg(unix)]
#[test]
fn symlink_in_files_and_symlinked_files_dir_are_rejected_without_touching_outside() {
    let (directory, mut store, mut receiver, folder) = setup();
    let peer = peer_folder(&folder);
    let files_dir = peer.join("Files");
    fs::create_dir_all(&files_dir).unwrap();
    let outside = directory.path().join("outside-secret.txt");
    fs::write(&outside, b"do-not-clobber").unwrap();
    std::os::unix::fs::symlink(&outside, files_dir.join("target.txt")).unwrap();

    let id = complete_upload(&mut receiver, &mut store, 81, "target.txt", b"backed-up");
    assert_eq!(fs::read(&outside).unwrap(), b"do-not-clobber");
    assert_eq!(
        backup_layout::lookup(&store.conn, &id)
            .unwrap()
            .unwrap()
            .filename,
        "target (2).txt"
    );
    assert_eq!(
        fs::read(files_dir.join("target (2).txt")).unwrap(),
        b"backed-up"
    );

    let mut store2 = directory.store(key("pc"));
    store2.pc_consume(&[2; 16], &key("pc"), None).unwrap();
    store2.pc_complete(&[2; 16], &key("pc")).unwrap();
    let folder2 = directory.path().join("media2");
    fs::create_dir(&folder2).unwrap();
    store2
        .approve_backup(&[2; 16], folder2.to_str().unwrap(), None)
        .unwrap();
    let peer2 = folder2.join(crate::qr_base64::encode(&key("pc").fingerprint()));
    let outside_dir = directory.path().join("outside-dir");
    fs::create_dir(&outside_dir).unwrap();
    std::os::unix::fs::symlink(&outside_dir, peer2.join("Files")).unwrap();
    let mut item = upload(82, b"payload");
    item.name = "doc.txt".into();
    let created = match receiver
        .execute(&mut store2, &[2; 16], &key("pc"), Request::Create(item))
        .unwrap()
    {
        Response::Operation(op) => op,
        _ => panic!("expected operation"),
    };
    receiver
        .execute(
            &mut store2,
            &[2; 16],
            &key("pc"),
            Request::Chunk {
                id: created.id.clone(),
                offset: 0,
                bytes: b"payload".to_vec(),
            },
        )
        .unwrap();
    assert!(matches!(
        receiver.execute(
            &mut store2,
            &[2; 16],
            &key("pc"),
            Request::Finalize { id: created.id },
        ),
        Err(Error::BackupPathRejected)
    ));
    assert!(!outside_dir.join("doc.txt").exists());
}

#[test]
fn legacy_v4_flat_media_files_continue_working_after_upgrade_to_v5() {
    let (directory, mut store, mut receiver, folder) = setup();
    let id = complete_upload(&mut receiver, &mut store, 83, "legacy.txt", b"legacy-data");
    let peer = peer_folder(&folder);
    // Simulate a pre-V1-4 flat layout entry & database at user_version = 4.
    fs::rename(part_path_from_peer(&peer, &id), peer.join(temp_name(&id))).unwrap();
    fs::rename(
        peer.join(".kloda").join("objects").join(final_name(&id)),
        peer.join(final_name(&id)),
    )
    .unwrap();
    fs::remove_file(peer.join("Files").join("legacy.txt")).unwrap();
    store
        .conn
        .execute_batch(
            "DROP TABLE scope_folders; DROP TABLE peer_names; DROP TRIGGER retain_backup_path; DROP TABLE backup_paths; PRAGMA user_version=4;",
        )
        .unwrap();
    drop(receiver);
    drop(store);

    let mut store = directory.store(key("pc"));
    let version: i64 = store
        .conn
        .pragma_query_value(None, "user_version", |r| r.get(0))
        .unwrap();
    assert_eq!(version, 6);
    let mut receiver = Receiver::new();
    assert!(
        operation(run(
            &mut receiver,
            &mut store,
            Request::Status { id: id.clone() }
        ))
        .state
            == OperationState::Completed
    );
    match run(
        &mut receiver,
        &mut store,
        Request::Restore {
            id: id.clone(),
            offset: 0,
        },
    )
    .unwrap()
    {
        Response::Data { bytes, .. } => assert_eq!(bytes, b"legacy-data"),
        _ => panic!("expected restore data"),
    }
    let ids = serde_json::to_string(&vec![id.clone()]).unwrap();
    let trash_res: serde_json::Value = serde_json::from_str(
        &crate::backup_retention::mutate(&mut store, &ids, false, || Ok(())).unwrap(),
    )
    .unwrap();
    assert_eq!(trash_res["items"][0]["success"], true);
    assert!(!peer.join(final_name(&id)).exists());
    let restore_res: serde_json::Value = serde_json::from_str(
        &crate::backup_retention::mutate(&mut store, &ids, true, || Ok(())).unwrap(),
    )
    .unwrap();
    assert_eq!(restore_res["items"][0]["success"], true);
    assert_eq!(
        fs::read(peer.join(final_name(&id))).unwrap(),
        b"legacy-data"
    );
    assert_eq!(
        store_rows::load(&store.conn, &[1; 16], store.local(), store.epoch())
            .unwrap()
            .unwrap()
            .sid,
        [1; 16]
    );
}

fn part_path_from_peer(peer: &std::path::Path, id: &str) -> PathBuf {
    peer.join(".kloda").join("staging").join(temp_name(id))
}
