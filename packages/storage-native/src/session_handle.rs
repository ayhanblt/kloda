//! Reusable SMB3 session handle for multi-file runs; caller owns route/source/profile authority.
use crate::{
    NegotiatedSmb,
    bridge::{Receipt, ReceiptCallback, Request, result_code},
    publication::{self, NativeReceipt, Publication, PublishError},
};
use smb2::client::{Connection, Tree};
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
    time::Duration,
};

#[derive(PartialEq, Eq)]
struct BoundTarget {
    address: IpAddr,
    port: u16,
    share: String,
    username: String,
    domain: String,
}

impl BoundTarget {
    fn from_request(req: &Request) -> Self {
        Self {
            address: req.address,
            port: req.port,
            share: req.share.clone(),
            username: req.username.clone(),
            domain: req.domain.clone(),
        }
    }
}

struct OpenSmb {
    runtime: tokio::runtime::Runtime,
    conn: Connection,
    tree: Arc<Tree>,
    target: BoundTarget,
}

static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
static SESSIONS: LazyLock<Mutex<HashMap<u64, Arc<Mutex<OpenSmb>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// # Safety
/// Consumes `socket_fd` on every return. `json` points to `length` readable bytes.
/// `out_handle` must be writable and non-null. Callbacks remain valid synchronously.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_smb_session_open(
    json: *const u8,
    length: usize,
    socket_fd: i32,
    callback: Option<ReceiptCallback>,
    context: *mut c_void,
    out_handle: *mut u64,
) -> i32 {
    let socket = (socket_fd >= 0).then(|| unsafe { std::net::TcpStream::from_raw_fd(socket_fd) });
    result_code(catch_unwind(AssertUnwindSafe(
        || -> Result<(), PublishError> {
            let socket = socket.ok_or(PublishError::InvalidInput)?;
            if json.is_null() || length == 0 || length > 16384 || out_handle.is_null() {
                return Err(PublishError::InvalidInput);
            }
            let request: Request =
                serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, length) })
                    .map_err(|_| PublishError::InvalidInput)?;
            request.size()?;
            let mut receipt = Receipt {
                callback: callback.ok_or(PublishError::InvalidInput)?,
                context,
            };
            receipt.admit()?;
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?;
            let (conn, tree) = runtime.block_on(async {
                socket.set_nonblocking(true)?;
                let stream = tokio::net::TcpStream::from_std(socket)?;
                let address = (request.address, request.port).into();
                let remaining = Duration::from_millis(request.response_timeout_ms.into());
                let pending = NegotiatedSmb::from_stream(stream, address, remaining).await?;
                receipt.admit()?;
                let mut conn = pending
                    .authenticate(&request.username, &request.password, &request.domain)
                    .await?;
                receipt.admit()?;
                let tree = Arc::new(Tree::connect(&mut conn, &request.share).await?);
                Ok::<_, PublishError>((conn, tree))
            })?;
            let target = BoundTarget::from_request(&request);
            let id = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
            let mut map = SESSIONS
                .lock()
                .map_err(|_| PublishError::Wire(smb2::Error::invalid_data("lock_poisoned")))?;
            map.insert(
                id,
                Arc::new(Mutex::new(OpenSmb {
                    runtime,
                    conn,
                    tree,
                    target,
                })),
            );
            unsafe { *out_handle = id };
            Ok(())
        },
    )))
}

/// # Safety
/// Consumes `snapshot_fd` on every return. `json` points to `length` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_smb_session_publish(
    handle: u64,
    json: *const u8,
    length: usize,
    snapshot_fd: i32,
    callback: Option<ReceiptCallback>,
    context: *mut c_void,
) -> i32 {
    let snapshot = (snapshot_fd >= 0).then(|| unsafe { File::from_raw_fd(snapshot_fd) });
    result_code(catch_unwind(AssertUnwindSafe(
        || -> Result<(), PublishError> {
            let mut snapshot = snapshot.ok_or(PublishError::InvalidInput)?;
            if handle == 0 || json.is_null() || length == 0 || length > 16384 {
                return Err(PublishError::InvalidInput);
            }
            let request: Request =
                serde_json::from_slice(unsafe { std::slice::from_raw_parts(json, length) })
                    .map_err(|_| PublishError::InvalidInput)?;
            let size = request.size()?;
            let job = Publication {
                operation_id: &request.operation_id,
                final_path: &request.final_path,
                size,
                sha256: request.sha256,
            };
            job.staged_path()?;
            let mut receipt = Receipt {
                callback: callback.ok_or(PublishError::InvalidInput)?,
                context,
            };
            receipt.admit()?;
            let entry = SESSIONS
                .lock()
                .map_err(|_| PublishError::Wire(smb2::Error::invalid_data("lock_poisoned")))?
                .get(&handle)
                .cloned()
                .ok_or_else(|| PublishError::Wire(smb2::Error::invalid_data("session_closed")))?;
            let mut guard = entry
                .lock()
                .map_err(|_| PublishError::Wire(smb2::Error::invalid_data("lock_poisoned")))?;
            if guard.target != BoundTarget::from_request(&request) {
                return Err(PublishError::Admission);
            }
            let OpenSmb {
                runtime,
                conn,
                tree,
                ..
            } = &mut *guard;
            let tree = tree.clone();
            runtime.block_on(publication::publish(
                conn,
                tree,
                &mut snapshot,
                &job,
                &mut receipt,
            ))
        },
    )))
}

/// # Safety
/// Closes and removes a previously opened session handle; invalid handles return an error.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_smb_session_close(handle: u64) -> i32 {
    result_code(catch_unwind(AssertUnwindSafe(
        || -> Result<(), PublishError> {
            if handle == 0 {
                return Err(PublishError::InvalidInput);
            }
            let entry = SESSIONS
                .lock()
                .map_err(|_| PublishError::Wire(smb2::Error::invalid_data("lock_poisoned")))?
                .remove(&handle)
                .ok_or(PublishError::InvalidInput)?;
            drop(entry);
            Ok(())
        },
    )))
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
        assert_eq!(unsafe { kloda_smb_session_close(0) }, 1);
        assert_eq!(unsafe { kloda_smb_session_close(999_999) }, 1);
        let (ours, mut peer) = UnixStream::pair().unwrap();
        let mut out = 0u64;
        assert_eq!(
            unsafe {
                kloda_smb_session_open(
                    b"{".as_ptr(),
                    1,
                    ours.into_raw_fd(),
                    Some(allow),
                    ptr::null_mut(),
                    &mut out,
                )
            },
            1
        );
        assert_eq!(out, 0);
        assert_eq!(peer.read(&mut [0u8; 1]).unwrap(), 0);
    }
}
