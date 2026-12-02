use bytes::BytesMut;
use std::future::Future;
use std::io::{self, ErrorKind};
use std::pin::Pin;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc,
};
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tokio::sync::mpsc;
use webrtc::data_channel::{DataChannel, DataChannelEvent};

const MAX_SCTP_CHUNK: usize = 16_384;

type ReserveFuture = Pin<
    Box<
        dyn Future<
                Output = std::result::Result<
                    mpsc::OwnedPermit<BytesMut>,
                    mpsc::error::SendError<()>,
                >,
            > + Send,
    >,
>;

pub(crate) struct DataChannelStream {
    rx: mpsc::Receiver<Vec<u8>>,
    tx: Option<mpsc::Sender<BytesMut>>,
    pending_permit: Option<ReserveFuture>,
    read_buf: Vec<u8>,
    read_pos: usize,
    live: Arc<AtomicBool>,
    close_hook: Option<Arc<dyn Fn() + Send + Sync>>,
}

impl DataChannelStream {
    pub(crate) fn spawn(
        dc: Arc<dyn DataChannel>,
        handle: &tokio::runtime::Handle,
        close_hook: Arc<dyn Fn() + Send + Sync>,
        initial_chunks: Vec<Vec<u8>>,
    ) -> (Self, Arc<AtomicBool>) {
        let (in_tx, in_rx) = mpsc::channel::<Vec<u8>>(64);
        let (out_tx, mut out_rx) = mpsc::channel::<BytesMut>(64);
        let live = Arc::new(AtomicBool::new(true));
        let reader_live = live.clone();
        let writer_live = live.clone();
        let dc_read = dc.clone();
        let hook_read = close_hook.clone();
        handle.spawn(async move {
            for chunk in initial_chunks {
                if !chunk.is_empty() && in_tx.send(chunk).await.is_err() {
                    reader_live.store(false, Ordering::Release);
                    hook_read();
                    return;
                }
            }
            while let Some(event) = dc_read.poll().await {
                match event {
                    DataChannelEvent::OnMessage(msg) => {
                        if !msg.data.is_empty() && in_tx.send(msg.data.to_vec()).await.is_err() {
                            break;
                        }
                    }
                    DataChannelEvent::OnClose | DataChannelEvent::OnError => break,
                    _ => {}
                }
            }
            reader_live.store(false, Ordering::Release);
            hook_read();
        });
        let hook_write = close_hook.clone();
        handle.spawn(async move {
            while let Some(chunk) = out_rx.recv().await {
                if !writer_live.load(Ordering::Acquire) || dc.send(chunk).await.is_err() {
                    writer_live.store(false, Ordering::Release);
                    break;
                }
            }
            let _ = dc.close().await;
            hook_write();
        });
        (
            Self {
                rx: in_rx,
                tx: Some(out_tx),
                pending_permit: None,
                read_buf: Vec::new(),
                read_pos: 0,
                live: live.clone(),
                close_hook: Some(close_hook),
            },
            live,
        )
    }

    pub(crate) fn close_now(&mut self) {
        self.live.store(false, Ordering::Release);
        self.pending_permit = None;
        self.tx = None;
        if let Some(hook) = self.close_hook.take() {
            hook();
        }
    }
}

impl AsyncRead for DataChannelStream {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if buf.remaining() == 0 {
            return Poll::Ready(Ok(()));
        }
        if self.read_pos < self.read_buf.len() {
            let avail = self.read_buf.len() - self.read_pos;
            let take = avail.min(buf.remaining());
            buf.put_slice(&self.read_buf[self.read_pos..self.read_pos + take]);
            self.read_pos += take;
            if self.read_pos >= self.read_buf.len() {
                self.read_buf.clear();
                self.read_pos = 0;
            }
            return Poll::Ready(Ok(()));
        }
        if !self.live.load(Ordering::Acquire) {
            return Poll::Ready(Ok(()));
        }
        loop {
            match self.rx.poll_recv(cx) {
                Poll::Pending => return Poll::Pending,
                Poll::Ready(None) => return Poll::Ready(Ok(())),
                Poll::Ready(Some(chunk)) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    let take = chunk.len().min(buf.remaining());
                    buf.put_slice(&chunk[..take]);
                    if take < chunk.len() {
                        self.read_buf = chunk;
                        self.read_pos = take;
                    }
                    return Poll::Ready(Ok(()));
                }
            }
        }
    }
}

impl AsyncWrite for DataChannelStream {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        bytes: &[u8],
    ) -> Poll<io::Result<usize>> {
        if !self.live.load(Ordering::Acquire) {
            return Poll::Ready(Err(ErrorKind::BrokenPipe.into()));
        }
        if bytes.is_empty() {
            return Poll::Ready(Ok(0));
        }
        let Some(tx) = self.tx.as_ref().cloned() else {
            return Poll::Ready(Err(ErrorKind::BrokenPipe.into()));
        };
        if self.pending_permit.is_none() {
            self.pending_permit = Some(Box::pin(tx.reserve_owned()));
        }
        let mut fut = self.pending_permit.take().expect("pending permit");
        match fut.as_mut().poll(cx) {
            Poll::Pending => {
                self.pending_permit = Some(fut);
                Poll::Pending
            }
            Poll::Ready(Err(_)) => {
                self.live.store(false, Ordering::Release);
                Poll::Ready(Err(ErrorKind::BrokenPipe.into()))
            }
            Poll::Ready(Ok(permit)) => {
                let take = bytes.len().min(MAX_SCTP_CHUNK);
                permit.send(BytesMut::from(&bytes[..take]));
                Poll::Ready(Ok(take))
            }
        }
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        if !self.live.load(Ordering::Acquire) {
            return Poll::Ready(Err(ErrorKind::BrokenPipe.into()));
        }
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.close_now();
        Poll::Ready(Ok(()))
    }
}

impl Drop for DataChannelStream {
    fn drop(&mut self) {
        self.close_now();
    }
}
