use super::Session;
use crate::error::{PairingError, Result};
use crate::frame::Frame;
use std::io::{ErrorKind, Read, Write};
use zeroize::Zeroizing;

impl Session {
    pub(crate) fn next_frame(&mut self, now: u64) -> Result<Option<Frame>> {
        if !self.established {
            return Ok(None);
        }
        if self.is_file() {
            return Err(PairingError::TlsRejected);
        }
        let connection = self.connection.as_mut().ok_or(PairingError::TlsRejected)?;
        let mut buffer = Zeroizing::new([0; 52]);
        loop {
            let limit = self.decoder.read_bound();
            match connection.reader().read(&mut buffer[..limit]) {
                Ok(0) => {
                    self.decoder.finish()?;
                    return Err(PairingError::ConnectionClosed);
                }
                Ok(count) => {
                    if self.partial_since.is_none() {
                        self.partial_since = Some(now)
                    }
                    let (_, frame) = self.decoder.feed(&buffer[..count])?;
                    buffer.fill(0);
                    if frame.is_some() {
                        self.partial_since = None;
                        return Ok(frame);
                    }
                }
                Err(e) if e.kind() == ErrorKind::WouldBlock => return Ok(None),
                Err(_) => return Err(PairingError::ConnectionClosed),
            }
        }
    }

    pub(crate) fn send(&mut self, frame: &Frame) -> Result<()> {
        if !self.established || self.outbound || self.is_file() {
            return Err(PairingError::TlsRejected);
        }
        let mut encoded = Zeroizing::new([0; 52]);
        let length = frame.encode(&mut encoded);
        self.connection
            .as_mut()
            .ok_or(PairingError::TlsRejected)?
            .writer()
            .write_all(&encoded[..length])
            .map_err(|_| PairingError::ConnectionClosed)?;
        self.outbound = true;
        self.flush()
    }

    pub(crate) fn sent(&mut self) -> Result<bool> {
        self.flush()?;
        if self.outbound
            && !self
                .connection
                .as_ref()
                .ok_or(PairingError::TlsRejected)?
                .wants_write()
        {
            self.outbound = false;
            return Ok(true);
        }
        Ok(false)
    }

    pub(super) fn flush(&mut self) -> Result<()> {
        let connection = self.connection.as_mut().ok_or(PairingError::TlsRejected)?;
        let socket = self.socket.as_mut().ok_or(PairingError::ConnectionClosed)?;
        while connection.wants_write() {
            match connection.write_tls(socket) {
                Ok(0) => return Err(PairingError::ConnectionClosed),
                Ok(_) => (),
                Err(e) if e.kind() == ErrorKind::WouldBlock => break,
                Err(_) => return Err(PairingError::ConnectionClosed),
            }
        }
        Ok(())
    }
}
