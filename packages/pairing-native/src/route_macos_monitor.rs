use super::super::super::address::Prefix;
use crate::error::{PairingError, Result};
use socket2::Socket;
use std::{mem, net::IpAddr, os::fd::AsRawFd};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(in super::super) enum MonitorState {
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

/// Routing notifications retain change evidence even if a route disappears and comes back,
/// while filtering out unrelated interface/address/route chatter (e.g. awdl0, utun*, mDNS).
pub(in super::super) fn poll_monitor(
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
            let event = if kind == libc::RTM_DELADDR {
                Event::Invalidate
            } else {
                Event::Reverify
            };
            match extract_addr(
                tail,
                header.ifam_addrs,
                libc::RTAX_IFA,
                bound_prefix.local.is_ipv4(),
            ) {
                ParsedAddr::Ip(ip) if ip == bound_prefix.local => event,
                ParsedAddr::Ip(_) | ParsedAddr::OtherFamily => Event::Ignore,
                ParsedAddr::MissingOrInvalid => event,
            }
        }
        libc::RTM_ADD
        | libc::RTM_DELETE
        | libc::RTM_CHANGE
        | libc::RTM_REDIRECT
        | libc::RTM_OLDADD
        | libc::RTM_OLDDEL => classify_route_message(bytes, kind, bound_index, bound_prefix),
        _ => Event::Reverify,
    }
}

fn classify_route_message(
    bytes: &[u8],
    kind: i32,
    bound_index: u32,
    bound_prefix: Prefix,
) -> Event {
    if bytes.len() < mem::size_of::<libc::rt_msghdr>() {
        return Event::Invalidate;
    }
    let header = unsafe { std::ptr::read_unaligned(bytes.as_ptr().cast::<libc::rt_msghdr>()) };
    // Neighbor-cache churn is not topology change; every peer still receives RTM_GET proof.
    if matches!(kind, libc::RTM_ADD | libc::RTM_DELETE | libc::RTM_CHANGE)
        && header.rtm_flags & (libc::RTF_LLINFO | libc::RTF_WASCLONED) != 0
        && header.rtm_flags & (libc::RTF_GATEWAY | libc::RTF_REJECT | libc::RTF_BLACKHOLE) == 0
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
            let default_bits = if header.rtm_flags & libc::RTF_HOST != 0 {
                if bound_ipv4 {
                    32
                } else {
                    128
                }
            } else {
                0
            };
            let dst_bits =
                extract_netmask_bits(tail, header.rtm_addrs, bound_ipv4).unwrap_or(default_bits);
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
#[path = "route_macos_monitor_tests.rs"]
mod tests;
