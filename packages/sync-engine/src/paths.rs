//! Pure remote temporary and conflict-copy path builders.

use crate::types::EngineError;
use crate::validation::{
    MAX_SEGMENT_BYTES, is_base64url_32, is_canonical_uuid, validate_nonce8, validate_utc_timestamp,
};

/// Returns `"{parent}/.kloda-upload-{job_id}"` for a validated upload path and UUID job ID.
pub fn temporary_path(relative_path: &str, job_id: &str) -> Result<String, EngineError> {
    if !is_canonical_uuid(job_id) {
        return Err(EngineError::invalid_request());
    }
    let (parent, name) = relative_path
        .rsplit_once('/')
        .ok_or_else(EngineError::invalid_request)?;
    if parent.is_empty() || name.is_empty() {
        return Err(EngineError::invalid_request());
    }
    Ok(format!("{parent}/.kloda-upload-{job_id}"))
}

/// Generates a no-overwrite conflict-copy path bounded to 255 UTF-8 bytes per filename segment.
///
/// Format: `"{parent}/{truncated_stem} (Kloda {YYYYMMDD-HHMMSS} {sha256[..8]} {nonce8}){ext}"`.
pub fn conflict_copy_path(
    relative_path: &str,
    utc_timestamp: &str,
    sha256: &str,
    nonce8: &str,
) -> Result<String, EngineError> {
    validate_utc_timestamp(utc_timestamp)?;
    if !is_base64url_32(sha256) {
        return Err(EngineError::review_required());
    }
    validate_nonce8(nonce8)?;
    let (parent, name) = relative_path
        .rsplit_once('/')
        .ok_or_else(EngineError::review_required)?;
    if parent.is_empty() || name.is_empty() {
        return Err(EngineError::review_required());
    }

    let (stem, ext) = match name.rfind('.') {
        Some(idx) if idx > 0 => (&name[..idx], &name[idx..]),
        _ => (name, ""),
    };
    let suffix = format!(" (Kloda {utc_timestamp} {} {nonce8}){ext}", &sha256[..8]);
    if suffix.len() >= MAX_SEGMENT_BYTES {
        return Err(EngineError::review_required());
    }
    let limit = MAX_SEGMENT_BYTES - suffix.len();
    let mut short = String::new();
    for ch in stem.chars() {
        if short.len() + ch.len_utf8() > limit {
            break;
        }
        short.push(ch);
    }
    if short.is_empty() {
        return Err(EngineError::review_required());
    }
    Ok(format!("{parent}/{short}{suffix}"))
}
