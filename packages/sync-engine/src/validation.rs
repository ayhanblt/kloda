//! Pure zero-dependency validation helpers matching Android and iOS SQLite constraints.

use crate::types::{DestinationFamily, EngineError};

pub const MAX_PATH_BYTES: usize = 8192;
pub const MAX_SEGMENT_BYTES: usize = 255;

pub fn is_canonical_uuid(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 36 {
        return false;
    }
    for (i, &b) in bytes.iter().enumerate() {
        if matches!(i, 8 | 13 | 18 | 23) {
            if b != b'-' {
                return false;
            }
        } else if !b.is_ascii_hexdigit() {
            return false;
        }
    }
    true
}

pub fn is_lowercase_uuid(s: &str) -> bool {
    is_canonical_uuid(s) && !s.bytes().any(|b| b.is_ascii_uppercase())
}

pub fn is_base64url_32(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 43 {
        return false;
    }
    bytes[..42]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && b"AEIMQUYcgkosw048".contains(&bytes[42])
}

pub fn is_base64url_16(s: &str) -> bool {
    let bytes = s.as_bytes();
    if bytes.len() != 22 {
        return false;
    }
    bytes[..21]
        .iter()
        .all(|&b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        && b"AQgw".contains(&bytes[21])
}

/// Accepts both Android (`[A-Za-z0-9_-]{21}[AQgw]`) and iOS (`<lowercase-uuid>.snapshot`).
pub fn is_valid_snapshot_id(s: &str) -> bool {
    if is_base64url_16(s) {
        return true;
    }
    if let Some(prefix) = s.strip_suffix(".snapshot") {
        return is_lowercase_uuid(prefix);
    }
    false
}

pub fn validate_target_id(family: DestinationFamily, s: &str) -> Result<(), EngineError> {
    let ok = match family {
        DestinationFamily::PcDesktop => is_base64url_16(s),
        DestinationFamily::CloudDav
        | DestinationFamily::LanSftp
        | DestinationFamily::LanSmb
        | DestinationFamily::LanFtps => is_base64url_32(s),
    };
    if ok {
        Ok(())
    } else {
        Err(EngineError::outcome_unknown())
    }
}

pub fn validate_bounded_text(s: &str, max_bytes: usize) -> Result<(), EngineError> {
    if s.is_empty() || s.len() > max_bytes || s.bytes().any(|b| b == 0) {
        return Err(EngineError::outcome_unknown());
    }
    Ok(())
}

pub fn validate_optional_bounded_text(
    s: Option<&str>,
    max_bytes: usize,
) -> Result<(), EngineError> {
    match s {
        Some(value) => validate_bounded_text(value, max_bytes),
        None => Ok(()),
    }
}

pub fn validate_relative_path(path: &str, source_id: &str) -> Result<(), EngineError> {
    if path.is_empty() || path.len() > MAX_PATH_BYTES || path.bytes().any(|b| b == 0) {
        return Err(EngineError::outcome_unknown());
    }
    if path.contains('\\')
        || path
            .chars()
            .any(|c| (c as u32) < 0x20 || (0x7F..=0x9F).contains(&(c as u32)))
    {
        return Err(EngineError::outcome_unknown());
    }
    let has_allowed_prefix = path.starts_with("Files/")
        || path.starts_with("Photos/")
        || (!source_id.is_empty()
            && path.starts_with(source_id)
            && path.as_bytes().get(source_id.len()) == Some(&b'/'));
    if !has_allowed_prefix {
        return Err(EngineError::outcome_unknown());
    }
    for segment in path.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.len() > MAX_SEGMENT_BYTES
        {
            return Err(EngineError::outcome_unknown());
        }
    }
    Ok(())
}

/// Validates exact 15-byte ASCII `YYYYMMDD-HHMMSS` with Gregorian calendar bounds.
pub fn validate_utc_timestamp(s: &str) -> Result<(), EngineError> {
    let b = s.as_bytes();
    if b.len() != 15 || b[8] != b'-' {
        return Err(EngineError::review_required());
    }
    let digits_ok = b[..8].iter().chain(b[9..].iter()).all(u8::is_ascii_digit);
    if !digits_ok {
        return Err(EngineError::review_required());
    }
    let parse_two = |start: usize| -> u8 { (b[start] - b'0') * 10 + (b[start + 1] - b'0') };
    let year: u16 = (b[0] - b'0') as u16 * 1000
        + (b[1] - b'0') as u16 * 100
        + (b[2] - b'0') as u16 * 10
        + (b[3] - b'0') as u16;
    let month = parse_two(4);
    let day = parse_two(6);
    let hour = parse_two(9);
    let min = parse_two(11);
    let sec = parse_two(13);
    let leap = (year.is_multiple_of(4) && !year.is_multiple_of(100)) || year.is_multiple_of(400);
    let max_day = match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 if leap => 29,
        2 => 28,
        _ => return Err(EngineError::review_required()),
    };
    if year == 0 || !(1..=max_day).contains(&day) || hour > 23 || min > 59 || sec > 59 {
        return Err(EngineError::review_required());
    }
    Ok(())
}

/// Validates exact 8-byte ASCII lowercase alphanumeric nonce (`[a-z0-9]{8}`).
pub fn validate_nonce8(s: &str) -> Result<(), EngineError> {
    let b = s.as_bytes();
    if b.len() == 8
        && b.iter()
            .all(|&c| c.is_ascii_digit() || c.is_ascii_lowercase())
    {
        Ok(())
    } else {
        Err(EngineError::review_required())
    }
}
