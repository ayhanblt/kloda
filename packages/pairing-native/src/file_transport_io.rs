use crate::error::{PairingError, Result};
use crate::key::Spki;
#[cfg(not(target_os = "android"))]
use crate::remote_stream::DataChannelStream;
use rustls::Connection;
use std::io::{self, ErrorKind, Read, Write};
use std::net::TcpStream;
use std::pin::Pin;
#[cfg(not(target_os = "android"))]
use std::sync::{atomic::AtomicBool, Arc};
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

#[path = "file_transport_peer.rs"]
mod peer;
pub(crate) use peer::{Evidence, PeerOrigin, PeerStream};
use peer::PollIo;

/// Only an already completed full native FILE handshake can create this stream.
pub(crate) struct TlsIo {
    stream: PeerStream,
    connection: Connection,
    evidence: Evidence,
}
impl TlsIo {
    pub(crate) fn new(socket: TcpStream, mut connection: Connection, peer: Spki) -> Result<Self> {
        socket
            .set_nonblocking(true)
            .map_err(|_| PairingError::ConnectionClosed)?;
        let _ = socket.set_nodelay(true);
        let ip = socket
            .peer_addr()
            .map_err(|_| PairingError::ConnectionClosed)?
            .ip();
        let probe = socket
            .try_clone()
            .map_err(|_| PairingError::ConnectionClosed)?;
        let socket =
            tokio::net::TcpStream::from_std(socket).map_err(|_| PairingError::ConnectionClosed)?;
        connection.set_buffer_limit(Some(crate::file_protocol::CHUNK_LIMIT + 8192));
        Ok(Self {
            stream: PeerStream::Lan(socket),
            connection,
            evidence: Evidence::lan(peer, ip, probe),
        })
    }
    #[cfg(not(target_os = "android"))]
    pub(crate) fn new_remote(
        stream: DataChannelStream,
        remote_live: Arc<AtomicBool>,
        mut connection: Connection,
        peer: Spki,
        pair_id: [u8; 16],
        relay: bool,
    ) -> Self {
        connection.set_buffer_limit(Some(crate::file_protocol::CHUNK_LIMIT + 8192));
        Self {
            stream: PeerStream::Remote(stream),
            connection,
            evidence: Evidence::remote(peer, pair_id, relay, remote_live),
        }
    }
    pub(crate) fn evidence(&self) -> Evidence {
        self.evidence.clone()
    }
    fn flush_tls(&mut self, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if self.evidence.check_live().is_err() {
            return Poll::Ready(Err(ErrorKind::BrokenPipe.into()));
        }
        while self.connection.wants_write() {
            let mut io = PollIo(&mut self.stream, cx);
            match self.connection.write_tls(&mut io) {
                Ok(0) => return Poll::Ready(Err(ErrorKind::BrokenPipe.into())),
                Ok(_) => {
                    if let Err(error) = self.evidence.note_progress() {
                        return Poll::Ready(Err(error));
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => return Poll::Pending,
                Err(e) => return Poll::Ready(Err(e)),
            }
        }
        Poll::Ready(Ok(()))
    }
}
impl AsyncRead for TlsIo {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        output: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        if this.evidence.check_live().is_err() {
            return Poll::Ready(Err(ErrorKind::BrokenPipe.into()));
        }
        if output.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        loop {
            match this.connection.reader().read(output.initialize_unfilled()) {
                Ok(n) => {
                    output.advance(n);
                    return Poll::Ready(Ok(()));
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => (),
                Err(e) => return Poll::Ready(Err(e)),
            }
            if let Poll::Ready(Err(e)) = this.flush_tls(cx) {
                return Poll::Ready(Err(e));
            }
            let read_res = {
                let mut io = PollIo(&mut this.stream, cx);
                this.connection.read_tls(&mut io)
            };
            match read_res {
                Ok(0) => {
                    this.evidence.close();
                    return Poll::Ready(Err(ErrorKind::UnexpectedEof.into()));
                }
                Ok(_) => {
                    if let Err(error) = this.evidence.note_progress() {
                        return Poll::Ready(Err(error));
                    }
                    match this.connection.process_new_packets() {
                        Ok(state) => {
                            if state.peer_has_closed() {
                                this.evidence.close();
                            }
                        }
                        Err(e) => {
                            this.evidence.close();
                            return Poll::Ready(Err(io::Error::other(e)));
                        }
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => return Poll::Pending,
                Err(e) => {
                    this.evidence.close();
                    return Poll::Ready(Err(e));
                }
            }
        }
    }
}
impl AsyncWrite for TlsIo {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        let this = self.get_mut();
        match this.flush_tls(cx) {
            Poll::Ready(Ok(())) => (),
            Poll::Ready(Err(e)) => return Poll::Ready(Err(e)),
            Poll::Pending => return Poll::Pending,
        }
        Poll::Ready(this.connection.writer().write(bytes))
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.get_mut().flush_tls(cx)
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let this = self.get_mut();
        this.connection.send_close_notify();
        match this.flush_tls(cx) {
            Poll::Ready(Ok(())) => {
                this.evidence.close();
                Poll::Ready(Ok(()))
            }
            other => other,
        }
    }
}
impl Drop for TlsIo {
    fn drop(&mut self) {
        self.evidence.close();
    }
}
