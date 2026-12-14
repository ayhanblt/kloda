use super::*;

#[test]
fn bulk_removed_device_and_active_finalize_do_not_grant_authority_or_touch_unrelated_files() {
    let (_directory, mut store, mut receiver, peer) = setup();
    let first = receive(
        &mut store,
        &mut receiver,
        upload(1, 3, "v1", "one.txt", b"one"),
        b"one",
    );
    let second = receive(
        &mut store,
        &mut receiver,
        upload(2, 4, "v1", "two.txt", b"two"),
        b"two",
    );
    let pending = operation(run(
        &mut receiver,
        &mut store,
        Request::Create(upload(3, 5, "v1", "pending.txt", b"pending")),
    ))
    .id;
    let ids = serde_json::to_string(&vec![first.clone(), second.clone()]).unwrap();
    store.remove_device_guarded(&[1; 16], || Ok(())).unwrap();
    let result: serde_json::Value =
        serde_json::from_str(&mutate(&mut store, &ids, false, || Ok(())).unwrap()).unwrap();
    assert!(result["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|v| v["success"] == true));
    assert!(matches!(
        run(&mut receiver, &mut store, Request::Finalize { id: pending }),
        Err(Error::Denied)
    ));
    let result: serde_json::Value =
        serde_json::from_str(&mutate(&mut store, &ids, true, || Ok(())).unwrap()).unwrap();
    assert!(result["items"]
        .as_array()
        .unwrap()
        .iter()
        .all(|v| v["success"] == true));
    assert_eq!(fs::read(final_path(&peer, &first)).unwrap(), b"one");
    assert_eq!(
        fs::read(peer.join("Files").join("one.txt")).unwrap(),
        b"one"
    );
    assert!(matches!(
        run(&mut receiver, &mut store, Request::Status { id: first }),
        Err(Error::Denied)
    ));
}

#[test]
fn unknown_identity_and_damaged_metadata_never_delete_or_claim_success() {
    let (_directory, mut store, mut receiver, peer) = setup();
    let id = receive(
        &mut store,
        &mut receiver,
        upload(1, 3, "v1", "one.txt", b"safe"),
        b"safe",
    );
    fs::write(final_path(&peer, &id), b"edit").unwrap();
    assert!(actions::change(&mut store, &id, false, 1000).is_err());
    assert_eq!(fs::read(final_path(&peer, &id)).unwrap(), b"edit");
    assert!(deleted(&store, &id).unwrap().is_none());
    let ids = serde_json::to_string(&vec![id]).unwrap();
    let result: serde_json::Value = serde_json::from_str(
        &mutate(&mut store, &ids, false, || {
            Err::<(), _>(crate::PairingError::CandidateStale)
        })
        .unwrap(),
    )
    .unwrap();
    assert_eq!(result["items"][0]["success"], false);
}
