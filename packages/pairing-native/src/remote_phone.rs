use crate::error::{PairingError, Result};
use crate::file_sender::Channel;
use crate::key::Spki;
use crate::remote_config::{cellular_allowed, remote_enabled, signaling_url, NetworkClass};
use crate::remote_crypto::{open_sdp, pair_tag, random_session_id, seal_sdp};
use crate::remote_signal::{
    poll_answer, post_offer, request_turn_ticket, IceServerInfo, TurnTicketReply,
};
use crate::remote_webrtc::{apply_answer, create_offer, wait_open};
use crate::store_rows::Record;
use rustls::sign::{CertifiedKey, SigningKey};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

const STUN_STAGE_TIMEOUT: Duration = Duration::from_secs(18);
const ANSWER_WAIT_TIMEOUT: Duration = Duration::from_secs(10);
const TURN_STAGE_TIMEOUT: Duration = Duration::from_secs(20);
const ANSWER_POLL_INTERVAL: Duration = Duration::from_millis(350);
const TURN_CACHE_TTL: Duration = Duration::from_secs(15 * 60);

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignalEnvelope {
    sdp: String,
    #[serde(default)]
    ice_servers: Vec<IceServerInfo>,
}

#[derive(Clone)]
struct CachedTurn {
    pair_tag: String,
    ice_servers: Vec<IceServerInfo>,
    expires_at: Instant,
}

pub(crate) struct RemotePhone {
    runtime: Option<tokio::runtime::Runtime>,
    turn_cache: Mutex<Option<CachedTurn>>,
}

impl RemotePhone {
    pub(crate) fn new() -> Result<Self> {
        let runtime = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(1)
            .thread_name("kloda-remote-phone")
            .enable_all()
            .build()
            .map_err(|_| PairingError::NativeUnsupported)?;
        Ok(Self {
            runtime: Some(runtime),
            turn_cache: Mutex::new(None),
        })
    }

    pub(crate) fn connect(
        &self,
        record: &Record,
        local_spki: &Spki,
        signing_key: &Arc<dyn SigningKey>,
        certified_key: &Arc<CertifiedKey>,
        check_policy: impl Fn() -> Result<()>,
    ) -> Result<Channel> {
        if !remote_enabled() {
            return Err(PairingError::LanUnavailable);
        }
        check_policy()?;
        let runtime = self
            .runtime
            .as_ref()
            .ok_or(PairingError::ConnectionClosed)?;
        let handle = runtime.handle().clone();
        let base = signaling_url();
        if base.is_empty() {
            return Err(PairingError::LanUnavailable);
        }
        let phone_fp = local_spki.fingerprint();
        let ptag = pair_tag(&record.sid, &record.expected, &phone_fp);
        let cached_turn = self.cached_turn(&ptag);
        let result = runtime.block_on(async {
            if let Some(servers) = cached_turn {
                if let (Ok(channel), _, _) = attempt_stage_with_id(
                    &handle,
                    &base,
                    &ptag,
                    record,
                    local_spki,
                    signing_key,
                    certified_key,
                    servers,
                    true,
                    TURN_STAGE_TIMEOUT,
                    &check_policy,
                )
                .await
                {
                    return Ok((channel, None));
                }
            }
            let stun = if cfg!(test) {
                Vec::new()
            } else {
                vec![IceServerInfo {
                    urls: vec!["stun:stun.cloudflare.com:3478".to_owned()],
                    username: None,
                    credential: None,
                }]
            };
            let (first_res, session_id, answer_received) = attempt_stage_with_id(
                &handle,
                &base,
                &ptag,
                record,
                local_spki,
                signing_key,
                certified_key,
                stun,
                false,
                STUN_STAGE_TIMEOUT,
                &check_policy,
            )
            .await;
            match first_res {
                Ok(channel) => Ok((channel, None)),
                Err(err) if !should_fallback_to_turn(&err, answer_received) => Err(err),
                Err(_) => {
                    check_policy()?;
                    let ticket: TurnTicketReply = request_turn_ticket(
                        &base,
                        &ptag,
                        "phone",
                        &session_id,
                        local_spki,
                        signing_key,
                    )
                    .await?;
                    if ticket.turn_capped {
                        return Err(PairingError::TurnQuotaExceeded);
                    }
                    if !ticket.ice_servers.iter().any(|s| s.username.is_some()) {
                        return Err(PairingError::RemoteUnavailable);
                    }
                    let (res, _, _) = attempt_stage_with_id(
                        &handle,
                        &base,
                        &ptag,
                        record,
                        local_spki,
                        signing_key,
                        certified_key,
                        ticket.ice_servers.clone(),
                        true,
                        TURN_STAGE_TIMEOUT,
                        &check_policy,
                    )
                    .await;
                    Ok((res?, Some(ticket.ice_servers)))
                }
            }
        })?;
        if let Some(servers) = result.1 {
            self.store_turn(ptag, servers);
        }
        Ok(result.0)
    }

    fn cached_turn(&self, pair_tag: &str) -> Option<Vec<IceServerInfo>> {
        let mut guard = self.turn_cache.lock().ok()?;
        if let Some(entry) = guard.as_ref() {
            if entry.pair_tag == pair_tag && entry.expires_at > Instant::now() {
                return Some(entry.ice_servers.clone());
            }
        }
        *guard = None;
        None
    }

    fn store_turn(&self, pair_tag: String, ice_servers: Vec<IceServerInfo>) {
        if let Ok(mut guard) = self.turn_cache.lock() {
            *guard = Some(CachedTurn {
                pair_tag,
                ice_servers,
                expires_at: Instant::now() + TURN_CACHE_TTL,
            });
        }
    }

    pub(crate) fn shutdown(&mut self) {
        if let Some(rt) = self.runtime.take() {
            rt.shutdown_timeout(Duration::from_secs(2));
        }
    }
}

impl Drop for RemotePhone {
    fn drop(&mut self) {
        self.shutdown();
    }
}

#[allow(clippy::too_many_arguments)]
async fn attempt_stage_with_id(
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
    let res = async {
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
                let _ = pc.close().await;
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
    }
    .await;
    (res, session_id, answer_received)
}

pub(crate) fn should_fallback_to_turn(err: &PairingError, answer_received: bool) -> bool {
    !matches!(
        err,
        PairingError::Cancelled | PairingError::CellularDisabled
    ) && answer_received
}

#[cfg(test)]
#[path = "remote_phone_tests.rs"]
mod tests;

pub(crate) fn check_remote_policy(class: NetworkClass) -> Result<()> {
    match class {
        NetworkClass::Wifi | NetworkClass::Ethernet => Ok(()),
        NetworkClass::Cellular => {
            if cellular_allowed() {
                Ok(())
            } else {
                Err(PairingError::CellularDisabled)
            }
        }
        NetworkClass::None => Err(PairingError::LanUnavailable),
    }
}
