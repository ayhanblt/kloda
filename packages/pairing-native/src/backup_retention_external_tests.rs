use super::*;
use crate::backup_retention::tests::{final_path, receive, setup, upload, view};
use crate::file_protocol::Request;
use crate::file_receiver::Receiver;
use ring::digest::{digest, SHA256};
use std::fs;

fn manifest(resource: &str, revision: u8) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({
        "version": 1,
        "sourceDeviceId": "source",
        "assetId": "asset",
        "revision": revision.to_string(),
        "resources": [{
            "operationId": resource,
            "role": "original",
            "name": "photo.jpg",
            "mimeType": "image/jpeg",
            "sha256": crate::qr_base64::encode(digest(&SHA256, b"image").as_ref()),
            "size": "5"
        }],
        "albums": [],
        "favorite": null
    }))
    .unwrap()
}

fn run(
    receiver: &mut Receiver,
    store: &mut Store,
    request: Request,
) -> Result<crate::file_protocol::Response> {
    let sid = store
        .conn
        .query_row("SELECT sid FROM records LIMIT 1", [], |r| {
            let v: Vec<u8> = r.get(0)?;
            Ok(v.try_into().unwrap())
        })
        .unwrap();
    let peer = store.record(&sid).unwrap().unwrap().peer.unwrap();
    receiver.execute(store, &sid, &peer, request)
}

#[test]
fn external_file_delete_marks_owner_deleted_cleans_object_and_allows_explicit_rebackup() {
    let (_directory, mut store, mut receiver, peer) = setup();
    let id = receive(
        &mut store,
        &mut receiver,
        upload(1, 1, "doc1", "doc.txt", b"hello"),
        b"hello",
    );
    let visible = peer.join("Files").join("doc.txt");
    let object = peer
        .join(".kloda")
        .join("objects")
        .join(format!("{id}.media"));
    assert!(visible.exists() && object.exists());

    fs::remove_file(&visible).unwrap();
    assert!(matches!(
        run(
            &mut receiver,
            &mut store,
            Request::Status { id: id.clone() }
        ),
        Err(Error::OwnerDeleted)
    ));
    assert!(!object.exists());

    // Automatic re-upload without rebackup_of must be rejected.
    assert!(matches!(
        run(
            &mut receiver,
            &mut store,
            Request::Create(upload(2, 1, "doc1", "doc.txt", b"hello"))
        ),
        Err(Error::OwnerDeleted)
    ));

    // Explicit rebackup_of succeeds and publishes the file again.
    let mut re = upload(3, 1, "doc1", "doc.txt", b"hello");
    re.rebackup_of = Some(id);
    let new_id = receive(&mut store, &mut receiver, re, b"hello");
    assert_eq!(
        fs::read(peer.join("Files").join("doc.txt")).unwrap(),
        b"hello"
    );
    assert!(final_path(&peer, &new_id).exists());
}

#[test]
fn external_photo_delete_cleans_resource_and_manifest_and_updates_list() {
    let (_directory, mut store, mut receiver, peer) = setup();
    let resource = receive(
        &mut store,
        &mut receiver,
        upload(1, 3, "media1", "photo.jpg", b"image"),
        b"image",
    );
    let bytes = manifest(&resource, 1);
    let manifest_id = receive(
        &mut store,
        &mut receiver,
        upload(
            2,
            8,
            "version1",
            "kloda-photo-v1-source-asset-1.json",
            &bytes,
        ),
        &bytes,
    );
    assert_eq!(view(&store, false)["items"][0]["displayName"], "photo.jpg");

    fs::remove_file(peer.join("Photos").join("photo.jpg")).unwrap();
    assert!(matches!(
        run(
            &mut receiver,
            &mut store,
            Request::Status {
                id: resource.clone()
            }
        ),
        Err(Error::OwnerDeleted)
    ));
    assert!(!peer
        .join(".kloda")
        .join("objects")
        .join(format!("{resource}.media"))
        .exists());
    assert!(!peer
        .join(".kloda")
        .join("objects")
        .join(format!("{manifest_id}.media"))
        .exists());
    assert_eq!(view(&store, false)["items"].as_array().unwrap().len(), 0);

    // Explicit rebackup of resource succeeds.
    let mut re = upload(3, 3, "media1", "photo.jpg", b"image");
    re.rebackup_of = Some(resource);
    let new_res = receive(&mut store, &mut receiver, re, b"image");
    assert_eq!(
        fs::read(peer.join("Files").join("photo.jpg")).unwrap(),
        b"image"
    );
    assert!(final_path(&peer, &new_res).exists());
}

#[test]
fn missing_backup_root_returns_backup_unavailable_and_preserves_objects() {
    let (_directory, mut store, mut receiver, peer) = setup();
    let id = receive(
        &mut store,
        &mut receiver,
        upload(1, 1, "doc1", "doc.txt", b"hello"),
        b"hello",
    );
    let backup_root = peer.parent().unwrap().to_path_buf();
    let moved_root = backup_root.with_file_name("moved-root");
    fs::rename(&backup_root, &moved_root).unwrap();

    let status_res = run(
        &mut receiver,
        &mut store,
        Request::Status { id: id.clone() },
    );
    assert!(matches!(
        status_res,
        Err(Error::BackupUnavailable) | Err(Error::BackupPermissionDenied)
    ));
    assert!(moved_root
        .join(peer.file_name().unwrap())
        .join(".kloda")
        .join("objects")
        .join(format!("{id}.media"))
        .exists());

    // Calling list while root is missing must not mark items deleted.
    let _ = view(&store, false);
    assert!(deleted(&store, &id).unwrap().is_none());
    fs::rename(&moved_root, &backup_root).unwrap();
}
