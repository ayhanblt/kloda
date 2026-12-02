use crate::error::{PairingError, Result};
use crate::remote_signal::IceServerInfo;
use crate::remote_stream::DataChannelStream;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, Instant};
use tokio::sync::{oneshot, Notify};
use webrtc::data_channel::{
    DataChannel, DataChannelEvent, RTCDataChannelInit, RTCDataChannelState,
};
use webrtc::peer_connection::{
    PeerConnection, PeerConnectionBuilder, PeerConnectionEventHandler, RTCConfigurationBuilder,
    RTCIceCandidateType, RTCIceGatheringState, RTCIceServer, RTCPeerConnectionState,
    RTCSessionDescription, RTCStatsReportEntry, StatsSelector,
};

pub(crate) const DATA_CHANNEL_LABEL: &str = "kloda-mtls-v1";

pub(crate) struct RemoteConnection {
    pub(crate) stream: DataChannelStream,
    pub(crate) live: Arc<AtomicBool>,
    pub(crate) relay: bool,
    pub(crate) peer_conn: Arc<dyn PeerConnection>,
}

struct Handler {
    gathered: Arc<Notify>,
    failed: Arc<Notify>,
    dc_tx: Mutex<Option<oneshot::Sender<Arc<dyn DataChannel>>>>,
}

#[async_trait::async_trait]
impl PeerConnectionEventHandler for Handler {
    async fn on_ice_gathering_state_change(&self, state: RTCIceGatheringState) {
        if state == RTCIceGatheringState::Complete {
            self.gathered.notify_waiters();
        }
    }

    async fn on_connection_state_change(&self, state: RTCPeerConnectionState) {
        if matches!(
            state,
            RTCPeerConnectionState::Failed | RTCPeerConnectionState::Closed
        ) {
            self.failed.notify_waiters();
        }
    }

    async fn on_data_channel(&self, dc: Arc<dyn DataChannel>) {
        if let Ok(mut guard) = self.dc_tx.lock() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(dc);
            }
        }
    }
}

fn to_rtc_ice(servers: Vec<IceServerInfo>) -> Vec<RTCIceServer> {
    servers
        .into_iter()
        .map(|s| RTCIceServer {
            urls: s.urls,
            username: s.username.unwrap_or_default(),
            credential: s.credential.unwrap_or_default(),
            ..Default::default()
        })
        .collect()
}

async fn build_peer(
    ice_servers: Vec<IceServerInfo>,
    dc_tx: Option<oneshot::Sender<Arc<dyn DataChannel>>>,
) -> Result<(Arc<dyn PeerConnection>, Arc<Notify>, Arc<Notify>)> {
    let gathered = Arc::new(Notify::new());
    let failed = Arc::new(Notify::new());
    let handler = Arc::new(Handler {
        gathered: gathered.clone(),
        failed: failed.clone(),
        dc_tx: Mutex::new(dc_tx),
    });
    let config = RTCConfigurationBuilder::new()
        .with_ice_servers(to_rtc_ice(ice_servers))
        .build();
    let addrs = if cfg!(test) {
        vec!["127.0.0.1:0"]
    } else {
        vec!["0.0.0.0:0"]
    };
    let pc = PeerConnectionBuilder::new()
        .with_configuration(config)
        .with_handler(handler)
        .with_udp_addrs(addrs)
        .with_data_channel_send_buffer_limit(2 * 1024 * 1024)
        .build()
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    Ok((Arc::new(pc), gathered, failed))
}

async fn gather_local_sdp(
    pc: &Arc<dyn PeerConnection>,
    gathered: &Arc<Notify>,
    timeout: Duration,
) -> Result<RTCSessionDescription> {
    let _ = tokio::time::timeout(timeout, gathered.notified()).await;
    pc.local_description()
        .await
        .ok_or(PairingError::RemoteUnavailable)
}

pub(crate) async fn create_offer(
    ice_servers: Vec<IceServerInfo>,
    gather_timeout: Duration,
) -> Result<(
    Arc<dyn PeerConnection>,
    Arc<dyn DataChannel>,
    String,
    Arc<Notify>,
)> {
    let (pc, gathered, failed) = build_peer(ice_servers, None).await?;
    let init = RTCDataChannelInit {
        ordered: true,
        ..Default::default()
    };
    let dc = pc
        .create_data_channel(DATA_CHANNEL_LABEL, Some(init))
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    let offer = pc
        .create_offer(None)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    pc.set_local_description(offer)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    let complete = gather_local_sdp(&pc, &gathered, gather_timeout).await?;
    let json = serde_json::to_string(&complete).map_err(|_| PairingError::RemoteUnavailable)?;
    Ok((pc, dc, json, failed))
}

pub(crate) async fn accept_offer(
    offer_json: &[u8],
    ice_servers: Vec<IceServerInfo>,
    gather_timeout: Duration,
) -> Result<(
    Arc<dyn PeerConnection>,
    oneshot::Receiver<Arc<dyn DataChannel>>,
    String,
    Arc<Notify>,
)> {
    let offer: RTCSessionDescription =
        serde_json::from_slice(offer_json).map_err(|_| PairingError::TlsRejected)?;
    let (dc_tx, dc_rx) = oneshot::channel();
    let (pc, gathered, failed) = build_peer(ice_servers, Some(dc_tx)).await?;
    pc.set_remote_description(offer)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    let answer = pc
        .create_answer(None)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    pc.set_local_description(answer)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)?;
    let complete = gather_local_sdp(&pc, &gathered, gather_timeout).await?;
    let json = serde_json::to_string(&complete).map_err(|_| PairingError::RemoteUnavailable)?;
    Ok((pc, dc_rx, json, failed))
}

pub(crate) async fn apply_answer(pc: &Arc<dyn PeerConnection>, answer_json: &[u8]) -> Result<()> {
    let answer: RTCSessionDescription =
        serde_json::from_slice(answer_json).map_err(|_| PairingError::TlsRejected)?;
    pc.set_remote_description(answer)
        .await
        .map_err(|_| PairingError::RemoteUnavailable)
}

pub(crate) async fn wait_open(
    pc: Arc<dyn PeerConnection>,
    dc: Arc<dyn DataChannel>,
    failed: Arc<Notify>,
    timeout: Duration,
    handle: &tokio::runtime::Handle,
) -> Result<RemoteConnection> {
    let initial_chunks = tokio::time::timeout(timeout, async {
        let mut buffered = Vec::new();
        if dc.ready_state().await == Ok(RTCDataChannelState::Open) {
            return Ok(buffered);
        }
        tokio::select! {
            _ = failed.notified() => Err(PairingError::RemoteUnavailable),
            res = async {
                while let Some(event) = dc.poll().await {
                    match event {
                        DataChannelEvent::OnOpen => return Ok(buffered),
                        DataChannelEvent::OnMessage(msg) => {
                            if !msg.data.is_empty() {
                                buffered.push(msg.data.to_vec());
                            }
                        }
                        DataChannelEvent::OnClose | DataChannelEvent::OnError => {
                            return Err(PairingError::RemoteUnavailable);
                        }
                        _ => {}
                    }
                }
                Err(PairingError::RemoteUnavailable)
            } => res
        }
    })
    .await
    .map_err(|_| PairingError::RemoteUnavailable)??;
    let relay = is_relay(&pc).await;
    let pc_close = pc.clone();
    let rt_close = handle.clone();
    let closed_once = Arc::new(AtomicBool::new(false));
    let hook: Arc<dyn Fn() + Send + Sync> = Arc::new(move || {
        if !closed_once.swap(true, Ordering::AcqRel) {
            let pc = pc_close.clone();
            rt_close.spawn(async move {
                let _ = pc.close().await;
            });
        }
    });
    let (stream, live) = DataChannelStream::spawn(dc, handle, hook, initial_chunks);
    Ok(RemoteConnection {
        stream,
        live,
        relay,
        peer_conn: pc,
    })
}

pub(crate) async fn is_relay(pc: &Arc<dyn PeerConnection>) -> bool {
    let report = pc.get_stats(Instant::now(), StatsSelector::None).await;
    for pair in report.candidate_pairs() {
        if !pair.nominated {
            continue;
        }
        let local_relay = matches!(
            report.get(&pair.local_candidate_id),
            Some(RTCStatsReportEntry::LocalCandidate(c)) if c.candidate_type == RTCIceCandidateType::Relay
        );
        let remote_relay = matches!(
            report.get(&pair.remote_candidate_id),
            Some(RTCStatsReportEntry::RemoteCandidate(c)) if c.candidate_type == RTCIceCandidateType::Relay
        );
        if local_relay || remote_relay {
            return true;
        }
    }
    false
}
