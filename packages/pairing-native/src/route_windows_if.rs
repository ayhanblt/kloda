use super::super::address::Prefix;
use super::query;
use crate::error::{PairingError, Result};
use crate::route::windows_rank::{is_virtual_description, selection_rank, RankInput};
use std::{net::IpAddr, ptr};
use windows_sys::Win32::{
    NetworkManagement::{IpHelper::*, Ndis::*},
    Networking::WinSock::{IpDadStatePreferred, AF_INET, AF_INET6, AF_UNSPEC},
};

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Interface {
    pub(super) index: u32,
    pub(super) luid: u64,
    pub(super) prefix: Prefix,
    created: i64,
    permanent_mac: [u8; 6],
}

#[cfg(test)]
impl Interface {
    pub(super) fn test_sample(index: u32, luid: u64, prefix: Prefix) -> Self {
        Self {
            index,
            luid,
            prefix,
            created: 0,
            permanent_mac: [0x02, 0x00, 0x00, 0x00, 0x00, 0x01],
        }
    }
}

struct Addresses(*mut MIB_UNICASTIPADDRESS_TABLE);
impl Drop for Addresses {
    fn drop(&mut self) {
        // The table and its variable-length rows belong to IP Helper.
        unsafe { FreeMibTable(self.0.cast()) };
    }
}

fn utf16_z_to_string(wide: &[u16]) -> String {
    let len = wide.iter().position(|&c| c == 0).unwrap_or(wide.len());
    String::from_utf16_lossy(&wide[..len])
}

fn physical(row: &MIB_IF_ROW2) -> bool {
    let ethernet = row.Type == IF_TYPE_ETHERNET_CSMACD
        && row.MediaType == NdisMedium802_3
        && matches!(
            row.PhysicalMediumType,
            NdisPhysicalMedium802_3 | NdisPhysicalMediumUnspecified
        );
    let wifi = row.Type == IF_TYPE_IEEE80211
        && matches!(row.MediaType, NdisMedium802_3 | NdisMediumNative802_11)
        && matches!(
            row.PhysicalMediumType,
            NdisPhysicalMediumWirelessLan | NdisPhysicalMediumNative802_11
        );
    // SDK bit order: hardware, filter, connector, unauthenticated, disconnected,
    // paused, low-power, endpoint. Require affirmative physical evidence, not names.
    (ethernet || wifi)
        && row.InterfaceAndOperStatusFlags._bitfield & !0x04 == 0x01
        && row.TunnelType == TUNNEL_TYPE_NONE
        && row.AccessType == NET_IF_ACCESS_BROADCAST
        && row.DirectionType == NET_IF_DIRECTION_SENDRECEIVE
        && row.ConnectionType == NET_IF_CONNECTION_DEDICATED
        && row.AdminStatus == NET_IF_ADMIN_STATUS_UP
        && row.OperStatus == IfOperStatusUp
        && row.MediaConnectState == MediaConnectStateConnected
        && row.PhysicalAddressLength == 6
        && row.PermanentPhysicalAddress[..6]
            .iter()
            .any(|byte| *byte != 0)
        && row.PermanentPhysicalAddress[0] & 1 == 0
        && row.TransmitLinkSpeed != 0
        && row.ReceiveLinkSpeed != 0
}

fn classify_with_meta(address: &MIB_UNICASTIPADDRESS_ROW) -> Result<(Interface, RankInput)> {
    if address.InterfaceIndex == 0
        || address.InterfaceIndex > 0x00ff_ffff
        || address.SkipAsSource
        || address.DadState != IpDadStatePreferred
        || address.ValidLifetime == 0
        || address.PreferredLifetime == 0
    {
        return Err(PairingError::LanUnavailable);
    }
    let prefix = Prefix {
        local: query::ip(&address.Address)?,
        bits: address.OnLinkPrefixLength,
    };
    prefix.validate()?;
    let mut row = MIB_IF_ROW2 {
        InterfaceLuid: address.InterfaceLuid,
        ..Default::default()
    };
    // Both rows are initialized SDK values; output storage lives through the call.
    if unsafe { GetIfEntry2(&mut row) } != 0
        || row.InterfaceIndex != address.InterfaceIndex
        || !physical(&row)
    {
        return Err(PairingError::LanUnavailable);
    }
    let mut ip_row = MIB_IPINTERFACE_ROW {
        Family: unsafe { address.Address.si_family },
        InterfaceLuid: row.InterfaceLuid,
        ..Default::default()
    };
    if unsafe { GetIpInterfaceEntry(&mut ip_row) } != 0
        || !ip_row.Connected
        || ip_row.ForwardingEnabled
        || ip_row.WeakHostSend
        || ip_row.WeakHostReceive
        || ip_row.AdvertisingEnabled
        || ip_row.InterfaceIndex != row.InterfaceIndex
    {
        return Err(PairingError::LanUnavailable);
    }
    let mut permanent_mac = [0; 6];
    permanent_mac.copy_from_slice(&row.PermanentPhysicalAddress[..6]);
    let has_connector = row.InterfaceAndOperStatusFlags._bitfield & 0x04 != 0;
    let is_virtual = is_virtual_description(&utf16_z_to_string(&row.Description));
    let has_default_gateway = query::has_default_gateway(
        row.InterfaceIndex,
        row.InterfaceLuid,
        prefix.local.is_ipv4(),
    );
    let interface = Interface {
        index: row.InterfaceIndex,
        luid: unsafe { row.InterfaceLuid.Value },
        prefix,
        created: address.CreationTimeStamp,
        permanent_mac,
    };
    let rank_input = RankInput {
        local: prefix.local,
        is_virtual,
        has_connector,
        has_default_gateway,
        metric: ip_row.Metric,
        index: row.InterfaceIndex,
    };
    Ok((interface, rank_input))
}

fn classify(address: &MIB_UNICASTIPADDRESS_ROW) -> Result<Interface> {
    classify_with_meta(address).map(|(interface, _)| interface)
}

pub(super) fn select(peer: Option<IpAddr>) -> Result<Interface> {
    if let Some(peer) = peer {
        let (route, source) = query::best(peer)?;
        let mut address = MIB_UNICASTIPADDRESS_ROW {
            Address: source,
            InterfaceLuid: route.InterfaceLuid,
            ..Default::default()
        };
        if unsafe { GetUnicastIpAddressEntry(&mut address) } != 0 {
            return Err(PairingError::LanUnavailable);
        }
        let interface = classify(&address)?;
        query::direct(peer, interface)?;
        return Ok(interface);
    }
    let mut table = ptr::null_mut();
    if unsafe { GetUnicastIpAddressTable(AF_UNSPEC, &mut table) } != 0 || table.is_null() {
        return Err(PairingError::LanUnavailable);
    }
    let table = Addresses(table);
    let count = unsafe { (*table.0).NumEntries } as usize;
    if count > 65_536 {
        return Err(PairingError::LanUnavailable);
    }
    // Table is an SDK flexible-array allocation, not a Rust one-element array.
    let rows: &[MIB_UNICASTIPADDRESS_ROW] =
        unsafe { std::slice::from_raw_parts(ptr::addr_of!((*table.0).Table).cast(), count) };
    let mut selected: Option<(Interface, RankInput)> = None;
    for row in rows {
        let family = unsafe { row.Address.si_family };
        if family != AF_INET && family != AF_INET6 {
            continue;
        }
        let Ok((candidate, rank_input)) = classify_with_meta(row) else {
            continue;
        };
        let witness = candidate.prefix.witness()?;
        if query::direct(witness, candidate).is_err() {
            continue;
        }
        if selected
            .is_none_or(|(_, previous)| selection_rank(rank_input) < selection_rank(previous))
        {
            selected = Some((candidate, rank_input));
        }
    }
    selected
        .map(|(interface, _)| interface)
        .ok_or(PairingError::LanUnavailable)
}

pub(super) fn current(interface: Interface) -> Result<()> {
    let mut address = MIB_UNICASTIPADDRESS_ROW {
        Address: query::sockaddr(interface.prefix.local),
        InterfaceLuid: NET_LUID_LH {
            Value: interface.luid,
        },
        ..Default::default()
    };
    if unsafe { GetUnicastIpAddressEntry(&mut address) } != 0 || classify(&address)? != interface {
        return Err(PairingError::LanUnavailable);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::super::super::address::Prefix;
    use std::net::IpAddr;

    #[test]
    fn lan_host_boundaries_and_witnesses() {
        for (local, bits, forbidden, allowed) in [
            ("192.168.1.2", 24, "192.168.1.255", "192.168.1.1"),
            ("169.254.2.1", 16, "169.254.0.0", "169.254.2.2"),
            ("fd12::2", 64, "fd12::", "fd12::1"),
        ] {
            let prefix = Prefix {
                local: local.parse().unwrap(),
                bits,
            };
            assert!(prefix.validate().is_ok());
            assert!(!prefix.accepts(forbidden.parse::<IpAddr>().unwrap()));
            assert!(!prefix.accepts(prefix.local));
            assert!(prefix.accepts(allowed.parse().unwrap()));
            assert!(prefix.accepts(prefix.witness().unwrap()));
        }
        for (local, bits) in [
            ("192.168.1.2", 31),
            ("fd12::2", 127),
            ("8.8.8.8", 24),
            ("fe80::2", 64),
        ] {
            assert!(Prefix {
                local: local.parse().unwrap(),
                bits
            }
            .validate()
            .is_err());
        }
    }
}
