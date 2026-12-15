use super::super::{address::Prefix, elapsed_ms};
use crate::error::{PairingError, Result};
use socket2::{Domain, SockAddr, Socket, Type};
use std::{
    mem,
    net::{IpAddr, SocketAddr},
    os::fd::AsRawFd,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum MonitorState {
    Unchanged,
    Reverify,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Event {
    Ignore,
    Reverify,
    Invalidate,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum ParsedAddr {
    Ip(IpAddr),
    OtherFamily,
    MissingOrInvalid,
}

pub(super) fn monitor() -> Result<Socket> {
    let socket = Socket::new(Domain::from(libc::PF_ROUTE), Type::RAW, None)
        .map_err(|_| PairingError::LanUnavailable)?;
    socket
        .set_nonblocking(true)
        .map_err(|_| PairingError::LanUnavailable)?;
    Ok(socket)
}

/// RTM_GET proves actual kernel routing; both default lookup and enforced scope must be direct.
pub(super) fn direct(peer: IpAddr, index: u32) -> Result<()> {
    query(peer, index, false)?;
    query(peer, index, true)
}

fn query(peer: IpAddr, index: u32, scoped: bool) -> Result<()> {
    if index == 0 || index > u16::MAX as u32 {
        return Err(PairingError::LanUnavailable);
    }
    let socket = monitor()?;
    let target = SockAddr::from(SocketAddr::new(peer, 0));
    let header_size = mem::size_of::<libc::rt_msghdr>();
    let address_size = (target.len() as usize + 3) & !3;
    let size = header_size + address_size + mem::size_of::<libc::sockaddr_dl>();
    let mut bytes = [0u8; 1_024];
    if size > bytes.len() {
        return Err(PairingError::LanUnavailable);
    }
    let mut header: libc::rt_msghdr = unsafe { mem::zeroed() };
    header.rtm_msglen = size as u16;
    header.rtm_version = libc::RTM_VERSION as u8;
    header.rtm_type = libc::RTM_GET as u8;
    header.rtm_flags = libc::RTF_UP | if scoped { libc::RTF_IFSCOPE } else { 0 };
    header.rtm_addrs = libc::RTA_DST | libc::RTA_IFP;
    header.rtm_pid = unsafe { libc::getpid() };
    header.rtm_seq = 1; // Each request has a fresh private socket.
    header.rtm_index = if scoped { index as u16 } else { 0 };
    let mut link: libc::sockaddr_dl = unsafe { mem::zeroed() };
    link.sdl_len = mem::size_of::<libc::sockaddr_dl>() as u8;
    link.sdl_family = libc::AF_LINK as u8;
    // Apple network_cmds route.c: sockaddr records rounded to sizeof(uint32_t), not pointer width.
    unsafe {
        std::ptr::write_unaligned(bytes.as_mut_ptr().cast::<libc::rt_msghdr>(), header);
        std::ptr::copy_nonoverlapping(
            target.as_ptr().cast::<u8>(),
            bytes.as_mut_ptr().add(header_size),
            target.len() as usize,
        );
        std::ptr::write_unaligned(
            bytes
                .as_mut_ptr()
                .add(header_size + address_size)
                .cast::<libc::sockaddr_dl>(),
            link,
        );
    }
    let fd = socket.as_raw_fd();
    let start = elapsed_ms()?;
    if unsafe { libc::write(fd, bytes.as_ptr().cast(), size) } != size as isize {
        return Err(PairingError::LanUnavailable);
    }
    for _ in 0..64 {
        let spent = elapsed_ms()?
            .checked_sub(start)
            .ok_or(PairingError::LanUnavailable)?;
        if spent >= 100 {
            break;
        }
        let mut poll = libc::pollfd {
            fd,
            events: libc::POLLIN,
            revents: 0,
        };
        let ready = unsafe { libc::poll(&mut poll, 1, (100 - spent).min(25) as i32) };
        if ready < 0 {
            if std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted {
                continue;
            }
            break;
        }
        if ready == 0 {
            continue;
        }
        let count = unsafe { libc::recv(fd, bytes.as_mut_ptr().cast(), bytes.len(), 0) };
        if count < header_size as isize {
            continue;
        }
        let response =
            unsafe { std::ptr::read_unaligned(bytes.as_ptr().cast::<libc::rt_msghdr>()) };
        if response.rtm_pid != header.rtm_pid
            || response.rtm_seq != header.rtm_seq
            || response.rtm_type != libc::RTM_GET as u8
        {
            continue;
        }
        if response.rtm_version != libc::RTM_VERSION as u8
            || response.rtm_errno != 0
            || response.rtm_msglen as usize != count as usize
            || response.rtm_index as u32 != index
        {
            break;
        }
        let forbidden = libc::RTF_GATEWAY
            | libc::RTF_REJECT
            | libc::RTF_BLACKHOLE
            | libc::RTF_DYNAMIC
            | libc::RTF_MODIFIED
            | libc::RTF_PROXY
            | libc::RTF_CONDEMNED
            | libc::RTF_DEAD
            | libc::RTF_BROADCAST
            | libc::RTF_MULTICAST
            | libc::RTF_LOCAL;
        if response.rtm_flags & libc::RTF_UP == 0 || response.rtm_flags & forbidden != 0 {
            break;
        }
        return addresses(&bytes[..count as usize], response.rtm_addrs, index);
    }
    Err(PairingError::LanUnavailable)
}

fn addresses(bytes: &[u8], flags: i32, index: u32) -> Result<()> {
    let mut cursor = mem::size_of::<libc::rt_msghdr>();
    let mut gateway = false;
    let mut interface = false;
    for bit in 0..8 {
        if flags & (1 << bit) == 0 {
            continue;
        }
        if cursor + 2 > bytes.len() {
            return Err(PairingError::LanUnavailable);
        }
        let length = bytes[cursor] as usize;
        let family = bytes[cursor + 1] as i32;
        let padded = if length == 0 { 4 } else { (length + 3) & !3 };
        if cursor + padded > bytes.len() {
            return Err(PairingError::LanUnavailable);
        }
        if bit == libc::RTAX_GATEWAY || bit == libc::RTAX_IFP {
            if family != libc::AF_LINK || length < 8 {
                return Err(PairingError::LanUnavailable);
            }
            let actual = u16::from_ne_bytes([bytes[cursor + 2], bytes[cursor + 3]]) as u32;
            if actual != index {
                return Err(PairingError::LanUnavailable);
            }
            if bit == libc::RTAX_GATEWAY {
                gateway = true;
            } else {
                interface = true;
            }
        }
        cursor += padded;
    }
    if cursor != bytes.len() || !gateway || !interface {
        return Err(PairingError::LanUnavailable);
    }
    Ok(())
}

/// Routing notifications retain change evidence even if a route disappears and comes back,
/// while filtering out unrelated interface/address/route chatter (e.g. awdl0, utun*, mDNS).
pub(super) fn poll_monitor(
    socket: &Socket,
    bound_index: u32,
    bound_prefix: Prefix,
) -> Result<MonitorState> {
    let mut bytes = [0u8; 4_096];
    let mut saw_reverify = false;
    for _ in 0..1_024 {
        let count = unsafe {
            libc::recv(
                socket.as_raw_fd(),
                bytes.as_mut_ptr().cast(),
                bytes.len(),
                0,
            )
        };
        if count < 0 {
            return if std::io::Error::last_os_error().kind() == std::io::ErrorKind::WouldBlock {
                Ok(if saw_reverify {
                    MonitorState::Reverify
                } else {
                    MonitorState::Unchanged
                })
            } else {
                Err(PairingError::LanUnavailable)
            };
        }
        match classify_message(&bytes[..count as usize], bound_index, bound_prefix) {
            Event::Ignore => continue,
            Event::Reverify => saw_reverify = true,
            Event::Invalidate => return Err(PairingError::LanUnavailable),
        }
    }
    Err(PairingError::LanUnavailable)
}

fn classify_message(bytes: &[u8], bound_index: u32, bound_prefix: Prefix) -> Event {
    if bytes.len() < 4 {
        return Event::Invalidate;
    }
    let length = u16::from_ne_bytes([bytes[0], bytes[1]]) as usize;
    if length != bytes.len() || bytes[2] != libc::RTM_VERSION as u8 {
        return Event::Invalidate;
    }
    let kind = bytes[3] as i32;
    const RTM_IFINFO2: i32 = 0x12;
    const RTM_NEWMADDR2: i32 = 0x13;
    const RTM_GET2: i32 = 0x14;
    match kind {
        libc::RTM_GET
        | RTM_GET2
        | libc::RTM_NEWMADDR
        | libc::RTM_DELMADDR
        | RTM_NEWMADDR2
        | libc::RTM_MISS
        | libc::RTM_LOSING
        | libc::RTM_RESOLVE
        | libc::RTM_LOCK => Event::Ignore,
        libc::RTM_IFINFO | RTM_IFINFO2 => {
            if bytes.len() < mem::size_of::<libc::if_msghdr>() {
                return Event::Invalidate;
            }
            let header =
                unsafe { std::ptr::read_unaligned(bytes.as_ptr().cast::<libc::if_msghdr>()) };
            if header.ifm_index as u32 != bound_index {
                return Event::Ignore;
            }
            let required = libc::IFF_UP | libc::IFF_RUNNING;
            let forbidden = libc::IFF_LOOPBACK | libc::IFF_POINTOPOINT;
            if header.ifm_flags & required != required || header.ifm_flags & forbidden != 0 {
                Event::Invalidate
            } else {
                Event::Reverify
            }
        }
        libc::RTM_NEWADDR | libc::RTM_DELADDR => {
            if bytes.len() < mem::size_of::<libc::ifa_msghdr>() {
                return Event::Invalidate;
            }
            let header =
                unsafe { std::ptr::read_unaligned(bytes.as_ptr().cast::<libc::ifa_msghdr>()) };
            if header.ifam_index as u32 != bound_index {
                return Event::Ignore;
            }
            let tail = &bytes[mem::size_of::<libc::ifa_msghdr>()..];
            match extract_addr(tail, header.ifam_addrs, libc::RTAX_IFA, bound_prefix.local.is_ipv4()) {
                ParsedAddr::Ip(ip) if ip == bound_prefix.local => {
                    if kind == libc::RTM_DELADDR {
                        Event::Invalidate
                    } else {
                        Event::Reverify
                    }
                }
                ParsedAddr::Ip(_) | ParsedAddr::OtherFamily => Event::Ignore,
                ParsedAddr::MissingOrInvalid => {
                    if kind == libc::RTM_DELADDR {
                        Event::Invalidate
                    } else {
                        Event::Reverify
                    }
                }
            }
        }
        libc::RTM_ADD
        | libc::RTM_DELETE
        | libc::RTM_CHANGE
        | libc::RTM_REDIRECT
        | libc::RTM_OLDADD
        | libc::RTM_OLDDEL => {
            if bytes.len() < mem::size_of::<libc::rt_msghdr>() {
                return Event::Invalidate;
            }
            let header =
                unsafe { std::ptr::read_unaligned(bytes.as_ptr().cast::<libc::rt_msghdr>()) };
            // Neighbor-cache churn is not topology change; every peer still receives RTM_GET proof.
            if matches!(kind, libc::RTM_ADD | libc::RTM_DELETE | libc::RTM_CHANGE)
                && header.rtm_flags & (libc::RTF_LLINFO | libc::RTF_WASCLONED) != 0
                && header.rtm_flags & (libc::RTF_GATEWAY | libc::RTF_REJECT | libc::RTF_BLACKHOLE)
                    == 0
            {
                return Event::Ignore;
            }
            let tail = &bytes[mem::size_of::<libc::rt_msghdr>()..];
            let is_direct_delete_on_bound = matches!(kind, libc::RTM_DELETE | libc::RTM_OLDDEL)
                && header.rtm_index as u32 == bound_index
                && header.rtm_flags & libc::RTF_GATEWAY == 0;
            let bound_ipv4 = bound_prefix.local.is_ipv4();
            match extract_addr(tail, header.rtm_addrs, libc::RTAX_DST, bound_ipv4) {
                ParsedAddr::OtherFamily => Event::Ignore,
                ParsedAddr::Ip(dst_ip) => {
                    let dst_bits = extract_netmask_bits(tail, header.rtm_addrs, bound_ipv4)
                        .unwrap_or_else(|| {
                            if header.rtm_flags & libc::RTF_HOST != 0 {
                                if bound_ipv4 { 32 } else { 128 }
                            } else {
                                0
                            }
                        });
                    if !prefixes_overlap(bound_prefix, dst_ip, dst_bits) {
                        return Event::Ignore;
                    }
                    if is_direct_delete_on_bound {
                        Event::Invalidate
                    } else {
                        Event::Reverify
                    }
                }
                ParsedAddr::MissingOrInvalid => {
                    if is_direct_delete_on_bound {
                        Event::Invalidate
                    } else {
                        Event::Reverify
                    }
                }
            }
        }
        _ => Event::Reverify,
    }
}

fn find_sockaddr(tail: &[u8], flags: i32, target_bit: i32) -> Option<&[u8]> {
    let mut cursor = 0usize;
    for bit in 0..8 {
        if flags & (1 << bit) == 0 {
            continue;
        }
        if cursor >= tail.len() {
            return None;
        }
        let length = tail[cursor] as usize;
        let padded = if length == 0 { 4 } else { (length + 3) & !3 };
        if cursor + padded > tail.len() {
            return None;
        }
        if bit == target_bit {
            return Some(&tail[cursor..cursor + length.min(padded)]);
        }
        cursor += padded;
    }
    None
}

fn extract_addr(tail: &[u8], flags: i32, target_bit: i32, expect_ipv4: bool) -> ParsedAddr {
    let Some(record) = find_sockaddr(tail, flags, target_bit) else {
        return ParsedAddr::MissingOrInvalid;
    };
    if record.len() < 2 {
        return ParsedAddr::MissingOrInvalid;
    }
    let family = record[1] as i32;
    let expected_family = if expect_ipv4 {
        libc::AF_INET
    } else {
        libc::AF_INET6
    };
    if family != expected_family {
        return ParsedAddr::OtherFamily;
    }
    match family {
        libc::AF_INET if record.len() >= mem::size_of::<libc::sockaddr_in>() => {
            let offset = mem::offset_of!(libc::sockaddr_in, sin_addr);
            let octets = [
                record[offset],
                record[offset + 1],
                record[offset + 2],
                record[offset + 3],
            ];
            ParsedAddr::Ip(IpAddr::V4(octets.into()))
        }
        libc::AF_INET6 if record.len() >= mem::size_of::<libc::sockaddr_in6>() => {
            let addr_offset = mem::offset_of!(libc::sockaddr_in6, sin6_addr);
            let scope_offset = mem::offset_of!(libc::sockaddr_in6, sin6_scope_id);
            let scope = u32::from_ne_bytes([
                record[scope_offset],
                record[scope_offset + 1],
                record[scope_offset + 2],
                record[scope_offset + 3],
            ]);
            if scope != 0 {
                return ParsedAddr::OtherFamily;
            }
            let mut octets = [0u8; 16];
            octets.copy_from_slice(&record[addr_offset..addr_offset + 16]);
            ParsedAddr::Ip(IpAddr::V6(octets.into()))
        }
        _ => ParsedAddr::MissingOrInvalid,
    }
}

fn extract_netmask_bits(tail: &[u8], flags: i32, ipv4: bool) -> Option<u8> {
    let record = find_sockaddr(tail, flags, libc::RTAX_NETMASK)?;
    if ipv4 {
        let offset = mem::offset_of!(libc::sockaddr_in, sin_addr);
        if record.len() <= offset {
            return Some(0);
        }
        let mut octets = [0u8; 4];
        let copy_len = (record.len() - offset).min(4);
        octets[..copy_len].copy_from_slice(&record[offset..offset + copy_len]);
        Some(u32::from_be_bytes(octets).leading_ones() as u8)
    } else {
        let offset = mem::offset_of!(libc::sockaddr_in6, sin6_addr);
        if record.len() <= offset {
            return Some(0);
        }
        let mut octets = [0u8; 16];
        let copy_len = (record.len() - offset).min(16);
        octets[..copy_len].copy_from_slice(&record[offset..offset + copy_len]);
        Some(u128::from_be_bytes(octets).leading_ones() as u8)
    }
}

fn prefixes_overlap(bound: Prefix, dst: IpAddr, dst_bits: u8) -> bool {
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
    use super::*;
    use std::net::{Ipv4Addr, Ipv6Addr};

    fn bound_v4() -> Prefix {
        Prefix {
            local: IpAddr::V4(Ipv4Addr::new(192, 168, 1, 42)),
            bits: 24,
        }
    }

    fn bound_v6() -> Prefix {
        Prefix {
            local: IpAddr::V6("fd12:3456:789a::42".parse::<Ipv6Addr>().unwrap()),
            bits: 64,
        }
    }

    fn push_sockaddr_v4(buf: &mut Vec<u8>, ip: Ipv4Addr) {
        let mut sa: libc::sockaddr_in = unsafe { mem::zeroed() };
        sa.sin_len = mem::size_of::<libc::sockaddr_in>() as u8;
        sa.sin_family = libc::AF_INET as u8;
        sa.sin_addr.s_addr = u32::from_ne_bytes(ip.octets());
        let bytes = unsafe {
            std::slice::from_raw_parts(
                (&sa as *const libc::sockaddr_in).cast::<u8>(),
                mem::size_of::<libc::sockaddr_in>(),
            )
        };
        buf.extend_from_slice(bytes);
    }

    fn push_sockaddr_v6(buf: &mut Vec<u8>, ip: Ipv6Addr, scope_id: u32) {
        let mut sa: libc::sockaddr_in6 = unsafe { mem::zeroed() };
        sa.sin6_len = mem::size_of::<libc::sockaddr_in6>() as u8;
        sa.sin6_family = libc::AF_INET6 as u8;
        sa.sin6_addr.s6_addr = ip.octets();
        sa.sin6_scope_id = scope_id;
        let bytes = unsafe {
            std::slice::from_raw_parts(
                (&sa as *const libc::sockaddr_in6).cast::<u8>(),
                mem::size_of::<libc::sockaddr_in6>(),
            )
        };
        buf.extend_from_slice(bytes);
    }

    fn push_trimmed_netmask_v4(buf: &mut Vec<u8>, prefix_len: u8) {
        if prefix_len == 0 {
            buf.extend_from_slice(&[0u8; 4]);
            return;
        }
        let mask = (u32::MAX << (32 - prefix_len)).to_be_bytes();
        let nonzero = mask.iter().rposition(|&b| b != 0).map_or(0, |i| i + 1);
        let len = 4 + nonzero;
        let padded = (len + 3) & !3;
        let mut rec = vec![0u8; padded];
        rec[0] = len as u8;
        rec[1] = 0; // Darwin commonly leaves sa_family = 0 on RTA_NETMASK
        rec[4..4 + nonzero].copy_from_slice(&mask[..nonzero]);
        buf.extend_from_slice(&rec);
    }

    fn make_ifinfo(index: u16, flags: i32) -> Vec<u8> {
        let mut header: libc::if_msghdr = unsafe { mem::zeroed() };
        header.ifm_msglen = mem::size_of::<libc::if_msghdr>() as u16;
        header.ifm_version = libc::RTM_VERSION as u8;
        header.ifm_type = libc::RTM_IFINFO as u8;
        header.ifm_flags = flags;
        header.ifm_index = index;
        unsafe {
            std::slice::from_raw_parts(
                (&header as *const libc::if_msghdr).cast::<u8>(),
                mem::size_of::<libc::if_msghdr>(),
            )
        }
        .to_vec()
    }

    fn make_ifa(kind: i32, index: u16, addr: IpAddr, scope_id: u32) -> Vec<u8> {
        let mut buf = vec![0u8; mem::size_of::<libc::ifa_msghdr>()];
        match addr {
            IpAddr::V4(ip) => push_sockaddr_v4(&mut buf, ip),
            IpAddr::V6(ip) => push_sockaddr_v6(&mut buf, ip, scope_id),
        }
        let mut header: libc::ifa_msghdr = unsafe { mem::zeroed() };
        header.ifam_msglen = buf.len() as u16;
        header.ifam_version = libc::RTM_VERSION as u8;
        header.ifam_type = kind as u8;
        header.ifam_addrs = libc::RTA_IFA;
        header.ifam_index = index;
        unsafe {
            std::ptr::write_unaligned(buf.as_mut_ptr().cast::<libc::ifa_msghdr>(), header);
        }
        buf
    }

    fn make_rt(
        kind: i32,
        index: u16,
        flags: i32,
        dst: IpAddr,
        mask_bits: Option<u8>,
    ) -> Vec<u8> {
        let mut buf = vec![0u8; mem::size_of::<libc::rt_msghdr>()];
        let mut addrs = libc::RTA_DST;
        match dst {
            IpAddr::V4(ip) => push_sockaddr_v4(&mut buf, ip),
            IpAddr::V6(ip) => push_sockaddr_v6(&mut buf, ip, 0),
        }
        if let Some(bits) = mask_bits {
            addrs |= libc::RTA_NETMASK;
            match dst {
                IpAddr::V4(_) => push_trimmed_netmask_v4(&mut buf, bits),
                IpAddr::V6(_) => {
                    let mask = if bits == 0 {
                        0u128
                    } else {
                        u128::MAX << (128 - bits)
                    }
                    .to_be_bytes();
                    push_sockaddr_v6(&mut buf, Ipv6Addr::from(mask), 0);
                }
            }
        }
        let mut header: libc::rt_msghdr = unsafe { mem::zeroed() };
        header.rtm_msglen = buf.len() as u16;
        header.rtm_version = libc::RTM_VERSION as u8;
        header.rtm_type = kind as u8;
        header.rtm_flags = flags;
        header.rtm_addrs = addrs;
        header.rtm_index = index;
        unsafe {
            std::ptr::write_unaligned(buf.as_mut_ptr().cast::<libc::rt_msghdr>(), header);
        }
        buf
    }

    #[test]
    fn unrelated_interface_and_multicast_events_are_ignored() {
        let bound = bound_v4();
        let en0 = 14;
        let awdl0 = 19;

        // awdl0 going down/up must not affect en0
        assert_eq!(
            classify_message(&make_ifinfo(awdl0, 0), en0, bound),
            Event::Ignore
        );
        // Multicast membership churn on any interface is ignored
        let mut maddr = [0u8; 8];
        maddr[0..2].copy_from_slice(&8u16.to_ne_bytes());
        maddr[2] = libc::RTM_VERSION as u8;
        maddr[3] = libc::RTM_NEWMADDR as u8;
        assert_eq!(classify_message(&maddr, en0, bound), Event::Ignore);
        maddr[3] = libc::RTM_DELMADDR as u8;
        assert_eq!(classify_message(&maddr, en0, bound), Event::Ignore);

        // IPv6 address churn on en0 while bound to IPv4 is ignored
        let fe80 = "fe80::1".parse::<IpAddr>().unwrap();
        assert_eq!(
            classify_message(&make_ifa(libc::RTM_DELADDR, en0 as u16, fe80, en0), en0, bound),
            Event::Ignore
        );
        let other_v4 = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 99));
        assert_eq!(
            classify_message(&make_ifa(libc::RTM_DELADDR, en0 as u16, other_v4, 0), en0, bound),
            Event::Ignore
        );

        // Unrelated utun route (10.8.0.0/24) is ignored
        let utun_route = make_rt(
            libc::RTM_ADD,
            25,
            libc::RTF_UP,
            IpAddr::V4(Ipv4Addr::new(10, 8, 0, 0)),
            Some(24),
        );
        assert_eq!(classify_message(&utun_route, en0, bound), Event::Ignore);

        // IPv6 route change while bound to IPv4 is ignored
        let v6_route = make_rt(
            libc::RTM_ADD,
            25,
            libc::RTF_UP,
            bound_v6().local,
            Some(64),
        );
        assert_eq!(classify_message(&v6_route, en0, bound), Event::Ignore);
    }

    #[test]
    fn bound_interface_loss_and_route_deletion_invalidate_immediately() {
        let bound = bound_v4();
        let en0 = 14;

        // Bound interface goes down -> Invalidate
        assert_eq!(
            classify_message(&make_ifinfo(en0 as u16, libc::IFF_UP), en0, bound),
            Event::Invalidate
        );
        // Bound interface healthy telemetry update -> Reverify (not Invalidate)
        assert_eq!(
            classify_message(
                &make_ifinfo(en0 as u16, libc::IFF_UP | libc::IFF_RUNNING),
                en0,
                bound
            ),
            Event::Reverify
        );
        // Bound IP deleted -> Invalidate
        assert_eq!(
            classify_message(
                &make_ifa(libc::RTM_DELADDR, en0 as u16, bound.local, 0),
                en0,
                bound
            ),
            Event::Invalidate
        );
        // Bound IP updated (e.g. DHCP renewal) -> Reverify
        assert_eq!(
            classify_message(
                &make_ifa(libc::RTM_NEWADDR, en0 as u16, bound.local, 0),
                en0,
                bound
            ),
            Event::Reverify
        );
        // Direct subnet route deleted on bound interface -> Invalidate
        let del_direct = make_rt(
            libc::RTM_DELETE,
            en0 as u16,
            libc::RTF_UP,
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 0)),
            Some(24),
        );
        assert_eq!(classify_message(&del_direct, en0, bound), Event::Invalidate);

        // Default gateway route deleted on bound interface -> Reverify (direct /24 may still exist)
        let del_gateway = make_rt(
            libc::RTM_DELETE,
            en0 as u16,
            libc::RTF_UP | libc::RTF_GATEWAY,
            IpAddr::V4(Ipv4Addr::UNSPECIFIED),
            Some(0),
        );
        assert_eq!(classify_message(&del_gateway, en0, bound), Event::Reverify);

        // Overlapping VPN route added on utun -> Reverify (RTM_GET decides if it hijacks LAN)
        let vpn_overlap = make_rt(
            libc::RTM_ADD,
            25,
            libc::RTF_UP,
            IpAddr::V4(Ipv4Addr::new(192, 168, 1, 0)),
            Some(25),
        );
        assert_eq!(classify_message(&vpn_overlap, en0, bound), Event::Reverify);
    }

    #[test]
    fn ipv6_bound_prefix_overlap_and_invalidation() {
        let bound = bound_v6();
        let en0 = 14;
        let del_v6 = make_rt(
            libc::RTM_DELETE,
            en0 as u16,
            libc::RTF_UP,
            "fd12:3456:789a::".parse().unwrap(),
            Some(64),
        );
        assert_eq!(classify_message(&del_v6, en0, bound), Event::Invalidate);

        let unrelated_v6 = make_rt(
            libc::RTM_DELETE,
            en0 as u16,
            libc::RTF_UP,
            "fd99::".parse().unwrap(),
            Some(64),
        );
        assert_eq!(classify_message(&unrelated_v6, en0, bound), Event::Ignore);
    }
}
