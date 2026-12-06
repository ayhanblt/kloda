use crate::error::{PairingError, Result};
use crate::file_transport_io::TlsIo;
use crate::key::Spki;
use crate::remote_config::{remote_enabled, signaling_url};
use crate::remote_crypto::{open_sdp, pair_tag, seal_sdp};
use crate::remote_signal::{poll_offers, post_answer, IceServerInfo, PolledOffer};
use crate::remote_webrtc::{accept_offer, wait_open};
use rustls::sign::{CertifiedKey, SigningKey};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::{mpsc, watch};

const POLL_IDLE: Duration = if cfg!(test) {
    Duration::from_millis(100)
} else {
    Duration::from_secs(12)
};
const STUN_ONLY_TIMEOUT: Duration = Duration::from_secs(12);
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(16);

#[derive(Clone, Eq, PartialEq)]
pub(crate) struct RemoteTarget {
    pub(crate) sid: [u8; 16],
    pub(crate) pair_tag: String,
    pub(crate) peer_fp: [u8; 32],
    pub(crate) peer: Spki,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SignalEnvelope {
    pub(crate) sdp: String,
    #[serde(default)]
    pub(crate) ice_servers: Vec<IceServerInfo>,
}

pub(crate) struct RemotePc {
    runtime: Option<tokio::runtime::Runtime>,
    targets_tx: watch::Sender<Vec<RemoteTarget>>,
    accepted_rx: mpsc::Receiver<TlsIo>,
    enabled: bool,
}

impl RemotePc {
    pub(crate) fn start(
        local_spki: Spki,
        signing_key: Arc<dyn SigningKey>,
        certified_key: Arc<CertifiedKey>,
    ) -> Result<Self> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("kloda-remote-pc")
            .enable_all()
            .build()
            .map_err(|_| PairingError::NativeUnsupported)?;
        let (targets_tx, targets_rx) = watch::channel(Vec::new());
        let (accepted_tx, accepted_rx) = mpsc::channel(8);
        let handle = runtime.handle().clone();
        runtime.spawn(poll_loop(
            handle,
            local_spki,
            signing_key,
            certified_key,
            targets_rx,
            accepted_tx,
        ));
        Ok(Self {
            runtime: Some(runtime),
            targets_tx,
            accepted_rx,
            enabled: false,
        })
    }

    pub(crate) fn update_targets(&mut self, targets: Vec<RemoteTarget>) {
        self.enabled = !targets.is_empty();
        let _ = self.targets_tx.send_if_modified(|current| {
            if *current == targets {
                false
            } else {
                *current = targets;
                true
            }
        });
    }

    pub(crate) fn is_enabled(&self) -> bool {
        self.enabled && remote_enabled()
    }

    pub(crate) fn try_accept(&mut self) -> Option<TlsIo> {
        self.accepted_rx.try_recv().ok()
    }

    pub(crate) fn shutdown(&mut self) {
        let _ = self.targets_tx.send(Vec::new());
        if let Some(rt) = self.runtime.take() {
            rt.shutdown_timeout(Duration::from_secs(2));
        }
    }
}

impl Drop for RemotePc {
    fn drop(&mut self) {
        self.shutdown();
    }
}

pub(crate) fn make_target(sid: [u8; 16], local_fp: &[u8; 32], peer: Spki) -> RemoteTarget {
    let peer_fp = peer.fingerprint();
    RemoteTarget {
        sid,
        pair_tag: pair_tag(&sid, local_fp, &peer_fp),
        peer_fp,
        peer,
    }
}

async fn poll_loop(
    handle: tokio::runtime::Handle,
    local_spki: Spki,
    signing_key: Arc<dyn SigningKey>,
    certified_key: Arc<CertifiedKey>,
    mut targets_rx: watch::Receiver<Vec<RemoteTarget>>,
    accepted_tx: mpsc::Sender<TlsIo>,
) {
    let seen = Arc::new(Mutex::new(HashMap::<String, Instant>::new()));
    loop {
        let targets = targets_rx.borrow_and_update().clone();
        if targets.is_empty() {
            if targets_rx.changed().await.is_err() {
                break;
            }
            continue;
        }
        if !remote_enabled() {
            tokio::select! {
                _ = tokio::time::sleep(POLL_IDLE) => {}
                changed = targets_rx.changed() => {
                    if changed.is_err() { break; }
                }
            }
            continue;
        }
        let base = signaling_url();
        if base.is_empty() {
            tokio::select! {
                _ = tokio::time::sleep(POLL_IDLE) => {}
                changed = targets_rx.changed() => {
                    if changed.is_err() { break; }
                }
            }
            continue;
        }
        for target in &targets {
            let Ok(offers) = poll_offers(&base, &target.pair_tag, &local_spki, &signing_key).await
            else {
                continue;
            };
            prune_seen(&seen);
            for offer in offers {
                if !mark_seen(&seen, &offer.session_id) {
                    continue;
                }
                let h = handle.clone();
                let target = target.clone();
                let spki = local_spki.clone();
                let sign = signing_key.clone();
                let cert = certified_key.clone();
                let tx = accepted_tx.clone();
                let base_url = base.clone();
                handle.spawn(async move {
                    let _ = handle_offer(h, base_url, target, offer, spki, sign, cert, tx).await;
                });
            }
        }
        tokio::select! {
            _ = tokio::time::sleep(POLL_IDLE) => {}
            changed = targets_rx.changed() => {
                if changed.is_err() { break; }
            }
        }
    }
}

fn prune_seen(seen: &Arc<Mutex<HashMap<String, Instant>>>) {
    if let Ok(mut map) = seen.lock() {
        map.retain(|_, t| t.elapsed() < Duration::from_secs(120));
    }
}

fn mark_seen(seen: &Arc<Mutex<HashMap<String, Instant>>>, id: &str) -> bool {
    let Ok(mut map) = seen.lock() else {
        return false;
    };
    if map.contains_key(id) || map.len() >= 32 {
        return false;
    }
    map.insert(id.to_owned(), Instant::now());
    true
}

async fn handle_offer(
    handle: tokio::runtime::Handle,
    base: String,
    target: RemoteTarget,
    offer: PolledOffer,
    local_spki: Spki,
    signing_key: Arc<dyn SigningKey>,
    certified_key: Arc<CertifiedKey>,
    accepted_tx: mpsc::Sender<TlsIo>,
) -> Result<()> {
    let local_fp = local_spki.fingerprint();
    let plain = open_sdp(
        &target.sid,
        &local_fp,
        &target.peer_fp,
        &offer.session_id,
        &offer.payload_b64,
    )?;
    let env: SignalEnvelope =
        serde_json::from_slice(&plain).map_err(|_| PairingError::TlsRejected)?;
    let ice = if env.ice_servers.is_empty() {
        if cfg!(test) {
            Vec::new()
        } else {
            vec![IceServerInfo {
                urls: vec!["stun:stun.cloudflare.com:3478".to_owned()],
                username: None,
                credential: None,
            }]
        }
    } else {
        env.ice_servers
    };
    let gather = if ice.iter().any(|s| s.username.is_some()) {
        HANDSHAKE_TIMEOUT
    } else {
        STUN_ONLY_TIMEOUT
    };
    let (pc, dc_rx, answer_sdp, failed) =
        accept_offer(env.sdp.as_bytes(), ice, Duration::from_millis(2500)).await?;
    let answer_env = serde_json::to_vec(&SignalEnvelope {
        sdp: answer_sdp,
        ice_servers: Vec::new(),
    })
    .map_err(|_| PairingError::RemoteUnavailable)?;
    let sealed = seal_sdp(
        &target.sid,
        &local_fp,
        &target.peer_fp,
        &offer.session_id,
        &answer_env,
    )?;
    let _ = post_answer(
        &base,
        &target.pair_tag,
        &offer.session_id,
        &sealed,
        &local_spki,
        &signing_key,
    )
    .await?;
    let dc = tokio::time::timeout(gather, dc_rx)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?
        .map_err(|_| PairingError::RemoteUnavailable)?;
    let conn = wait_open(pc, dc, failed, gather, &handle).await?;
    let _pc_guard = conn.peer_conn;
    let (config, verifier) = crate::tls_config::server_config(certified_key)?;
    let tls = tokio_rustls::TlsAcceptor::from(config)
        .accept(conn.stream)
        .await
        .map_err(|_| PairingError::TlsRejected)?;
    let (stream, server_conn) = tls.into_inner();
    if !crate::tls_config::full_profile(&server_conn, crate::tls_config::FILE_ALPN) {
        return Err(PairingError::TlsRejected);
    }
    let actual = verifier
        .verified_key
        .lock()
        .map_err(|_| PairingError::TlsRejected)?
        .clone()
        .ok_or(PairingError::TlsRejected)?;
    if actual != target.peer {
        return Err(PairingError::TlsRejected);
    }
    let tls_io = TlsIo::new_remote(
        stream,
        conn.live,
        rustls::Connection::Server(server_conn),
        actual,
        target.sid,
        conn.relay,
    );
    accepted_tx
        .send(tls_io)
        .await
        .map_err(|_| PairingError::ConnectionClosed)?;
    Ok(())
}
