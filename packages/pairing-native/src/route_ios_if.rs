use super::{super::address::Prefix, query::Witness};
use crate::error::{PairingError, Result};
use std::{ffi::CStr, net::IpAddr, ptr};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Interface {
    pub(super) index: u32,
    pub(super) name: [u8; 16],
    pub(super) prefix: Prefix,
    class: u8,
}

struct Addresses(*mut libc::ifaddrs);
impl Addresses {
    fn open() -> Result<Self> {
        let mut addresses = ptr::null_mut();
        if unsafe { libc::getifaddrs(&mut addresses) } != 0 {
            return Err(PairingError::LanUnavailable);
        }
        Ok(Self(addresses))
    }
}
impl Drop for Addresses {
    fn drop(&mut self) {
        unsafe { libc::freeifaddrs(self.0) };
    }
}

fn read(address: &libc::ifaddrs, witness: &Witness) -> Option<Interface> {
    if address.ifa_name.is_null()
        || address.ifa_addr.is_null()
        || address.ifa_netmask.is_null()
        || address.ifa_flags & (libc::IFF_UP | libc::IFF_RUNNING) as u32
            != (libc::IFF_UP | libc::IFF_RUNNING) as u32
        || address.ifa_flags & (libc::IFF_LOOPBACK | libc::IFF_POINTOPOINT) as u32 != 0
    {
        return None;
    }
    let source = unsafe { CStr::from_ptr(address.ifa_name) }.to_bytes_with_nul();
    if source.len() > 16 {
        return None;
    }
    let mut name = [0; 16];
    name[..source.len()].copy_from_slice(source);
    let index = unsafe { libc::if_nametoindex(address.ifa_name) };
    if index == 0 {
        return None;
    }
    let class = witness.class(&name, index)?;
    let local = unsafe { ip(address.ifa_addr) }?;
    let mask = unsafe { netmask(address.ifa_netmask) }?;
    let bits = match (local, mask) {
        (IpAddr::V4(_), IpAddr::V4(mask)) => {
            let mask = u32::from(mask);
            let bits = mask.leading_ones();
            if bits == 0 || bits >= 31 || mask != u32::MAX << (32 - bits) {
                return None;
            }
            bits as u8
        }
        (IpAddr::V6(_), IpAddr::V6(mask)) => {
            let mask = u128::from(mask);
            let bits = mask.leading_ones();
            if bits == 0 || bits >= 127 || mask != u128::MAX << (128 - bits) {
                return None;
            }
            bits as u8
        }
        _ => return None,
    };
    let prefix = Prefix { local, bits };
    prefix.validate().ok()?;
    Some(Interface {
        index,
        name,
        prefix,
        class,
    })
}

unsafe fn netmask(address: *const libc::sockaddr) -> Option<IpAddr> {
    if unsafe { (*address).sa_family } as libc::c_int != libc::AF_INET {
        return unsafe { ip(address) };
    }
    let length = unsafe { (*address).sa_len } as usize;
    let offset = std::mem::offset_of!(libc::sockaddr_in, sin_addr);
    if length <= offset || length > std::mem::size_of::<libc::sockaddr_in>() {
        return None;
    }
    // Darwin trims trailing zero netmask bytes; never read beyond the reported length.
    let mut octets = [0; 4];
    unsafe {
        ptr::copy_nonoverlapping(
            address.cast::<u8>().add(offset),
            octets.as_mut_ptr(),
            (length - offset).min(octets.len()),
        );
    }
    Some(octets.into())
}

unsafe fn ip(address: *const libc::sockaddr) -> Option<IpAddr> {
    let family = unsafe { (*address).sa_family } as libc::c_int;
    let length = unsafe { (*address).sa_len } as usize;
    match family {
        libc::AF_INET if length >= std::mem::size_of::<libc::sockaddr_in>() => {
            let address = unsafe { &*address.cast::<libc::sockaddr_in>() };
            Some(IpAddr::V4(address.sin_addr.s_addr.to_ne_bytes().into()))
        }
        libc::AF_INET6 if length >= std::mem::size_of::<libc::sockaddr_in6>() => {
            let address = unsafe { &*address.cast::<libc::sockaddr_in6>() };
            if address.sin6_scope_id != 0 {
                return None;
            }
            Some(IpAddr::V6(address.sin6_addr.s6_addr.into()))
        }
        _ => None,
    }
}

fn selection_rank(peer: IpAddr, candidate: Interface) -> (bool, bool, bool, u32, IpAddr) {
    let is_apipa = match candidate.prefix.local {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(_) => false,
    };
    (
        !candidate.prefix.contains_host(peer),
        candidate.prefix.local.is_ipv6(),
        is_apipa,
        candidate.index,
        candidate.prefix.local,
    )
}

pub(super) fn select(peer: IpAddr, witness: &Witness) -> Result<Interface> {
    let addresses = Addresses::open()?;
    let mut next = addresses.0;
    let mut selected: Option<Interface> = None;
    while !next.is_null() {
        let address = unsafe { &*next };
        next = address.ifa_next;
        if let Some(interface) = read(address, witness).filter(|i| i.prefix.accepts_peer(peer)) {
            if selected.is_none_or(|previous| {
                selection_rank(peer, interface) < selection_rank(peer, previous)
            }) {
                selected = Some(interface);
            }
        }
    }
    selected.ok_or(PairingError::LanUnavailable)
}

pub(super) fn current(expected: Interface, witness: &Witness) -> Result<()> {
    let addresses = Addresses::open()?;
    let mut next = addresses.0;
    while !next.is_null() {
        let address = unsafe { &*next };
        next = address.ifa_next;
        if read(address, witness) == Some(expected) {
            return Ok(());
        }
    }
    Err(PairingError::LanUnavailable)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn darwin_ipv4_netmasks_zero_extend_only_the_reported_bytes() {
        let mut raw = [0_u8; std::mem::size_of::<libc::sockaddr_in>()];
        raw[1] = libc::AF_INET as u8;
        let offset = std::mem::offset_of!(libc::sockaddr_in, sin_addr);
        raw[offset..offset + 4].copy_from_slice(&[255, 255, 255, 123]);
        for (length, expected) in [
            (5, [255, 0, 0, 0]),
            (6, [255, 255, 0, 0]),
            (7, [255, 255, 255, 0]),
            (16, [255, 255, 255, 123]),
        ] {
            raw[0] = length;
            assert_eq!(
                unsafe { netmask(raw.as_ptr().cast()) },
                Some(IpAddr::from(expected))
            );
        }
        for length in [0, 2, 4, 17] {
            raw[0] = length;
            assert_eq!(unsafe { netmask(raw.as_ptr().cast()) }, None);
        }
        raw[0] = 7;
        assert_eq!(unsafe { ip(raw.as_ptr().cast()) }, None);
        raw[1] = libc::AF_UNSPEC as u8;
        assert_eq!(unsafe { netmask(raw.as_ptr().cast()) }, None);
    }

    fn candidate(index: u32, address: [u8; 4]) -> Interface {
        Interface {
            index,
            name: [0; 16],
            prefix: Prefix {
                local: address.into(),
                bits: 24,
            },
            class: 1,
        }
    }

    #[test]
    fn multiple_candidates_pick_deterministic_best_match() {
        let peer: IpAddr = [192, 168, 7, 10].into();
        let same_subnet = candidate(4, [192, 168, 7, 2]);
        let cross_subnet = candidate(3, [192, 168, 68, 2]);
        let other_same_subnet = candidate(5, [192, 168, 7, 3]);
        assert!(selection_rank(peer, same_subnet) < selection_rank(peer, cross_subnet));
        assert!(selection_rank(peer, same_subnet) < selection_rank(peer, other_same_subnet));
    }

    #[test]
    fn peer_must_be_same_subnet_or_private_lan_host() {
        let selected = candidate(3, [192, 168, 7, 2]);
        assert!(selected.prefix.accepts_peer([192, 168, 7, 3].into()));
        assert!(selected.prefix.accepts_peer([192, 168, 1, 149].into()));
        for peer in [
            [192, 168, 7, 2],
            [169, 254, 1, 2],
            [8, 8, 8, 8],
            [127, 0, 0, 1],
        ] {
            assert!(!selected.prefix.accepts_peer(peer.into()));
        }
    }
}
