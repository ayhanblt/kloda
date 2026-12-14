use super::*;
use crate::backup_layout;
use crate::file_schema;
use crate::store_rows;

fn complete_upload(
    receiver: &mut Receiver,
    store: &mut Store,
    request: u8,
    name: &str,
    bytes: &[u8],
) -> String {
    let mut item = upload(request, bytes);
    item.name = name.into();
    let created = operation(run(receiver, store, Request::Create(item)));
    for (index, chunk) in bytes.chunks(CHUNK_LIMIT).enumerate() {
        run(
            receiver,
            store,
            Request::Chunk {
                id: created.id.clone(),
                offset: (index * CHUNK_LIMIT) as u64,
                bytes: chunk.to_vec(),
            },
        )
        .unwrap();
    }
    loop {
        match run(
            receiver,
            store,
            Request::Finalize {
                id: created.id.clone(),
            },
        )
        .unwrap()
        {
            Response::Pending => (),
            Response::Operation(op) => {
                assert!(op.state == OperationState::Completed);
                break;
            }
            _ => panic!("unexpected finalize"),
        }
    }
    created.id
}

#[test]
fn unicode_filenames_publish_to_files_and_keep_peer_root_clean() {
    let (_directory, mut store, mut receiver, folder) = setup();
    let id1 = complete_upload(
        &mut receiver,
        &mut store,
        71,
        "tatil fotoğrafı.jpg",
        b"photo-bytes",
    );
    let id2 = complete_upload(
        &mut receiver,
        &mut store,
        72,
        "rapor 2026.pdf",
        b"pdf-bytes",
    );
    let peer = peer_folder(&folder);
    assert_eq!(
        fs::read(peer.join("Files").join("tatil fotoğrafı.jpg")).unwrap(),
        b"photo-bytes"
    );
    assert_eq!(
        fs::read(peer.join("Files").join("rapor 2026.pdf")).unwrap(),
        b"pdf-bytes"
    );
    assert!(!peer.join(format!("{id1}.media")).exists());
    assert!(!peer.join(format!("{id2}.media")).exists());
    assert!(final_path(&folder, &id1).exists());
    assert!(final_path(&folder, &id2).exists());
    let rec1 = backup_layout::lookup(&store.conn, &id1).unwrap().unwrap();
    assert_eq!(rec1.folder, "Files");
    assert_eq!(rec1.filename, "tatil fotoğrafı.jpg");
}

#[test]
fn collisions_and_long_255_byte_names_use_safe_numbered_suffixes_without_overwrite() {
    let (_directory, mut store, mut receiver, folder) = setup();
    let files_dir = peer_folder(&folder).join("Files");
    fs::create_dir_all(&files_dir).unwrap();
    fs::write(files_dir.join("photo.jpg"), b"manual-user-file").unwrap();

    let id1 = complete_upload(&mut receiver, &mut store, 73, "photo.jpg", b"backup-1");
    let id2 = complete_upload(&mut receiver, &mut store, 74, "photo.jpg", b"backup-2");

    assert_eq!(
        fs::read(files_dir.join("photo.jpg")).unwrap(),
        b"manual-user-file"
    );
    assert_eq!(
        fs::read(files_dir.join("photo (2).jpg")).unwrap(),
        b"backup-1"
    );
    assert_eq!(
        fs::read(files_dir.join("photo (3).jpg")).unwrap(),
        b"backup-2"
    );
    assert_eq!(
        backup_layout::lookup(&store.conn, &id1)
            .unwrap()
            .unwrap()
            .filename,
        "photo (2).jpg"
    );
    assert_eq!(
        backup_layout::lookup(&store.conn, &id2)
            .unwrap()
            .unwrap()
            .filename,
        "photo (3).jpg"
    );

    let long_name = format!("{}.txt", "ğ".repeat(120));
    assert!(file_schema::safe_name(&long_name));
    let long_first = complete_upload(&mut receiver, &mut store, 75, &long_name, b"long-1");
    let long_second = complete_upload(&mut receiver, &mut store, 76, &long_name, b"long-2");
    let second_name = backup_layout::lookup(&store.conn, &long_second)
        .unwrap()
        .unwrap()
        .filename;
    assert_ne!(
        second_name,
        backup_layout::lookup(&store.conn, &long_first)
            .unwrap()
            .unwrap()
            .filename
    );
    assert!(second_name.ends_with(" (2).txt"));
    assert!(file_schema::safe_name(&second_name));
    assert_eq!(fs::read(files_dir.join(&second_name)).unwrap(), b"long-2");
}

#[test]
fn photo_manifest_promotes_resource_from_files_to_photos_and_stays_hidden() {
    let (_directory, mut store, mut receiver, folder) = setup();
    let res_id = complete_upload(&mut receiver, &mut store, 77, "IMG_001.jpg", b"jpeg-data");
    let peer = peer_folder(&folder);
    assert_eq!(
        fs::read(peer.join("Files").join("IMG_001.jpg")).unwrap(),
        b"jpeg-data"
    );

    let manifest_bytes = |rev: &str| {
        serde_json::to_vec(&serde_json::json!({
            "version": 1,
            "sourceDeviceId": "source",
            "assetId": "asset",
            "revision": rev,
            "resources": [{
                "operationId": res_id,
                "role": "original",
                "name": "IMG_001.jpg",
                "mimeType": "image/jpeg",
                "sha256": crate::qr_base64::encode(digest(&SHA256, b"jpeg-data").as_ref()),
                "size": "9"
            }],
            "albums": [],
            "favorite": null
        }))
        .unwrap()
    };

    let m1 = complete_upload(
        &mut receiver,
        &mut store,
        78,
        "kloda-photo-v1-source-asset-1.json",
        &manifest_bytes("1"),
    );
    assert_eq!(
        fs::read(peer.join("Photos").join("IMG_001.jpg")).unwrap(),
        b"jpeg-data"
    );
    assert!(!peer.join("Files").join("IMG_001.jpg").exists());
    assert!(!peer
        .join("Photos")
        .join("kloda-photo-v1-source-asset-1.json")
        .exists());
    assert!(!peer
        .join("Files")
        .join("kloda-photo-v1-source-asset-1.json")
        .exists());
    let rec = backup_layout::lookup(&store.conn, &res_id)
        .unwrap()
        .unwrap();
    assert_eq!(rec.folder, "Photos");
    assert_eq!(rec.filename, "IMG_001.jpg");
    let mrec = backup_layout::lookup(&store.conn, &m1).unwrap().unwrap();
    assert_eq!(mrec.folder, "");
    assert_eq!(mrec.filename, "");

    let m2 = complete_upload(
        &mut receiver,
        &mut store,
        79,
        "kloda-photo-v1-source-asset-2.json",
        &manifest_bytes("2"),
    );
    assert_eq!(
        fs::read(peer.join("Photos").join("IMG_001.jpg")).unwrap(),
        b"jpeg-data"
    );
    assert_eq!(
        backup_layout::lookup(&store.conn, &m2)
            .unwrap()
            .unwrap()
            .folder,
        ""
    );
}

#[path = "file_receiver_layout_compat_tests.rs"]
mod compat_tests;
