use crate::error::{PairingError, Result};
use crate::file_sender::Channel;
use crate::key::Spki;
use crate::remote_config::{cellular_allowed, remote_enabled, signaling_url, NetworkClass};
use crate::remote_crypto::pair_tag;
use crate::remote_signal::{request_turn_ticket, IceServerInfo, TurnTicketReply};
use crate::store_rows::Record;
use rustls::sign::{CertifiedKey, SigningKey};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

#[path = "remote_phone_stage.rs"]
mod stage;
use stage::attempt_stage_with_id;

const STUN_STAGE_TIMEOUT: Duration = Duration::from_secs(18);
const TURN_STAGE_TIMEOUT: Duration = Duration::from_secs(20);
const TURN_CACHE_TTL: Duration = Duration::from_secs(15 * 60);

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
        self.connect_inner(
            record,
            local_spki,
            signing_key,
            certified_key,
            None,
            check_policy,
        )
    }

    pub(crate) fn connect_bounded(
        &self,
        record: &Record,
        local_spki: &Spki,
        signing_key: &Arc<dyn SigningKey>,
        certified_key: &Arc<CertifiedKey>,
        limit: Duration,
        check_policy: impl Fn() -> Result<()>,
    ) -> Result<Channel> {
        self.connect_inner(
            record,
            local_spki,
            signing_key,
            certified_key,
            Some(limit),
            check_policy,
        )
    }

    fn connect_inner(
        &self,
        record: &Record,
        local_spki: &Spki,
        signing_key: &Arc<dyn SigningKey>,
        certified_key: &Arc<CertifiedKey>,
        limit: Option<Duration>,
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
            let flow = async {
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
            };
            match limit {
                Some(max) => tokio::time::timeout(max, flow)
                    .await
                    .unwrap_or(Err(PairingError::RemoteUnavailable)),
                None => flow.await,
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
