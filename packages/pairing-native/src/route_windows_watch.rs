use super::interfaces::Interface;
use super::query;
use crate::error::{PairingError, Result};
use std::{
    ffi::c_void,
    ptr,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        LazyLock, Mutex,
    },
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    NetworkManagement::IpHelper::*,
    Networking::WinSock::{IpDadStatePreferred, AF_INET6, AF_UNSPEC},
};

#[path = "route_windows_watch_log.rs"]
mod log;

use log::{WatchEvent, WatchLog};

// Callbacks touch only process-static state; every Route owns and drains its own
// registrations. Even failed cancellation cannot leave dangling owner references.
static WATCH_LOG: LazyLock<Mutex<WatchLog>> = LazyLock::new(|| Mutex::new(WatchLog::new()));
static CLEANUP_FAILED: LazyLock<AtomicBool> = LazyLock::new(|| AtomicBool::new(false));

struct Monitor {
    handles: [usize; 3],
}

impl Monitor {
    fn open() -> Result<Self> {
        cleanup_check()?;
        let mut monitor = Self { handles: [0; 3] };
        let mut handle: HANDLE = ptr::null_mut();
        // No initial callbacks. Observe all interfaces: a winning VPN or weak-host change matters.
        if unsafe {
            NotifyIpInterfaceChange(
                AF_UNSPEC,
                Some(interface_changed),
                ptr::null(),
                false,
                &mut handle,
            )
        } != 0
        {
            return Err(PairingError::LanUnavailable);
        }
        monitor.handles[0] = handle as usize;
        handle = ptr::null_mut();
        if unsafe {
            NotifyUnicastIpAddressChange(
                AF_UNSPEC,
                Some(address_changed),
                ptr::null(),
                false,
                &mut handle,
            )
        } != 0
        {
            return Err(PairingError::LanUnavailable);
        }
        monitor.handles[1] = handle as usize;
        handle = ptr::null_mut();
        if unsafe {
            NotifyRouteChange2(
                AF_UNSPEC,
                Some(route_changed),
                ptr::null(),
                false,
                &mut handle,
            )
        } != 0
        {
            return Err(PairingError::LanUnavailable);
        }
        monitor.handles[2] = handle as usize;
        Ok(monitor)
    }
}

impl Drop for Monitor {
    fn drop(&mut self) {
        for handle in self.handles {
            if handle != 0 {
                // The owner, never a callback, cancels and drains in-flight calls.
                // Static callback state remains valid even if the OS cannot cancel.
                if unsafe { CancelMibChangeNotify2(handle as HANDLE) } != 0 {
                    CLEANUP_FAILED.store(true, Ordering::Release);
                }
            }
        }
    }
}

pub(super) struct Watch {
    cursor: AtomicU64,
    invalid: AtomicBool,
    _monitor: Monitor,
}

impl Watch {
    pub(super) fn open() -> Result<Self> {
        let monitor = Monitor::open()?;
        let seq = WATCH_LOG
            .lock()
            .map_err(|_| PairingError::LanUnavailable)?
            .seq;
        if seq == u64::MAX {
            return Err(PairingError::LanUnavailable);
        }
        Ok(Self {
            cursor: AtomicU64::new(seq),
            invalid: AtomicBool::new(false),
            _monitor: monitor,
        })
    }

    pub(super) fn check(&self, interface: Interface) -> Result<()> {
        cleanup_check()?;
        if self.invalid.load(Ordering::Acquire) {
            return Err(PairingError::LanUnavailable);
        }
        let log = match WATCH_LOG.lock() {
            Ok(guard) => guard,
            Err(_) => {
                self.invalidate();
                return Err(PairingError::LanUnavailable);
            }
        };
        let since = self.cursor.load(Ordering::Acquire);
        let (next, invalidated) = log.check_since(since, interface);
        self.cursor.store(next, Ordering::Release);
        if invalidated {
            self.invalidate();
            return Err(PairingError::LanUnavailable);
        }
        Ok(())
    }

    pub(super) fn invalidate(&self) {
        self.invalid.store(true, Ordering::Release);
    }
}

pub(super) fn cleanup_check() -> Result<()> {
    if CLEANUP_FAILED.load(Ordering::Acquire) {
        return Err(PairingError::OutcomeUnknown);
    }
    Ok(())
}

fn push_event(event: WatchEvent) {
    if let Ok(mut log) = WATCH_LOG.lock() {
        log.push(event);
    }
}

unsafe extern "system" fn interface_changed(
    _: *const c_void,
    row: *const MIB_IPINTERFACE_ROW,
    kind: MIB_NOTIFICATION_TYPE,
) {
    if row.is_null() {
        push_event(WatchEvent::InvalidateAll);
        return;
    }
    let row = unsafe { &*row };
    if row.WeakHostReceive || row.WeakHostSend || row.ForwardingEnabled {
        push_event(WatchEvent::StrongHostBroken { family: row.Family });
    }
    if kind == MibDeleteInstance || !row.Connected || row.AdvertisingEnabled {
        push_event(WatchEvent::InterfaceDown {
            luid: unsafe { row.InterfaceLuid.Value },
            family: row.Family,
        });
    }
}

unsafe extern "system" fn address_changed(
    _: *const c_void,
    row: *const MIB_UNICASTIPADDRESS_ROW,
    kind: MIB_NOTIFICATION_TYPE,
) {
    if row.is_null() {
        push_event(WatchEvent::InvalidateAll);
        return;
    }
    let row = unsafe { &*row };
    let unhealthy = kind == MibDeleteInstance
        || row.SkipAsSource
        || row.DadState != IpDadStatePreferred
        || row.ValidLifetime == 0
        || row.PreferredLifetime == 0;
    if !unhealthy {
        return;
    }
    let family = unsafe { row.Address.si_family };
    if family == AF_INET6 && unsafe { row.Address.Ipv6.Anonymous.sin6_scope_id } != 0 {
        return;
    }
    push_event(WatchEvent::AddressLost {
        luid: unsafe { row.InterfaceLuid.Value },
        ip: query::ip(&row.Address).ok(),
    });
}

unsafe extern "system" fn route_changed(
    _: *const c_void,
    row: *const MIB_IPFORWARD_ROW2,
    kind: MIB_NOTIFICATION_TYPE,
) {
    if row.is_null() {
        push_event(WatchEvent::InvalidateAll);
        return;
    }
    if kind != MibDeleteInstance {
        return;
    }
    let row = unsafe { &*row };
    if query::ip(&row.NextHop).is_ok_and(|hop| !hop.is_unspecified()) {
        return;
    }
    let family = unsafe { row.DestinationPrefix.Prefix.si_family };
    push_event(WatchEvent::DirectRouteDeleted {
        luid: unsafe { row.InterfaceLuid.Value },
        family,
        dst: query::ip(&row.DestinationPrefix.Prefix).ok(),
        prefix_len: row.DestinationPrefix.PrefixLength,
    });
}
