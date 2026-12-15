use super::interfaces::Interface;
use super::query;
use crate::error::{PairingError, Result};
use std::{
    ffi::c_void,
    net::IpAddr,
    ptr,
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        LazyLock, Mutex,
    },
};
use windows_sys::Win32::{
    Foundation::HANDLE,
    NetworkManagement::IpHelper::*,
    Networking::WinSock::{IpDadStatePreferred, AF_INET, AF_INET6, AF_UNSPEC},
};

const RING_CAPACITY: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum WatchEvent {
    InvalidateAll,
    InterfaceDown {
        luid: u64,
        family: u16,
    },
    StrongHostBroken {
        family: u16,
    },
    AddressLost {
        luid: u64,
        ip: Option<IpAddr>,
    },
    DirectRouteDeleted {
        luid: u64,
        family: u16,
        dst: Option<IpAddr>,
        prefix_len: u8,
    },
}

struct WatchLog {
    seq: u64,
    ring: [WatchEvent; RING_CAPACITY],
}

impl WatchLog {
    const fn new() -> Self {
        Self {
            seq: 0,
            ring: [WatchEvent::InvalidateAll; RING_CAPACITY],
        }
    }

    fn push(&mut self, event: WatchEvent) {
        let slot = (self.seq as usize) % RING_CAPACITY;
        self.ring[slot] = event;
        self.seq = self.seq.saturating_add(1);
    }

    fn check_since(&self, since: u64, interface: Interface) -> (u64, bool) {
        if self.seq == u64::MAX || self.seq.saturating_sub(since) > RING_CAPACITY as u64 {
            return (self.seq, true);
        }
        for cursor in since..self.seq {
            let event = self.ring[(cursor as usize) % RING_CAPACITY];
            if event_invalidates(event, interface) {
                return (self.seq, true);
            }
        }
        (self.seq, false)
    }
}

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

fn event_invalidates(event: WatchEvent, interface: Interface) -> bool {
    let expected_family = if interface.prefix.local.is_ipv4() {
        AF_INET
    } else {
        AF_INET6
    };
    match event {
        WatchEvent::InvalidateAll => true,
        WatchEvent::InterfaceDown { luid, family } => {
            luid == interface.luid && family == expected_family
        }
        WatchEvent::StrongHostBroken { family } => family == expected_family,
        WatchEvent::AddressLost { luid, ip } => {
            luid == interface.luid && ip.is_none_or(|addr| addr == interface.prefix.local)
        }
        WatchEvent::DirectRouteDeleted {
            luid,
            family,
            dst,
            prefix_len,
        } => {
            luid == interface.luid
                && family == expected_family
                && dst.is_none_or(|addr| prefixes_overlap(interface.prefix, addr, prefix_len))
        }
    }
}

fn prefixes_overlap(bound: super::super::address::Prefix, dst: IpAddr, dst_bits: u8) -> bool {
    match (bound.local, dst) {
        (IpAddr::V4(local), IpAddr::V4(dst)) => {
            let common = bound.bits.min(dst_bits).min(32);
            if common == 0 {
                return true;
            }
            (u32::from(local) ^ u32::from(dst)) >> (32 - common) == 0
        }
        (IpAddr::V6(local), IpAddr::V6(dst)) => {
            let common = bound.bits.min(dst_bits).min(128);
            if common == 0 {
                return true;
            }
            (u128::from(local) ^ u128::from(dst)) >> (128 - common) == 0
        }
        _ => false,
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

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::super::address::Prefix;
    use std::net::Ipv4Addr;

    fn sample_interface() -> Interface {
        Interface::test_sample(
            7,
            42,
            Prefix {
                local: IpAddr::V4(Ipv4Addr::new(192, 168, 1, 10)),
                bits: 24,
            },
        )
    }

    #[test]
    fn unrelated_windows_events_do_not_invalidate_bound_interface() {
        let iface = sample_interface();
        let mut log = WatchLog::new();
        log.push(WatchEvent::InterfaceDown {
            luid: 99,
            family: AF_INET,
        });
        log.push(WatchEvent::InterfaceDown {
            luid: 42,
            family: AF_INET6,
        });
        log.push(WatchEvent::StrongHostBroken { family: AF_INET6 });
        log.push(WatchEvent::AddressLost {
            luid: 42,
            ip: Some(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 99))),
        });
        log.push(WatchEvent::DirectRouteDeleted {
            luid: 42,
            family: AF_INET,
            dst: Some(IpAddr::V4(Ipv4Addr::new(10, 0, 0, 0))),
            prefix_len: 8,
        });
        let (next, invalidated) = log.check_since(0, iface);
        assert_eq!(next, 5);
        assert!(!invalidated);
    }

    #[test]
    fn bound_windows_events_invalidate_immediately() {
        let iface = sample_interface();
        for event in [
            WatchEvent::InvalidateAll,
            WatchEvent::InterfaceDown {
                luid: 42,
                family: AF_INET,
            },
            WatchEvent::StrongHostBroken { family: AF_INET },
            WatchEvent::AddressLost {
                luid: 42,
                ip: Some(iface.prefix.local),
            },
            WatchEvent::DirectRouteDeleted {
                luid: 42,
                family: AF_INET,
                dst: Some(IpAddr::V4(Ipv4Addr::new(192, 168, 1, 0))),
                prefix_len: 24,
            },
        ] {
            let mut log = WatchLog::new();
            log.push(event);
            assert!(log.check_since(0, iface).1, "expected invalidation for {event:?}");
        }
    }
}
