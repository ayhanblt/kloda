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

fn make_rt(kind: i32, index: u16, flags: i32, dst: IpAddr, mask_bits: Option<u8>) -> Vec<u8> {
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

    assert_eq!(
        classify_message(&make_ifinfo(awdl0, 0), en0, bound),
        Event::Ignore
    );
    let mut maddr = [0u8; 8];
    maddr[0..2].copy_from_slice(&8u16.to_ne_bytes());
    maddr[2] = libc::RTM_VERSION as u8;
    maddr[3] = libc::RTM_NEWMADDR as u8;
    assert_eq!(classify_message(&maddr, en0, bound), Event::Ignore);
    maddr[3] = libc::RTM_DELMADDR as u8;
    assert_eq!(classify_message(&maddr, en0, bound), Event::Ignore);

    let fe80 = "fe80::1".parse::<IpAddr>().unwrap();
    assert_eq!(
        classify_message(
            &make_ifa(libc::RTM_DELADDR, en0 as u16, fe80, en0),
            en0,
            bound
        ),
        Event::Ignore
    );
    let other_v4 = IpAddr::V4(Ipv4Addr::new(192, 168, 1, 99));
    assert_eq!(
        classify_message(
            &make_ifa(libc::RTM_DELADDR, en0 as u16, other_v4, 0),
            en0,
            bound
        ),
        Event::Ignore
    );

    let utun_route = make_rt(
        libc::RTM_ADD,
        25,
        libc::RTF_UP,
        IpAddr::V4(Ipv4Addr::new(10, 8, 0, 0)),
        Some(24),
    );
    assert_eq!(classify_message(&utun_route, en0, bound), Event::Ignore);

    let v6_route = make_rt(libc::RTM_ADD, 25, libc::RTF_UP, bound_v6().local, Some(64));
    assert_eq!(classify_message(&v6_route, en0, bound), Event::Ignore);
}

#[test]
fn bound_interface_loss_and_route_deletion_invalidate_immediately() {
    let bound = bound_v4();
    let en0 = 14;

    assert_eq!(
        classify_message(&make_ifinfo(en0 as u16, libc::IFF_UP), en0, bound),
        Event::Invalidate
    );
    assert_eq!(
        classify_message(
            &make_ifinfo(en0 as u16, libc::IFF_UP | libc::IFF_RUNNING),
            en0,
            bound
        ),
        Event::Reverify
    );
    assert_eq!(
        classify_message(
            &make_ifa(libc::RTM_DELADDR, en0 as u16, bound.local, 0),
            en0,
            bound
        ),
        Event::Invalidate
    );
    assert_eq!(
        classify_message(
            &make_ifa(libc::RTM_NEWADDR, en0 as u16, bound.local, 0),
            en0,
            bound
        ),
        Event::Reverify
    );
    let del_direct = make_rt(
        libc::RTM_DELETE,
        en0 as u16,
        libc::RTF_UP,
        IpAddr::V4(Ipv4Addr::new(192, 168, 1, 0)),
        Some(24),
    );
    assert_eq!(classify_message(&del_direct, en0, bound), Event::Invalidate);

    let del_gateway = make_rt(
        libc::RTM_DELETE,
        en0 as u16,
        libc::RTF_UP | libc::RTF_GATEWAY,
        IpAddr::V4(Ipv4Addr::UNSPECIFIED),
        Some(0),
    );
    assert_eq!(classify_message(&del_gateway, en0, bound), Event::Reverify);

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
