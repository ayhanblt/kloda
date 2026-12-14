use crate::error::{PairingError, Result};
use crate::key::Spki;
use crate::remote_stream::DataChannelStream;
use std::io::{self, ErrorKind, Read, Write};
use std::net::{IpAddr, Shutdown, TcpStream};
use std::pin::Pin;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, Mutex,
};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(crate) enum PeerOrigin {
    Lan(IpAddr),
    Remote { pair_id: [u8; 16], relay: bool },
}

#[derive(Clone)]
pub(crate) struct Evidence {
    pub(crate) peer: Spki,
    pub(crate) origin: PeerOrigin,
    state: Arc<LiveState>,
}
impl std::fmt::Debug for Evidence {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("NativeFilePeer")
            .field("origin", &self.origin)
            .finish_non_exhaustive()
    }
}
enum LiveTransport {
    Lan(TcpStream),
    Remote(Arc<AtomicBool>),
}
struct LiveState {
    live: AtomicBool,
    transport: LiveTransport,
    last_progress: Mutex<Instant>,
    progress_seq: AtomicU64,
}
const INACTIVITY: Duration = Duration::from_secs(60);
impl Evidence {
    pub(crate) fn lan(peer: Spki, ip: IpAddr, probe: TcpStream) -> Self {
        Self {
            peer,
            origin: PeerOrigin::Lan(ip),
            state: Arc::new(LiveState {
                live: AtomicBool::new(true),
                transport: LiveTransport::Lan(probe),
                last_progress: Mutex::new(Instant::now()),
                progress_seq: AtomicU64::new(0),
            }),
        }
    }
    #[cfg(not(target_os = "android"))]
    pub(crate) fn remote(
        peer: Spki,
        pair_id: [u8; 16],
        relay: bool,
        remote_live: Arc<AtomicBool>,
    ) -> Self {
        Self {
            peer,
            origin: PeerOrigin::Remote { pair_id, relay },
            state: Arc::new(LiveState {
                live: AtomicBool::new(true),
                transport: LiveTransport::Remote(remote_live),
                last_progress: Mutex::new(Instant::now()),
                progress_seq: AtomicU64::new(0),
            }),
        }
    }
    pub(crate) fn check_live(&self) -> Result<()> {
        let expired = self
            .state
            .last_progress
            .lock()
            .map(|progress| progress.elapsed() >= INACTIVITY)
            .unwrap_or(true);
        if expired {
            self.close();
        }
        if !self.state.live.load(Ordering::Acquire) {
            return Err(PairingError::ConnectionClosed);
        }
        match &self.state.transport {
            LiveTransport::Lan(socket) => {
                let mut byte = [0];
                match socket.peek(&mut byte) {
                    Ok(0) => {
                        self.close();
                        Err(PairingError::ConnectionClosed)
                    }
                    Ok(_) => Ok(()),
                    Err(e) if e.kind() == ErrorKind::WouldBlock => Ok(()),
                    Err(_) => Err(PairingError::ConnectionClosed),
                }
            }
            LiveTransport::Remote(remote_live) => {
                if remote_live.load(Ordering::Acquire) {
                    Ok(())
                } else {
                    self.close();
                    Err(PairingError::ConnectionClosed)
                }
            }
        }
    }
    pub(crate) fn close(&self) {
        self.state.live.store(false, Ordering::Release);
        match &self.state.transport {
            LiveTransport::Lan(socket) => {
                let _ = socket.shutdown(Shutdown::Both);
            }
            LiveTransport::Remote(remote_live) => remote_live.store(false, Ordering::Release),
        }
    }
    pub(crate) fn same_channel(&self, other: &Self) -> bool {
        Arc::ptr_eq(&self.state, &other.state)
    }
    #[cfg_attr(target_os = "android", allow(dead_code))]
    pub(crate) fn progress_seq(&self) -> u64 {
        self.state.progress_seq.load(Ordering::Relaxed)
    }
    pub(super) fn note_progress(&self) -> io::Result<()> {
        let mut progress = self
            .state
            .last_progress
            .lock()
            .map_err(|_| ErrorKind::BrokenPipe)?;
        if progress.elapsed() >= INACTIVITY || !self.state.live.load(Ordering::Acquire) {
            drop(progress);
            self.close();
            return Err(ErrorKind::TimedOut.into());
        }
        *progress = Instant::now();
        self.state.progress_seq.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }
}

pub(crate) enum PeerStream {
    Lan(tokio::net::TcpStream),
    Remote(DataChannelStream),
}
impl AsyncRead for PeerStream {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Lan(s) => Pin::new(s).poll_read(cx, buf),
            Self::Remote(s) => Pin::new(s).poll_read(cx, buf),
        }
    }
}
impl AsyncWrite for PeerStream {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        match self.get_mut() {
            Self::Lan(s) => Pin::new(s).poll_write(cx, buf),
            Self::Remote(s) => Pin::new(s).poll_write(cx, buf),
        }
    }
    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Lan(s) => Pin::new(s).poll_flush(cx),
            Self::Remote(s) => Pin::new(s).poll_flush(cx),
        }
    }
    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        match self.get_mut() {
            Self::Lan(s) => Pin::new(s).poll_shutdown(cx),
            Self::Remote(s) => Pin::new(s).poll_shutdown(cx),
        }
    }
}

pub(super) struct PollIo<'a, 'b>(
    pub(super) &'a mut PeerStream,
    pub(super) &'a mut Context<'b>,
);
impl Read for PollIo<'_, '_> {
    fn read(&mut self, bytes: &mut [u8]) -> io::Result<usize> {
        let mut buf = ReadBuf::new(bytes);
        match Pin::new(&mut *self.0).poll_read(self.1, &mut buf) {
            Poll::Ready(Ok(())) => Ok(buf.filled().len()),
            Poll::Ready(Err(e)) => Err(e),
            Poll::Pending => Err(ErrorKind::WouldBlock.into()),
        }
    }
}
impl Write for PollIo<'_, '_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        match Pin::new(&mut *self.0).poll_write(self.1, bytes) {
            Poll::Ready(res) => res,
            Poll::Pending => Err(ErrorKind::WouldBlock.into()),
        }
    }
    fn flush(&mut self) -> io::Result<()> {
        match Pin::new(&mut *self.0).poll_flush(self.1) {
            Poll::Ready(res) => res,
            Poll::Pending => Err(ErrorKind::WouldBlock.into()),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn progress(evidence: &Evidence) -> std::sync::MutexGuard<'_, Instant> {
        evidence.state.last_progress.lock().unwrap()
    }
    #[test]
    fn real_socket_inactivity_expires_without_commands_extending_it() {
        let listener = std::net::TcpListener::bind((std::net::Ipv4Addr::LOCALHOST, 0)).unwrap();
        let _peer = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (socket, address) = listener.accept().unwrap();
        socket.set_nonblocking(true).unwrap();
        let evidence = Evidence::lan(
            crate::state::test_support::key("phone"),
            address.ip(),
            socket,
        );
        assert!(evidence.same_channel(&evidence.clone()));
        let previous = Instant::now() - Duration::from_secs(5);
        *progress(&evidence) = previous;
        evidence.check_live().unwrap();
        assert_eq!(*progress(&evidence), previous);
        evidence.note_progress().unwrap();
        assert!(*progress(&evidence) > previous);
        *progress(&evidence) = Instant::now() - INACTIVITY;
        assert_eq!(evidence.check_live(), Err(PairingError::ConnectionClosed));
        assert!(evidence.note_progress().is_err());
    }
}
