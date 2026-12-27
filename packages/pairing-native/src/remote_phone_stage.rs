use crate::error::{PairingError, Result};
use crate::file_sender::Channel;
use crate::key::Spki;
use crate::remote_crypto::{open_sdp, random_session_id, seal_sdp};
use crate::remote_signal::{poll_answer, post_offer, IceServerInfo};
use crate::remote_webrtc::{apply_answer, create_offer, wait_open};
use crate::store_rows::Record;
use rustls::sign::{CertifiedKey, SigningKey};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use std::time::{Duration, Instant};

const ANSWER_WAIT_TIMEOUT: Duration = Duration::from_secs(10);
const ANSWER_POLL_INTERVAL: Duration = Duration::from_millis(350);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignalEnvelope {
    sdp: String,
    #[serde(default)]
    ice_servers: Vec<IceServerInfo>,
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn attempt_stage_with_id(
    handle: &tokio::runtime::Handle,
    base: &str,
    ptag: &str,
    record: &Record,
    local_spki: &Spki,
    signing_key: &Arc<dyn SigningKey>,
    certified_key: &Arc<CertifiedKey>,
    ice_servers: Vec<IceServerInfo>,
    send_ice_in_envelope: bool,
    timeout: Duration,
    check_policy: &impl Fn() -> Result<()>,
) -> (Result<Channel>, String, bool) {
    let session_id = match random_session_id() {
        Ok(id) => id,
        Err(e) => return (Err(e), String::new(), false),
    };
    let mut answer_received = false;
    let phone_fp = local_spki.fingerprint();
    let res = tokio::time::timeout(timeout, async {
        check_policy()?;
        let (pc, dc, offer_sdp, failed) =
            create_offer(ice_servers.clone(), Duration::from_millis(2500)).await?;
        let env_bytes = serde_json::to_vec(&SignalEnvelope {
            sdp: offer_sdp,
            ice_servers: if send_ice_in_envelope {
                ice_servers
            } else {
                Vec::new()
            },
        })
        .map_err(|_| PairingError::RemoteUnavailable)?;
        let sealed = seal_sdp(
            &record.sid,
            &record.expected,
            &phone_fp,
            &session_id,
            &env_bytes,
        )?;
        let _ = post_offer(base, ptag, &session_id, &sealed, local_spki, signing_key).await?;
        let deadline = Instant::now() + timeout;
        let answer_deadline = Instant::now() + timeout.min(ANSWER_WAIT_TIMEOUT);
        let answer_blob = loop {
            check_policy()?;
            if Instant::now() >= answer_deadline {
                let _ = tokio::time::timeout(Duration::from_secs(1), pc.close()).await;
                return Err(PairingError::RemoteUnavailable);
            }
            if let Some(ans) = poll_answer(base, ptag, &session_id, local_spki, signing_key).await?
            {
                answer_received = true;
                break ans.payload_b64;
            }
            tokio::time::sleep(ANSWER_POLL_INTERVAL).await;
        };
        let plain = open_sdp(
            &record.sid,
            &record.expected,
            &phone_fp,
            &session_id,
            &answer_blob,
        )?;
        let answer_env: SignalEnvelope =
            serde_json::from_slice(&plain).map_err(|_| PairingError::TlsRejected)?;
        apply_answer(&pc, answer_env.sdp.as_bytes()).await?;
        let remaining = deadline.saturating_duration_since(Instant::now());
        let conn = wait_open(
            pc,
            dc,
            failed,
            remaining.max(Duration::from_secs(2)),
            handle,
        )
        .await?;
        let _pc_guard = conn.peer_conn;
        Channel::connect_remote(
            conn.stream,
            certified_key.clone(),
            record,
            conn.relay,
            check_policy,
        )
        .await
    })
    .await
    .unwrap_or(Err(PairingError::RemoteUnavailable));
    (res, session_id, answer_received)
}
