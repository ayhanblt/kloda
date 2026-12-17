use super::super::address::Prefix;
use crate::{
    apple_cf::{CFEqual, Owned, Ref as Cf},
    error::{PairingError, Result},
};
use std::{ffi::CStr, net::IpAddr, ptr};

#[link(name = "SystemConfiguration", kind = "framework")]
unsafe extern "C" {
    fn SCNetworkInterfaceCopyAll() -> Cf;
    fn SCNetworkInterfaceGetBSDName(interface: Cf) -> Cf;
    fn SCNetworkInterfaceGetInterfaceType(interface: Cf) -> Cf;
    fn SCNetworkInterfaceGetInterface(interface: Cf) -> Cf;
    static kSCNetworkInterfaceTypeEthernet: Cf;
    static kSCNetworkInterfaceTypeIEEE80211: Cf;
}
#[link(name = "CoreFoundation", kind = "framework")]
unsafe extern "C" {
    fn CFArrayGetCount(array: Cf) -> isize;
    fn CFArrayGetValueAtIndex(array: Cf, index: isize) -> Cf;
    fn CFStringGetCString(string: Cf, buffer: *mut libc::c_char, size: isize, encoding: u32) -> u8;
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Interface {
    pub(super) index: u32,
    pub(super) name: [u8; 16],
    pub(super) prefix: Prefix,
    class: u8,
}

struct Interfaces {
    addresses: *mut libc::ifaddrs,
    configuration: Owned,
}
impl Drop for Interfaces {
    fn drop(&mut self) {
        unsafe {
            libc::freeifaddrs(self.addresses);
        }
    }
}
impl Interfaces {
    fn open() -> Result<Self> {
        let configuration = unsafe { Owned::take(SCNetworkInterfaceCopyAll()) }
            .map_err(|_| PairingError::LanUnavailable)?;
        let mut addresses = ptr::null_mut();
        if unsafe { libc::getifaddrs(&mut addresses) } != 0 {
            return Err(PairingError::LanUnavailable);
        }
        Ok(Self {
            addresses,
            configuration,
        })
    }

    fn class(&self, name: &[u8; 16]) -> Option<u8> {
        // SDK SCNetworkConfiguration.h: exact physical Wi-Fi/Ethernet types, no layered VPN/bridge.
        let count = unsafe { CFArrayGetCount(self.configuration.0) };
        for i in 0..count {
            let interface = unsafe { CFArrayGetValueAtIndex(self.configuration.0, i) };
            if interface.is_null()
                || !unsafe { SCNetworkInterfaceGetInterface(interface) }.is_null()
            {
                continue;
            }
            let bsd = unsafe { SCNetworkInterfaceGetBSDName(interface) };
            let kind = unsafe { SCNetworkInterfaceGetInterfaceType(interface) };
            if bsd.is_null() || kind.is_null() {
                continue;
            }
            let mut actual = [0u8; 16];
            if unsafe { CFStringGetCString(bsd, actual.as_mut_ptr().cast(), 16, 0x08000100) } == 0
                || &actual != name
            {
                continue;
            }
            if unsafe { CFEqual(kind, kSCNetworkInterfaceTypeIEEE80211) } != 0 {
                return Some(1);
            }
            if unsafe { CFEqual(kind, kSCNetworkInterfaceTypeEthernet) } != 0 {
                return Some(2);
            }
        }
        None
    }

    fn read(&self, address: &libc::ifaddrs) -> Option<Interface> {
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
        let index = unsafe { libc::if_nametoindex(address.ifa_name) };
        if index == 0 {
            return None;
        }
        let class = self.class(&name)?;
        Some(Interface {
            index,
            name,
            prefix,
            class,
        })
    }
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

fn selection_rank(
    interface: Interface,
    has_default_gateway: bool,
) -> (bool, bool, bool, u32, IpAddr) {
    let is_apipa = match interface.prefix.local {
        IpAddr::V4(v4) => v4.is_link_local(),
        IpAddr::V6(_) => false,
    };
    (
        interface.prefix.local.is_ipv6(),
        is_apipa,
        !has_default_gateway,
        interface.index,
        interface.prefix.local,
    )
}

pub(super) fn select(peer: Option<IpAddr>) -> Result<Interface> {
    let interfaces = Interfaces::open()?;
    let mut next = interfaces.addresses;
    let mut selected: Option<(Interface, bool)> = None;
    while !next.is_null() {
        let address = unsafe { &*next };
        next = address.ifa_next;
        let Some(interface) = interfaces.read(address) else {
            continue;
        };
        let (target, same_subnet) = match peer {
            Some(peer) if interface.prefix.accepts_peer(peer) => {
                (peer, interface.prefix.contains_host(peer))
            }
            Some(_) => continue,
            None => (interface.prefix.witness()?, true),
        };
        if super::query::direct(target, interface.index, same_subnet).is_err() {
            continue;
        }
        if peer.is_some() {
            return Ok(interface);
        }
        let has_gateway =
            super::query::has_default_route(interface.index, interface.prefix.local.is_ipv4());
        if selected.is_none_or(|(prev, prev_gw)| {
            selection_rank(interface, has_gateway) < selection_rank(prev, prev_gw)
        }) {
            selected = Some((interface, has_gateway));
        }
    }
    selected
        .map(|(interface, _)| interface)
        .ok_or(PairingError::LanUnavailable)
}

pub(super) fn current(expected: Interface) -> Result<()> {
    let interfaces = Interfaces::open()?;
    let mut next = interfaces.addresses;
    while !next.is_null() {
        let address = unsafe { &*next };
        next = address.ifa_next;
        if interfaces.read(address) == Some(expected) {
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

    #[test]
    fn selection_rank_prefers_rfc1918_ipv4_over_apipa_and_ipv6() {
        let mk = |index: u32, ip: &str, bits: u8, class: u8| Interface {
            index,
            name: [0; 16],
            prefix: Prefix {
                local: ip.parse().unwrap(),
                bits,
            },
            class,
        };
        let dock_apipa = mk(5, "169.254.12.34", 16, 2);
        let wifi_lan = mk(14, "192.168.1.42", 24, 1);
        let wifi_v6 = mk(14, "fd12:3456:789a::42", 64, 1);
        let eth_lan = mk(18, "10.0.0.5", 24, 2);

        assert!(selection_rank(wifi_lan, true) < selection_rank(dock_apipa, false));
        assert!(selection_rank(eth_lan, true) < selection_rank(dock_apipa, false));
        assert!(selection_rank(dock_apipa, false) < selection_rank(wifi_v6, true));
        assert!(selection_rank(wifi_lan, true) < selection_rank(eth_lan, true));
        assert!(selection_rank(eth_lan, true) < selection_rank(wifi_lan, false));
    }
}
