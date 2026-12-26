//! Reusable SFTP session handle for multi-file runs; caller owns route/source/profile authority.
use crate::{Error, NativeReceipt, Result, bridge::Callback, request::Request, session::Session};
use std::{
    collections::HashMap,
    ffi::c_void,
    fs::File,
    net::IpAddr,
    os::fd::FromRawFd,
    panic::{AssertUnwindSafe, catch_unwind},
    sync::{
        Arc, LazyLock, Mutex,
        atomic::{AtomicU64, Ordering},
    },
};

#[derive(PartialEq, Eq)]
struct BoundTarget {
    address: IpAddr,
    port: u16,
    fingerprint: String,
    username: String,
    root: String,
}

impl BoundTarget {
    fn from_request(req: &Request) -> Self {
        Self {
            address: req.address,
            port: req.port,
            fingerprint: req.fingerprint.clone(),
            username: req.username.clone(),
            root: req.root.clone(),
        }
    }
}

struct OpenSftp {
    runtime: tokio::runtime::Runtime,
    session: Session,
    target: BoundTarget,
}

static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
static SESSIONS: LazyLock<Mutex<HashMap<u64, Arc<Mutex<OpenSftp>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

struct Owner {
    callback: Callback,
    context: *mut c_void,
}

impl NativeReceipt for Owner {
    fn admit(&mut self) -> Result<()> {
        if unsafe { (self.callback)(self.context, 0, 0) } == 0 {
            Ok(())
        } else {
            Err(Error::Admission)
        }
    }
    fn record(&mut self, ack: crate::Ack) -> Result<()> {
        let (event, bytes) = match ack {
            crate::Ack::Created => (1, 0),
            crate::Ack::DataFlushed(n) => (2, n),
            crate::Ack::Closed => (3, 0),
            crate::Ack::Renamed => (4, 0),
            crate::Ack::BytesVerified => (5, 0),
        };
        if unsafe { (self.callback)(self.context, event, bytes) } == 0 {
            Ok(())
        } else {
            Err(Error::Journal)
        }
    }
}

/// # Safety
/// Consumes `socket_fd` on every return. `json` points to `length` readable bytes.
/// `out_handle` must be writable and non-null. Callbacks remain valid synchronously.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sftp_session_open(
    json: *const u8,
    length: usize,
    socket_fd: i32,
    callback: Option<Callback>,
    context: *mut c_void,
    out_handle: *mut u64,
) -> i32 {
    let stream = (socket_fd >= 0).then(|| unsafe { std::net::TcpStream::from_raw_fd(socket_fd) });
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<u64> {
        let stream = stream.ok_or(Error::Invalid)?;
        if json.is_null() || length == 0 || length > 16384 || out_handle.is_null() {
            return Err(Error::Invalid);
        }
        let request: Request =
            serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, length) })
                .map_err(|_| Error::Invalid)?;
        request.validate()?;
        let mut owner = Owner {
            callback: callback.ok_or(Error::Invalid)?,
            context,
        };
        owner.admit()?;
        stream.set_nonblocking(true).map_err(|_| Error::Transport)?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|_| Error::Local)?;
        let session = runtime.block_on(async {
            let stream = tokio::net::TcpStream::from_std(stream).map_err(|_| Error::Transport)?;
            Session::open(stream, &request, &mut owner, true).await
        })?;
        let target = BoundTarget::from_request(&request);
        let id = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        let mut map = SESSIONS.lock().map_err(|_| Error::Transport)?;
        map.insert(
            id,
            Arc::new(Mutex::new(OpenSftp {
                runtime,
                session,
                target,
            })),
        );
        unsafe { *out_handle = id };
        Ok(id)
    }));
    match result {
        Ok(Ok(_)) => 0,
        Ok(Err(code)) => code as i32,
        Err(_) => Error::Transport as i32,
    }
}

/// # Safety
/// Consumes `snapshot_fd` on every return. `json` points to `length` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sftp_session_publish(
    handle: u64,
    json: *const u8,
    length: usize,
    snapshot_fd: i32,
    callback: Option<Callback>,
    context: *mut c_void,
) -> i32 {
    let file = (snapshot_fd >= 0).then(|| unsafe { File::from_raw_fd(snapshot_fd) });
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<()> {
        let mut file = file.ok_or(Error::Invalid)?;
        if handle == 0 || json.is_null() || length == 0 || length > 16384 {
            return Err(Error::Invalid);
        }
        let request: Request =
            serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, length) })
                .map_err(|_| Error::Invalid)?;
        request.validate()?;
        let mut owner = Owner {
            callback: callback.ok_or(Error::Invalid)?,
            context,
        };
        owner.admit()?;
        let entry = SESSIONS
            .lock()
            .map_err(|_| Error::Transport)?
            .get(&handle)
            .cloned()
            .ok_or(Error::Transport)?;
        let mut guard = entry.lock().map_err(|_| Error::Transport)?;
        if guard.target != BoundTarget::from_request(&request) {
            return Err(Error::Admission);
        }
        let OpenSftp {
            runtime, session, ..
        } = &mut *guard;
        runtime.block_on(crate::publication::publish(
            session, &request, &mut owner, &mut file,
        ))
    }));
    match result {
        Ok(Ok(())) => 0,
        Ok(Err(code)) => code as i32,
        Err(_) => Error::Transport as i32,
    }
}

/// # Safety
/// Closes and removes a previously opened session handle; invalid handles return an error.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sftp_session_close(handle: u64) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<()> {
        if handle == 0 {
            return Err(Error::Invalid);
        }
        let entry = SESSIONS
            .lock()
            .map_err(|_| Error::Transport)?
            .remove(&handle)
            .ok_or(Error::Invalid)?;
        let open = Arc::try_unwrap(entry)
            .map_err(|_| Error::Transport)?
            .into_inner()
            .map_err(|_| Error::Transport)?;
        open.runtime.block_on(open.session.close())
    }));
    match result {
        Ok(Ok(())) => 0,
        Ok(Err(code)) => code as i32,
        Err(_) => Error::Transport as i32,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Read, os::fd::IntoRawFd, os::unix::net::UnixStream, ptr};

    unsafe extern "C" fn allow(_: *mut c_void, _: i32, _: u64) -> i32 {
        0
    }

    #[test]
    fn invalid_handles_and_malformed_open_fail_closed_and_consume_fds() {
        assert_eq!(
            unsafe { kloda_sftp_session_close(0) },
            Error::Invalid as i32
        );
        assert_eq!(
            unsafe { kloda_sftp_session_close(999_999) },
            Error::Invalid as i32
        );
        let (ours, mut peer) = UnixStream::pair().unwrap();
        let mut out = 0u64;
        assert_eq!(
            unsafe {
                kloda_sftp_session_open(
                    b"{".as_ptr(),
                    1,
                    ours.into_raw_fd(),
                    Some(allow),
                    ptr::null_mut(),
                    &mut out,
                )
            },
            Error::Invalid as i32
        );
        assert_eq!(out, 0);
        assert_eq!(peer.read(&mut [0u8; 1]).unwrap(), 0);
    }
}
