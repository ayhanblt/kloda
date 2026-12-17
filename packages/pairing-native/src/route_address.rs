use crate::error::{PairingError, Result};
use std::net::IpAddr;

pub(super) fn is_private_lan(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, _, _] = ip.octets();
            a == 10 || a == 172 && (16..=31).contains(&b) || a == 192 && b == 168
        }
        IpAddr::V6(ip) => ip.segments()[0] & 0xfe00 == 0xfc00,
    }
}

pub(super) fn supported(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => {
            let [a, b, _, _] = ip.octets();
            a == 10
                || a == 172 && (16..=31).contains(&b)
                || a == 192 && b == 168
                || a == 169 && b == 254
        }
        IpAddr::V6(ip) => {
            let first = ip.segments()[0];
            first & 0xfe00 == 0xfc00 || first & 0xe000 == 0x2000
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Prefix {
    pub(super) local: IpAddr,
    pub(super) bits: u8,
}

impl Prefix {
    pub(super) fn validate(self) -> Result<()> {
        if !supported(self.local) || !self.contains_host(self.local) {
            return Err(PairingError::LanUnavailable);
        }
        self.witness().map(|_| ())
    }

    pub(super) fn contains_host(self, ip: IpAddr) -> bool {
        match (self.local, ip) {
            (IpAddr::V4(local), IpAddr::V4(ip)) if self.bits > 0 && self.bits < 31 => {
                let mask = u32::MAX << (32 - self.bits);
                let local = u32::from(local);
                let ip = u32::from(ip);
                ip & mask == local & mask && ip & !mask != 0 && ip & !mask != !mask
            }
            (IpAddr::V6(local), IpAddr::V6(ip)) if self.bits > 0 && self.bits < 127 => {
                let mask = u128::MAX << (128 - self.bits);
                let local = u128::from(local);
                let ip = u128::from(ip);
                // IPv6 has no broadcast; the subnet-router anycast/network endpoint is excluded.
                ip & mask == local & mask && ip & !mask != 0
            }
            _ => false,
        }
    }

    pub(super) fn accepts(self, ip: IpAddr) -> bool {
        supported(ip) && ip != self.local && self.contains_host(ip)
    }

    pub(super) fn accepts_peer(self, ip: IpAddr) -> bool {
        if !supported(ip) || ip == self.local || self.local.is_ipv4() != ip.is_ipv4() {
            return false;
        }
        self.contains_host(ip) || (is_private_lan(self.local) && is_private_lan(ip))
    }

    /// Only a routing-table lookup target: never opens a connection or probes a peer.
    pub(super) fn witness(self) -> Result<IpAddr> {
        let candidate = match self.local {
            IpAddr::V4(local) if self.bits > 0 && self.bits < 31 => {
                let mask = u32::MAX << (32 - self.bits);
                let network = u32::from(local) & mask;
                IpAddr::V4((network | if u32::from(local) & !mask == 1 { 2 } else { 1 }).into())
            }
            IpAddr::V6(local) if self.bits > 0 && self.bits < 127 => {
                let mask = u128::MAX << (128 - self.bits);
                let network = u128::from(local) & mask;
                IpAddr::V6((network | if u128::from(local) & !mask == 1 { 2 } else { 1 }).into())
            }
            _ => return Err(PairingError::LanUnavailable),
        };
        if self.accepts(candidate) {
            Ok(candidate)
        } else {
            Err(PairingError::LanUnavailable)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_peer_allows_cross_subnet_private_lan_and_rejects_public_or_apipa_cross() {
        let lan = Prefix {
            local: "192.168.1.149".parse().unwrap(),
            bits: 24,
        };
        assert!(lan.accepts_peer("192.168.68.103".parse().unwrap()));
        assert!(lan.accepts_peer("10.0.0.5".parse().unwrap()));
        assert!(lan.accepts_peer("172.16.4.2".parse().unwrap()));
        assert!(!lan.accepts_peer("8.8.8.8".parse().unwrap()));
        assert!(!lan.accepts_peer("127.0.0.1".parse().unwrap()));
        assert!(!lan.accepts_peer("169.254.1.2".parse().unwrap()));
        assert!(!lan.accepts_peer("fd12::2".parse().unwrap()));

        let ula = Prefix {
            local: "fd70::1".parse().unwrap(),
            bits: 64,
        };
        assert!(ula.accepts_peer("fd12::2".parse().unwrap()));
        assert!(!ula.accepts_peer("fe80::1".parse().unwrap()));
        assert!(!ula.accepts_peer("192.168.1.1".parse().unwrap()));
    }
}
