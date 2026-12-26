//! Reuse the existing iOS OS-route owner for synchronous and multi-file LAN workers.
use crate::{qr::LanHint, route};
use std::{
    collections::HashMap,
    ffi::c_void,
    net::IpAddr,
    os::fd::{AsRawFd, IntoRawFd},
    panic::AssertUnwindSafe,
    sync::{
        atomic::{AtomicU64, Ordering},
        LazyLock, Mutex,
    },
    time::Duration,
};

struct Lease {
    route: route::Route,
    peer: IpAddr,
}

static NEXT_LEASE: AtomicU64 = AtomicU64::new(1);
static LEASES: LazyLock<Mutex<HashMap<u64, Lease>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

type Worker = unsafe extern "C" fn(*mut c_void, i32, *const c_void) -> i32;

/// The worker borrows both FD and lease until it returns, and must not unwind.
/// A consumed FD must be a dup; the original is retained and closed here.
#[no_mangle]
pub unsafe extern "C" fn kloda_ios_lan_with_socket(
    address: *const u8,
    length: usize,
    port: u16,
    worker: Option<Worker>,
    context: *mut c_void,
) -> i32 {
    std::panic::catch_unwind(AssertUnwindSafe(|| {
        if address.is_null() || length == 0 || length > 39 || port == 0 {
            return 1;
        }
        let Some(worker) = worker else { return 1 };
        let bytes = unsafe { std::slice::from_raw_parts(address, length) };
        let Ok(text) = std::str::from_utf8(bytes) else {
            return 1;
        };
        let Ok(peer) = text.parse::<IpAddr>() else {
            return 1;
        };
        let hint = LanHint { ip: peer, port };
        let Ok(route) = route::for_peer(&hint) else {
            return 1;
        };
        let Ok(socket) = route.connect(&hint, Duration::from_secs(5)) else {
            return 1;
        };
        let lease = Lease { route, peer };
        if lease.route.check(peer).is_err() {
            return 1;
        }
        unsafe { worker(context, socket.as_raw_fd(), (&lease as *const Lease).cast()) }
    }))
    .unwrap_or(1)
}

/// Only the exact lease supplied to the current synchronous worker is valid.
#[no_mangle]
pub unsafe extern "C" fn kloda_ios_lan_current(raw: *const c_void) -> i32 {
    if raw.is_null() {
        return 1;
    }
    std::panic::catch_unwind(AssertUnwindSafe(|| {
        let lease = unsafe { &*raw.cast::<Lease>() };
        if lease.route.check(lease.peer).is_ok() {
            0
        } else {
            1
        }
    }))
    .unwrap_or(1)
}

/// Connect another port to the exact peer using the current borrowed route lease.
/// # Safety
/// raw must be the live lease supplied synchronously by kloda_ios_lan_with_socket.
/// Returned FD transfers ownership; negative means no FD. The lease must never escape its worker.
#[no_mangle]
pub unsafe extern "C" fn kloda_ios_lan_connect(raw: *const c_void, port: u16) -> i32 {
    if raw.is_null() || port == 0 {
        return -1;
    }
    std::panic::catch_unwind(AssertUnwindSafe(|| {
        let lease = unsafe { &*raw.cast::<Lease>() };
        if lease.route.check(lease.peer).is_err() {
            return -1;
        }
        let hint = LanHint {
            ip: lease.peer,
            port,
        };
        let Ok(socket) = lease.route.connect(&hint, Duration::from_secs(5)) else {
            return -1;
        };
        if lease.route.check(lease.peer).is_err() {
            return -1;
        }
        socket.into_raw_fd()
    }))
    .unwrap_or(-1)
}

/// Open a reusable LAN route lease and initial connected socket FD (ownership transferred).
/// Returns > 0 lease id on success, or 0 on failure.
/// # Safety
/// `address` points to `length` UTF-8 bytes; `out_socket` must be writable and non-null.
#[no_mangle]
pub unsafe extern "C" fn kloda_ios_lan_lease_open(
    address: *const u8,
    length: usize,
    port: u16,
    out_socket: *mut i32,
) -> u64 {
    std::panic::catch_unwind(AssertUnwindSafe(|| {
        if address.is_null() || length == 0 || length > 39 || port == 0 || out_socket.is_null() {
            return 0;
        }
        let bytes = unsafe { std::slice::from_raw_parts(address, length) };
        let Ok(text) = std::str::from_utf8(bytes) else {
            return 0;
        };
        let Ok(peer) = text.parse::<IpAddr>() else {
            return 0;
        };
        let hint = LanHint { ip: peer, port };
        let Ok(route) = route::for_peer(&hint) else {
            return 0;
        };
        let Ok(socket) = route.connect(&hint, Duration::from_secs(5)) else {
            return 0;
        };
        let lease = Lease { route, peer };
        if lease.route.check(peer).is_err() {
            return 0;
        }
        let id = NEXT_LEASE.fetch_add(1, Ordering::Relaxed);
        let Ok(mut map) = LEASES.lock() else {
            return 0;
        };
        map.insert(id, lease);
        unsafe { *out_socket = socket.into_raw_fd() };
        id
    }))
    .unwrap_or(0)
}

/// Check whether an open route lease is still valid (0 = valid, 1 = invalid).
#[no_mangle]
pub extern "C" fn kloda_ios_lan_lease_check(lease_id: u64) -> i32 {
    if lease_id == 0 {
        return 1;
    }
    std::panic::catch_unwind(AssertUnwindSafe(|| {
        let Ok(map) = LEASES.lock() else { return 1 };
        match map.get(&lease_id) {
            Some(lease) if lease.route.check(lease.peer).is_ok() => 0,
            _ => 1,
        }
    }))
    .unwrap_or(1)
}

/// Connect an additional port (e.g. FTPS passive data) on an open route lease.
#[no_mangle]
pub extern "C" fn kloda_ios_lan_lease_connect(lease_id: u64, port: u16) -> i32 {
    if lease_id == 0 || port == 0 {
        return -1;
    }
    std::panic::catch_unwind(AssertUnwindSafe(|| {
        let Ok(map) = LEASES.lock() else { return -1 };
        let Some(lease) = map.get(&lease_id) else {
            return -1;
        };
        if lease.route.check(lease.peer).is_err() {
            return -1;
        }
        let hint = LanHint {
            ip: lease.peer,
            port,
        };
        let Ok(socket) = lease.route.connect(&hint, Duration::from_secs(5)) else {
            return -1;
        };
        if lease.route.check(lease.peer).is_err() {
            return -1;
        }
        socket.into_raw_fd()
    }))
    .unwrap_or(-1)
}

/// Close and release a previously opened route lease.
#[no_mangle]
pub extern "C" fn kloda_ios_lan_lease_close(lease_id: u64) {
    if lease_id == 0 {
        return;
    }
    let _ = std::panic::catch_unwind(AssertUnwindSafe(|| {
        if let Ok(mut map) = LEASES.lock() {
            map.remove(&lease_id);
        }
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    unsafe extern "C" fn unreachable_worker(_: *mut c_void, _: i32, _: *const c_void) -> i32 {
        std::process::abort();
    }
    #[test]
    fn invalid_inputs_never_reach_the_worker() {
        unsafe {
            assert_eq!(kloda_ios_lan_current(std::ptr::null()), 1);
            assert_eq!(kloda_ios_lan_lease_check(0), 1);
            assert_eq!(kloda_ios_lan_lease_connect(0, 21), -1);
            kloda_ios_lan_lease_close(0);
            for address in ["", "not-an-ip", "192.168.1.10:445", "192.168.1.10\0"] {
                assert_eq!(
                    kloda_ios_lan_with_socket(
                        address.as_ptr(),
                        address.len(),
                        445,
                        Some(unreachable_worker),
                        std::ptr::null_mut()
                    ),
                    1
                );
            }
        }
    }
}
