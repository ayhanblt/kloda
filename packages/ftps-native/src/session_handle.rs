//! Reusable FTPS session handle with scoped per-call callback binding.
use crate::{
    Authority, Error, Event, Owner, Request, Result, Session,
    bridge::{Connect, Receipt},
};
use std::{
    collections::HashMap,
    ffi::c_void,
    fs::File,
    net::{IpAddr, SocketAddr, TcpStream},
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
    hostname: String,
    username: String,
    root: String,
}

impl BoundTarget {
    fn from_request(req: &Request) -> Self {
        Self {
            address: req.address,
            port: req.port,
            hostname: req.hostname.clone(),
            username: req.username.clone(),
            root: req.root.clone(),
        }
    }
}

#[derive(Clone, Copy)]
struct ActiveCall {
    receipt: Receipt,
    connect: Connect,
    context: usize,
}

struct SharedOwner {
    active: Mutex<Option<ActiveCall>>,
}

struct CallGuard {
    owner: Arc<SharedOwner>,
}

impl CallGuard {
    fn bind(owner: Arc<SharedOwner>, call: ActiveCall) -> Result<Self> {
        let mut slot = owner.active.lock().map_err(|_| Error::Admission)?;
        if slot.is_some() {
            return Err(Error::Admission);
        }
        *slot = Some(call);
        drop(slot);
        Ok(Self { owner })
    }
}

impl Drop for CallGuard {
    fn drop(&mut self) {
        if let Ok(mut slot) = self.owner.active.lock() {
            *slot = None;
        }
    }
}

impl Owner for SharedOwner {
    fn current(&self) -> Result<()> {
        let call = *self
            .active
            .lock()
            .map_err(|_| Error::Admission)?
            .as_ref()
            .ok_or(Error::Admission)?;
        if unsafe { (call.receipt)(call.context as *mut c_void, 0, 0) } == 0 {
            Ok(())
        } else {
            Err(Error::Admission)
        }
    }
    fn record(&self, event: Event, bytes: u64) -> Result<()> {
        let call = *self
            .active
            .lock()
            .map_err(|_| Error::Journal)?
            .as_ref()
            .ok_or(Error::Journal)?;
        if unsafe { (call.receipt)(call.context as *mut c_void, event as i32, bytes) } == 0 {
            Ok(())
        } else {
            Err(Error::Journal)
        }
    }
    fn connect(&self, address: SocketAddr) -> Result<TcpStream> {
        self.current()?;
        let call = *self
            .active
            .lock()
            .map_err(|_| Error::Admission)?
            .as_ref()
            .ok_or(Error::Admission)?;
        let ip = address.ip().to_string();
        let fd = unsafe {
            (call.connect)(
                call.context as *mut c_void,
                ip.as_ptr(),
                ip.len(),
                address.port(),
            )
        };
        if fd < 0 {
            return Err(Error::Admission);
        }
        let stream = unsafe { TcpStream::from_raw_fd(fd) };
        self.current()?;
        Ok(stream)
    }
}

struct OpenFtps {
    session: Session,
    owner: Arc<SharedOwner>,
    target: BoundTarget,
}

static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
static SESSIONS: LazyLock<Mutex<HashMap<u64, Arc<Mutex<OpenFtps>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// # Safety
/// Consumes `socket_fd` on every return. `json` points to `length` readable bytes.
/// `out_handle` must be writable and non-null. Callbacks remain valid synchronously.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_ftps_session_open(
    json: *const u8,
    length: usize,
    socket_fd: i32,
    receipt: Option<Receipt>,
    connect: Option<Connect>,
    context: *mut c_void,
    out_handle: *mut u64,
) -> i32 {
    let socket = (socket_fd >= 0).then(|| unsafe { TcpStream::from_raw_fd(socket_fd) });
    let result = catch_unwind(AssertUnwindSafe(|| -> Result<()> {
        let socket = socket.ok_or(Error::Invalid)?;
        if json.is_null() || length == 0 || length > 16384 || out_handle.is_null() {
            return Err(Error::Invalid);
        }
        let request: Request =
            serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, length) })
                .map_err(|_| Error::Invalid)?;
        request.validate()?;
        let call = ActiveCall {
            receipt: receipt.ok_or(Error::Invalid)?,
            connect: connect.ok_or(Error::Invalid)?,
            context: context as usize,
        };
        let shared = Arc::new(SharedOwner {
            active: Mutex::new(None),
        });
        let _guard = CallGuard::bind(shared.clone(), call)?;
        let owner: Authority = shared.clone();
        let session = Session::open(socket, &request, owner)?;
        let target = BoundTarget::from_request(&request);
        let id = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
        SESSIONS.lock().map_err(|_| Error::Transport)?.insert(
            id,
            Arc::new(Mutex::new(OpenFtps {
                session,
                owner: shared,
                target,
            })),
        );
        unsafe { *out_handle = id };
        Ok(())
    }));
    match result {
        Ok(Ok(())) => 0,
        Ok(Err(e)) => e as i32,
        Err(_) => Error::Transport as i32,
    }
}

/// # Safety
/// Consumes `snapshot_fd` on every return. `json` points to `length` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_ftps_session_publish(
    handle: u64,
    json: *const u8,
    length: usize,
    snapshot_fd: i32,
    receipt: Option<Receipt>,
    connect: Option<Connect>,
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
        let call = ActiveCall {
            receipt: receipt.ok_or(Error::Invalid)?,
            connect: connect.ok_or(Error::Invalid)?,
            context: context as usize,
        };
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
        let _call_guard = CallGuard::bind(guard.owner.clone(), call)?;
        guard.session.publish(&request, &mut file)
    }));
    match result {
        Ok(Ok(())) => 0,
        Ok(Err(e)) => e as i32,
        Err(_) => Error::Transport as i32,
    }
}

/// # Safety
/// Closes and removes a previously opened session handle. Optional callbacks allow QUIT.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_ftps_session_close(
    handle: u64,
    receipt: Option<Receipt>,
    connect: Option<Connect>,
    context: *mut c_void,
) -> i32 {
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
        if let (Some(receipt), Some(connect)) = (receipt, connect) {
            let _call_guard = CallGuard::bind(
                open.owner,
                ActiveCall {
                    receipt,
                    connect,
                    context: context as usize,
                },
            )?;
            let _ = open.session.close();
        }
        Ok(())
    }));
    match result {
        Ok(Ok(())) => 0,
        Ok(Err(e)) => e as i32,
        Err(_) => Error::Transport as i32,
    }
}

#[cfg(test)]
#[path = "session_handle_tests.rs"]
mod tests;
