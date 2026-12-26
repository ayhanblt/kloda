use super::*;

#[test]
fn remote_webrtc_mtls_axum_end_to_end_upload_and_restore() {
    let pc = Identity::new(Role::Pc);
    let phone = Identity::new(Role::Phone);
    let sid = [81u8; 16];
    let directory = crate::state::test_support::Directory::new();
    let mut store = directory.store(pc.spki.clone());
    store.pc_consume(&sid, &phone.spki, None).unwrap();
    store.pc_complete(&sid, &phone.spki).unwrap();
    let folder = directory.path().join("media");
    std::fs::create_dir(&folder).unwrap();
    store
        .approve_backup(&sid, folder.to_str().unwrap(), None)
        .unwrap();

    let mut receiver = crate::file_receiver::Receiver::new();
    let mut transport = Managed::new(true).unwrap();

    let state = Arc::new(Mutex::new(SignalState::default()));
    let app = Router::new()
        .route("/v1/signal/challenge", post(mock_challenge))
        .route("/v1/signal/offer", post(mock_offer))
        .route("/v1/signal/poll", post(mock_poll))
        .route("/v1/signal/answer", post(mock_answer))
        .route("/v1/signal/answer-poll", post(mock_answer_poll))
        .with_state(state);
    let listener = transport
        .runtime()
        .block_on(tokio::net::TcpListener::bind("127.0.0.1:0"))
        .unwrap();
    let addr = listener.local_addr().unwrap();
    transport.runtime().spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    set_signaling_url(Some(format!("http://{addr}")));

    let mut remote_pc =
        RemotePc::start(pc.spki.clone(), pc.key.key.clone(), pc.key.clone()).unwrap();
    remote_pc.update_targets(vec![make_target(
        sid,
        &pc.spki.fingerprint(),
        phone.spki.clone(),
    )]);

    let content = vec![57u8; 65_543];
    let content_len = content.len();
    let snap_path = directory.path().join("snap.bin");
    std::fs::write(&snap_path, &content).unwrap();
    let snap_file = std::fs::File::open(&snap_path).unwrap();
    let restored_path = directory.path().join("restored.bin");
    let restored_file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .open(&restored_path)
        .unwrap();
    let upload = Upload {
        rebackup_of: None,
        request_id: crate::qr_base64::encode(&[82; 16]),
        source_id: crate::qr_base64::encode(&[83; 16]),
        source_revision: "rev-remote".into(),
        name: "remote.bin".into(),
        size: content.len() as u64,
        sha256: crate::qr_base64::encode(
            ring::digest::digest(&ring::digest::SHA256, &content).as_ref(),
        ),
    };
    let record = Record {
        sid,
        role: RecordRole::Phone,
        expected: pc.spki.fingerprint(),
        peer: Some(pc.spki.clone()),
        state: RecordState::Complete,
        hint: None,
    };
    let phone_spki = phone.spki.clone();
    let phone_cert = phone.key.clone();
    let phone_sign = phone.key.key.clone();
    let worker = std::thread::spawn(move || {
        let mut rp = RemotePhone::new().unwrap();
        let mut ch = rp
            .connect(&record, &phone_spki, &phone_sign, &phone_cert, || Ok(()))
            .unwrap();
        assert_eq!(ch.transport_mode(), "remote_p2p");
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        let created = rt
            .block_on(ch.transfer(
                Task {
                    command: Command::Create { upload },
                    file: None,
                },
                || Ok(()),
            ))
            .unwrap()
            .operation
            .unwrap();
        let chunked = rt
            .block_on(ch.transfer(
                Task {
                    command: Command::Chunk {
                        id: created.id.clone(),
                        offset: 0,
                        length: content_len,
                        direct: false,
                    },
                    file: Some(snap_file),
                },
                || Ok(()),
            ))
            .unwrap()
            .operation
            .unwrap();
        assert_eq!(chunked.offset, content_len as u64);
        let done = rt
            .block_on(ch.transfer(
                Task {
                    command: Command::Finalize {
                        id: created.id.clone(),
                    },
                    file: None,
                },
                || Ok(()),
            ))
            .unwrap()
            .operation
            .unwrap();
        assert!(done.state == OperationState::Completed);
        let restored = rt
            .block_on(ch.transfer(
                Task {
                    command: Command::Restore {
                        id: created.id,
                        offset: 0,
                    },
                    file: Some(restored_file),
                },
                || Ok(()),
            ))
            .unwrap();
        assert_eq!(restored.bytes, Some(content_len as u64));
        drop(ch);
        rp.shutdown();
    });

    let started = Instant::now();
    while !worker.is_finished() {
        assert!(
            started.elapsed() < Duration::from_secs(15),
            "remote e2e timeout"
        );
        while let Some(io) = remote_pc.try_accept() {
            transport.accept(io).unwrap();
        }
        transport.poll_burst(64, true);
        while let Some(cmd) = transport.next() {
            let res = receiver.execute(&mut store, &cmd.sid, &cmd.evidence.peer, cmd.request);
            let _ = cmd.reply.send(res);
            transport.flush_replies();
        }
        std::thread::sleep(Duration::from_millis(5));
    }
    worker.join().unwrap();
    assert_eq!(std::fs::read(&restored_path).unwrap(), content);
    remote_pc.shutdown();
    transport.close();
    set_signaling_url(None);
}
