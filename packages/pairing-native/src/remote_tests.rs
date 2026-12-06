use crate::certificate::Role;
use crate::error::PairingError;
use crate::file_protocol::{OperationState, Upload};
use crate::file_sender_command::{Command, Task};
use crate::file_transport::Managed;
use crate::remote_config::{set_cellular_allowed, set_remote_enabled, set_signaling_url, set_test_network_class, NetworkClass};
use crate::remote_crypto::{open_sdp, pair_tag, seal_sdp, sign_signal_request};
use crate::remote_pc::{make_target, RemotePc};
use crate::remote_phone::{check_remote_policy, RemotePhone};
use crate::store_rows::{Record, RecordRole, RecordState};
use crate::tls_test_identity::Identity;
use axum::body::{Body, Bytes};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::Response;
use axum::{routing::post, Router};
use ring::signature;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[derive(Default)]
struct SignalState {
    offers: HashMap<(String, String), String>,
    answers: HashMap<(String, String), String>,
}

fn json_resp(val: Value) -> Response {
    Response::builder()
        .status(StatusCode::OK)
        .header("content-type", "application/json")
        .body(Body::from(serde_json::to_vec(&val).unwrap()))
        .unwrap()
}

async fn mock_challenge(_body: Bytes) -> Response {
    json_resp(json!({ "nonce": "AAAAAAAAAAAAAAAAAAAAAA", "challengeToken": "tok.mac" }))
}
async fn mock_offer(State(st): State<Arc<Mutex<SignalState>>>, body: Bytes) -> Response {
    let b: Value = serde_json::from_slice(&body).unwrap();
    let pt = b["pairTag"].as_str().unwrap().to_owned();
    let sid = b["sessionId"].as_str().unwrap().to_owned();
    let payload = b["payloadB64"].as_str().unwrap().to_owned();
    st.lock().unwrap().offers.insert((pt, sid), payload);
    json_resp(json!({ "ok": true, "iceServers": [] }))
}
async fn mock_poll(State(st): State<Arc<Mutex<SignalState>>>, body: Bytes) -> Response {
    let b: Value = serde_json::from_slice(&body).unwrap();
    let pt = b["pairTag"].as_str().unwrap();
    let offers: Vec<Value> = st
        .lock()
        .unwrap()
        .offers
        .iter()
        .filter(|((p, _), _)| p == pt)
        .map(|((_, sid), payload)| {
            json!({ "sessionId": sid, "spkiFp": "fp", "payloadB64": payload, "createdAt": 1 })
        })
        .collect();
    json_resp(json!({ "offers": offers }))
}
async fn mock_answer(State(st): State<Arc<Mutex<SignalState>>>, body: Bytes) -> Response {
    let b: Value = serde_json::from_slice(&body).unwrap();
    let pt = b["pairTag"].as_str().unwrap().to_owned();
    let sid = b["sessionId"].as_str().unwrap().to_owned();
    let payload = b["payloadB64"].as_str().unwrap().to_owned();
    st.lock().unwrap().answers.insert((pt, sid), payload);
    json_resp(json!({ "ok": true, "iceServers": [] }))
}
async fn mock_answer_poll(State(st): State<Arc<Mutex<SignalState>>>, body: Bytes) -> Response {
    let b: Value = serde_json::from_slice(&body).unwrap();
    let pt = b["pairTag"].as_str().unwrap().to_owned();
    let sid = b["sessionId"].as_str().unwrap().to_owned();
    let ans = st.lock().unwrap().answers.get(&(pt, sid.clone())).cloned();
    json_resp(json!({ "answer": ans.map(|p| json!({ "sessionId": sid, "spkiFp": "fp", "payloadB64": p })) }))
}

#[test]
fn remote_crypto_and_cellular_policy_contracts() {
    let pc = Identity::new(Role::Pc);
    let phone = Identity::new(Role::Phone);
    let sid = [11u8; 16];
    let pc_fp = pc.spki.fingerprint();
    let phone_fp = phone.spki.fingerprint();
    let tag1 = pair_tag(&sid, &pc_fp, &phone_fp);
    assert_eq!(tag1, pair_tag(&sid, &pc_fp, &phone_fp));
    assert_ne!(tag1, pair_tag(&[12u8; 16], &pc_fp, &phone_fp));

    let sealed = seal_sdp(&sid, &pc_fp, &phone_fp, "sess-1", b"offer-json").unwrap();
    let opened = open_sdp(&sid, &pc_fp, &phone_fp, "sess-1", &sealed).unwrap();
    assert_eq!(opened, b"offer-json");
    assert_eq!(
        open_sdp(&sid, &pc_fp, &phone_fp, "sess-2", &sealed),
        Err(PairingError::TlsRejected)
    );
    assert_eq!(
        open_sdp(&[99u8; 16], &pc_fp, &phone_fp, "sess-1", &sealed),
        Err(PairingError::TlsRejected)
    );

    let sig_b64 = sign_signal_request(&phone.key.key, "poll", &tag1, "phone", "nonce1", "").unwrap();
    let mut sig_bytes = vec![0u8; sig_b64.len()];
    let n = crate::qr_base64::decode_into(&sig_b64, &mut sig_bytes).unwrap();
    let digest = ring::digest::digest(&ring::digest::SHA256, b"");
    let canonical = format!(
        "kloda-signal-auth-v1\npoll\n{tag1}\nphone\nnonce1\n{}",
        crate::qr_base64::encode(digest.as_ref())
    );
    signature::UnparsedPublicKey::new(
        &signature::ECDSA_P256_SHA256_ASN1,
        &phone.spki.as_bytes()[26..],
    )
    .verify(canonical.as_bytes(), &sig_bytes[..n])
    .unwrap();

    set_cellular_allowed(false);
    assert_eq!(check_remote_policy(NetworkClass::Wifi), Ok(()));
    assert_eq!(check_remote_policy(NetworkClass::Ethernet), Ok(()));
    assert_eq!(
        check_remote_policy(NetworkClass::Cellular),
        Err(PairingError::CellularDisabled)
    );
    assert_eq!(
        check_remote_policy(NetworkClass::None),
        Err(PairingError::LanUnavailable)
    );
    set_cellular_allowed(true);
    assert_eq!(check_remote_policy(NetworkClass::Cellular), Ok(()));
    set_cellular_allowed(false);
    set_test_network_class(None);
}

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
    store.approve_backup(&sid, folder.to_str().unwrap(), None).unwrap();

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
                Task { command: Command::Create { upload }, file: None },
                || Ok(()),
            ))
            .unwrap()
            .operation
            .unwrap();
        let chunked = rt
            .block_on(ch.transfer(
                Task {
                    command: Command::Chunk { id: created.id.clone(), offset: 0, length: content_len },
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
                Task { command: Command::Finalize { id: created.id.clone() }, file: None },
                || Ok(()),
            ))
            .unwrap()
            .operation
            .unwrap();
        assert!(done.state == OperationState::Completed);
        let restored = rt
            .block_on(ch.transfer(
                Task { command: Command::Restore { id: created.id, offset: 0 }, file: Some(restored_file) },
                || Ok(()),
            ))
            .unwrap();
        assert_eq!(restored.bytes, Some(content_len as u64));
        drop(ch);
        rp.shutdown();
    });

    let started = Instant::now();
    while !worker.is_finished() {
        assert!(started.elapsed() < Duration::from_secs(15), "remote e2e timeout");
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

#[test]
fn remote_server_config_never_accepts_pairing_alpn() {
    let pc = Identity::new(Role::Pc);
    let (server_cfg, _) = crate::tls_config::server_config(pc.key.clone()).unwrap();
    assert_eq!(
        server_cfg.alpn_protocols,
        vec![crate::tls_config::FILE_ALPN.to_vec()]
    );
}

#[test]
fn remote_disabled_blocks_remote_phone_connect_immediately() {
    let pc = Identity::new(Role::Pc);
    let phone = Identity::new(Role::Phone);
    let rec = Record {
        sid: [7u8; 16],
        role: RecordRole::Phone,
        expected: pc.spki.fingerprint(),
        peer: Some(pc.spki.clone()),
        state: RecordState::Complete,
        hint: None,
    };
    let mut rp = RemotePhone::new().unwrap();
    set_remote_enabled(false);
    let res = rp.connect(&rec, &phone.spki, &phone.key.key, &phone.key, || Ok(()));
    set_remote_enabled(true);
    match res {
        Err(err) => assert!(matches!(err, crate::error::PairingError::LanUnavailable)),
        Ok(_) => panic!("expected LanUnavailable when remote is disabled"),
    }
    rp.shutdown();
}
