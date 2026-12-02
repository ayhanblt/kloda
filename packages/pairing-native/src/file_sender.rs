use crate::error::{PairingError, Result};
use crate::file_sender_command::{Command, Reply, Task};
use crate::file_transport_io::PeerStream;
use crate::remote_stream::DataChannelStream;
use crate::store_rows::Record;
use axum::body::{to_bytes, Body, Bytes};
use axum::http::{Request, Response};
use hyper_util::rt::TokioIo;
use rustls::pki_types::ServerName;
use rustls::sign::CertifiedKey;
use std::future::Future;
use std::net::{IpAddr, Ipv4Addr, TcpStream};
use std::pin::Pin;
use std::sync::Arc;
use std::task::Poll;

#[path = "file_sender_request.rs"]
mod request;

type Connection = hyper::client::conn::http1::Connection<
    TokioIo<tokio_rustls::client::TlsStream<PeerStream>>,
    Body,
>;
#[derive(Clone, Copy, Eq, PartialEq)]
enum ChannelMode {
    Lan,
    Remote { relay: bool },
}
pub(crate) struct Channel {
    sender: hyper::client::conn::http1::SendRequest<Body>,
    connection: Pin<Box<Connection>>,
    pub(crate) record: Record,
    operations: Vec<crate::file_protocol::Operation>,
    mode: ChannelMode,
}
impl Channel {
    pub(crate) async fn connect(
        socket: TcpStream,
        key: Arc<CertifiedKey>,
        record: &Record,
        check_route: impl Fn() -> Result<()>,
    ) -> Result<Self> {
        let hint = record.hint.as_ref().ok_or(PairingError::LanUnavailable)?;
        let address = socket
            .peer_addr()
            .map_err(|_| PairingError::ConnectionClosed)?;
        if address.ip() != hint.ip || address.port() != hint.port {
            return Err(PairingError::LanUnavailable);
        }
        check_route()?;
        socket
            .set_nonblocking(true)
            .map_err(|_| PairingError::ConnectionClosed)?;
        let _ = socket.set_nodelay(true);
        let socket =
            tokio::net::TcpStream::from_std(socket).map_err(|_| PairingError::ConnectionClosed)?;
        Self::handshake(
            PeerStream::Lan(socket),
            ServerName::IpAddress(hint.ip.into()),
            key,
            record,
            ChannelMode::Lan,
            check_route,
        )
        .await
    }
    pub(crate) async fn connect_remote(
        stream: DataChannelStream,
        key: Arc<CertifiedKey>,
        record: &Record,
        relay: bool,
        check_policy: impl Fn() -> Result<()>,
    ) -> Result<Self> {
        Self::handshake(
            PeerStream::Remote(stream),
            ServerName::IpAddress(IpAddr::V4(Ipv4Addr::UNSPECIFIED).into()),
            key,
            record,
            ChannelMode::Remote { relay },
            check_policy,
        )
        .await
    }
    async fn handshake(
        stream: PeerStream,
        server_name: ServerName<'static>,
        key: Arc<CertifiedKey>,
        record: &Record,
        mode: ChannelMode,
        check_route: impl Fn() -> Result<()>,
    ) -> Result<Self> {
        let peer = record.peer.as_ref().ok_or(PairingError::TlsRejected)?;
        check_route()?;
        let (config, verifier) = crate::tls_config::client_config(key, record.expected)?;
        let tls = tokio_rustls::TlsConnector::from(config)
            .connect(server_name, stream)
            .await
            .map_err(|_| PairingError::TlsRejected)?;
        if !crate::tls_config::full_profile(tls.get_ref().1, crate::file_protocol::ALPN) {
            return Err(PairingError::TlsRejected);
        }
        let actual = verifier
            .verified_key
            .lock()
            .map_err(|_| PairingError::TlsRejected)?
            .clone()
            .ok_or(PairingError::TlsRejected)?;
        if &actual != peer || actual.fingerprint() != record.expected {
            return Err(PairingError::TlsRejected);
        }
        check_route()?;
        let (sender, connection) = hyper::client::conn::http1::handshake(TokioIo::new(tls))
            .await
            .map_err(|_| PairingError::ConnectionClosed)?;
        Ok(Self {
            sender,
            connection: Box::pin(connection),
            record: record.clone(),
            operations: Vec::new(),
            mode,
        })
    }
    pub(crate) fn transport_mode(&self) -> &'static str {
        match self.mode {
            ChannelMode::Lan => "lan",
            ChannelMode::Remote { relay: false } => "remote_p2p",
            ChannelMode::Remote { relay: true } => "remote_relay",
        }
    }
    pub(crate) fn is_remote(&self) -> bool {
        matches!(self.mode, ChannelMode::Remote { .. })
    }
    fn operation(&self, id: &str) -> Option<&crate::file_protocol::Operation> {
        self.operations.iter().find(|op| op.id == id)
    }
    fn remember(&mut self, operation: crate::file_protocol::Operation) {
        self.operations.retain(|op| op.id != operation.id);
        self.operations.push(operation);
        if self.operations.len() > 16 {
            self.operations.remove(0);
        }
    }
    pub(crate) fn matches(&self, record: &Record) -> bool {
        self.record.sid == record.sid
            && self.record.peer == record.peer
            && self.record.expected == record.expected
            && (self.is_remote()
                || self.record.hint.as_ref().map(|h| (h.ip, h.port))
                    == record.hint.as_ref().map(|h| (h.ip, h.port)))
    }
    pub(crate) async fn exchange(
        &mut self,
        request: Request<Body>,
        limit: usize,
        check_route: impl Fn() -> Result<()>,
    ) -> Result<Response<Bytes>> {
        check_route()?;
        let sender = &mut self.sender;
        let exchange = async {
            sender
                .ready()
                .await
                .map_err(|_| PairingError::ConnectionClosed)?;
            let response = sender
                .send_request(request)
                .await
                .map_err(|_| PairingError::OutcomeUnknown)?;
            let (parts, body) = response.into_parts();
            let bytes = to_bytes(Body::new(body), limit)
                .await
                .map_err(|_| PairingError::OutcomeUnknown)?;
            check_route()?;
            Ok(Response::from_parts(parts, bytes))
        };
        let mut exchange = std::pin::pin!(exchange);
        let connection = &mut self.connection;
        // No detached driver: one owner polls and drops both halves, including hardware TLS keys.
        std::future::poll_fn(|cx| {
            if let Err(error) = check_route() {
                return Poll::Ready(Err(error));
            }
            if let Poll::Ready(result) = exchange.as_mut().poll(cx) {
                return Poll::Ready(result);
            }
            if connection.as_mut().poll(cx).is_ready() {
                if let Poll::Ready(result) = exchange.as_mut().poll(cx) {
                    return Poll::Ready(result);
                }
                return Poll::Ready(Err(PairingError::OutcomeUnknown));
            }
            exchange.as_mut().poll(cx)
        })
        .await
    }
    pub(crate) async fn transfer(
        &mut self,
        task: Task,
        check_route: impl Fn() -> Result<()>,
    ) -> Result<Reply> {
        let target_id = match &task.command {
            Command::Status { id }
            | Command::Chunk { id, .. }
            | Command::Finalize { id }
            | Command::Restore { id, .. } => Some(id.as_str()),
            Command::Create { .. } | Command::List { .. } | Command::Scope => None,
        };
        if let Command::Chunk { id, offset, length } = &task.command {
            let old = self
                .operation(id)
                .ok_or(PairingError::CandidateStale)?;
            let end = offset
                .checked_add(*length as u64)
                .ok_or(PairingError::InvalidRequest)?;
            if old.state != crate::file_protocol::OperationState::Receiving
                || end > old.size
                || *offset > old.offset
                || (*offset < old.offset && end > old.offset)
            {
                return Err(PairingError::InvalidRequest);
            }
            if task
                .file
                .as_ref()
                .ok_or(PairingError::InvalidRequest)?
                .metadata()
                .map_err(|_| PairingError::BackupUnavailable)?
                .len()
                != old.size
            {
                return Err(PairingError::InvalidRequest);
            }
        }
        let (request, limit) = request::build(&self.record, &task)?;
        let response = self.exchange(request, limit, &check_route).await?;
        check_route()?;
        let previous = target_id.and_then(|id| self.operation(id));
        let mut reply = crate::file_sender_ack::decode(response, &task, previous)?;
        reply.transport_mode = Some(self.transport_mode());
        if let Some(operation) = &reply.operation {
            self.remember(operation.clone());
        }
        Ok(reply)
    }
}
