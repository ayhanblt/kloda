use super::{HEADER, ROUTE};
use crate::error::{PairingError, Result};

pub(super) fn attribute(bytes: &mut [u8], offset: &mut usize, kind: u16, value: &[u8]) {
    let length = value.len() + 4;
    bytes[*offset..*offset + 2].copy_from_slice(&(length as u16).to_ne_bytes());
    bytes[*offset + 2..*offset + 4].copy_from_slice(&kind.to_ne_bytes());
    bytes[*offset + 4..*offset + length].copy_from_slice(value);
    *offset += (length + 3) & !3;
}

pub(super) fn response(
    bytes: &[u8],
    family: u8,
    index: u32,
    destination: &[u8],
    mark: u32,
    same_subnet: bool,
) -> Result<()> {
    let flags = u32::from_ne_bytes(bytes[24..28].try_into().unwrap());
    if bytes[16] != family
        || bytes[23] != 1
        || !matches!(bytes[22], 0 | 253)
        || bytes[21] == 1
        || flags & 17 != 0
    {
        // Reject redirect and nexthop DEAD/LINKDOWN.
        return Err(PairingError::LanUnavailable);
    }
    let mut offset = HEADER + ROUTE;
    let mut actual_interface = None;
    let mut actual_destination = false;
    while offset < bytes.len() {
        if offset + 4 > bytes.len() {
            return Err(PairingError::NativeUnsupported);
        }
        let length = u16::from_ne_bytes(bytes[offset..offset + 2].try_into().unwrap()) as usize;
        let kind = u16::from_ne_bytes(bytes[offset + 2..offset + 4].try_into().unwrap());
        let padded = (length + 3) & !3;
        if length < 4 || offset + padded > bytes.len() {
            return Err(PairingError::NativeUnsupported);
        }
        let value = &bytes[offset + 4..offset + length];
        match kind {
            libc::RTA_OIF if value.len() == 4 && actual_interface.is_none() => {
                actual_interface = Some(u32::from_ne_bytes(value.try_into().unwrap()))
            }
            libc::RTA_DST if value == destination && !actual_destination => {
                actual_destination = true
            }
            libc::RTA_MARK
                if value.len() == 4 && u32::from_ne_bytes(value.try_into().unwrap()) == mark => {}
            libc::RTA_GATEWAY if !same_subnet => {}
            libc::RTA_GATEWAY | libc::RTA_MULTIPATH | 18 | 19 | 21 | 22 => {
                return Err(PairingError::LanUnavailable)
            } // VIA/NEWDST/ENCAP aren't direct LAN.
            libc::RTA_OIF | libc::RTA_DST | libc::RTA_MARK => {
                return Err(PairingError::NativeUnsupported)
            }
            _ => {}
        }
        offset += padded;
    }
    if actual_interface != Some(index) || !actual_destination {
        return Err(PairingError::LanUnavailable);
    }
    Ok(())
}
