use super::super::interfaces::Interface;
use std::net::IpAddr;
use windows_sys::Win32::Networking::WinSock::{AF_INET, AF_INET6};

pub(super) const RING_CAPACITY: usize = 256;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum WatchEvent {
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

pub(super) struct WatchLog {
    pub(super) seq: u64,
    ring: [WatchEvent; RING_CAPACITY],
}

impl WatchLog {
    pub(super) const fn new() -> Self {
        Self {
            seq: 0,
            ring: [WatchEvent::InvalidateAll; RING_CAPACITY],
        }
    }

    pub(super) fn push(&mut self, event: WatchEvent) {
        let slot = (self.seq as usize) % RING_CAPACITY;
        self.ring[slot] = event;
        self.seq = self.seq.saturating_add(1);
    }

    pub(super) fn check_since(&self, since: u64, interface: Interface) -> (u64, bool) {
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

fn prefixes_overlap(
    bound: super::super::super::address::Prefix,
    dst: IpAddr,
    dst_bits: u8,
) -> bool {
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

#[cfg(test)]
mod tests {
    use super::super::super::super::address::Prefix;
    use super::*;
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
            assert!(
                log.check_since(0, iface).1,
                "expected invalidation for {event:?}"
            );
        }
    }
}
