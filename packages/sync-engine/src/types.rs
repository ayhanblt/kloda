//! Core domain types, error classification, recovery catalog and backupSince policies.

use crate::validation::{
    is_base64url_32, is_canonical_uuid, is_valid_snapshot_id, validate_bounded_text,
    validate_optional_bounded_text, validate_relative_path, validate_target_id,
};
use serde::{Deserialize, Serialize};
use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DestinationFamily {
    CloudDav,
    LanSftp,
    LanSmb,
    LanFtps,
    PcDesktop,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UploadKind {
    File,
    PhotoResource,
    PhotoManifest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UploadPhase {
    Prepared,
    Uploaded,
    Moving,
    Moved,
    Conflict,
    Completed,
}

impl UploadPhase {
    /// Mirrors SQLite `immutable_webdav_upload` trigger transition matrix.
    pub fn can_transition_to(self, next: Self) -> bool {
        matches!(
            (self, next),
            (Self::Prepared, Self::Uploaded)
                | (Self::Uploaded, Self::Moving | Self::Conflict)
                | (Self::Moving, Self::Moved | Self::Conflict)
                | (Self::Moved, Self::Completed)
        )
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct UploadRecord {
    pub id: String,
    pub target: String,
    pub binding: String,
    pub source: String,
    pub reference: String,
    pub relative_path: String,
    pub revision: String,
    pub snapshot: String,
    pub sha256: String,
    pub size: i64,
    pub phase: UploadPhase,
    pub issue: Option<String>,
    pub skipped: bool,
    pub kind: Option<UploadKind>,
    pub source_identity: Option<String>,
}

impl UploadRecord {
    pub fn validate(&self, family: DestinationFamily) -> Result<(), EngineError> {
        if !is_canonical_uuid(&self.id) || !is_canonical_uuid(&self.source) || self.size < 0 {
            return Err(EngineError::outcome_unknown());
        }
        validate_target_id(family, &self.target)?;
        validate_bounded_text(&self.binding, 8192)?;
        validate_bounded_text(&self.reference, 8192)?;
        validate_bounded_text(&self.revision, 8192)?;
        validate_relative_path(&self.relative_path, &self.source)?;
        if !is_valid_snapshot_id(&self.snapshot) || !is_base64url_32(&self.sha256) {
            return Err(EngineError::outcome_unknown());
        }
        if let Some(issue) = self.issue.as_deref()
            && (issue.len() > 128 || issue.bytes().any(|b| b == 0))
        {
            return Err(EngineError::outcome_unknown());
        }
        validate_optional_bounded_text(self.source_identity.as_deref(), 255)?;
        if self.skipped && self.phase == UploadPhase::Completed {
            return Err(EngineError::outcome_unknown());
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteState {
    Missing,
    Match,
    Mismatch,
    Unknown,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReviewAction {
    Recheck,
    KeepBoth,
    Skip,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ClockSample {
    pub now_ms: i64,
    pub uptime_ms: i64,
    pub boot_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EngineError {
    pub code: String,
}

impl EngineError {
    pub fn new(code: impl Into<String>) -> Self {
        Self { code: code.into() }
    }
    pub fn outcome_unknown() -> Self {
        Self::new("outcome_unknown")
    }
    pub fn invalid_request() -> Self {
        Self::new("invalid_request")
    }
    pub fn review_required() -> Self {
        Self::new("review_required")
    }
    pub fn conflict() -> Self {
        Self::new("conflict")
    }
    pub fn settings_changed() -> Self {
        Self::new("settings_changed")
    }
    pub fn retry_clock_unavailable() -> Self {
        Self::new("retry_clock_unavailable")
    }
    pub fn source_changed() -> Self {
        Self::new("source_changed")
    }
    pub fn source_identity_unknown() -> Self {
        Self::new("source_identity_unknown")
    }
    pub fn backup_busy() -> Self {
        Self::new("backup_busy")
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.code)
    }
}

impl std::error::Error for EngineError {}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ErrorClassification {
    pub is_access_retryable: bool,
    pub is_os_retryable: bool,
    pub is_pause: bool,
    pub is_fatal_in_pool: bool,
    pub records_job_issue: bool,
}

pub fn classify_error(family: DestinationFamily, code: &str) -> ErrorClassification {
    let is_access_retryable = match family {
        DestinationFamily::CloudDav => code == "connection_unavailable",
        DestinationFamily::LanSftp | DestinationFamily::LanSmb | DestinationFamily::LanFtps => {
            code == "lan_unavailable"
        }
        DestinationFamily::PcDesktop => {
            matches!(
                code,
                "connection_closed" | "lan_unavailable" | "remote_unavailable"
            )
        }
    };
    let is_os_retryable = match family {
        DestinationFamily::PcDesktop => code == "os_interrupted",
        _ => matches!(code, "os_interrupted" | "credential_locked"),
    };
    let is_pause = match family {
        DestinationFamily::PcDesktop => matches!(
            code,
            "cancelled" | "settings_changed" | "user_pause" | "target_pause" | "paused"
        ),
        _ => matches!(
            code,
            "cancelled" | "settings_changed" | "user_pause" | "target_pause"
        ),
    };
    let is_fatal_in_pool = is_access_retryable
        || matches!(
            code,
            "cancelled" | "settings_changed" | "storage_failure" | "local_storage_full"
        );
    let records_job_issue = match family {
        DestinationFamily::PcDesktop => matches!(
            code,
            "source_changed"
                | "source_permission_lost"
                | "snapshot_unavailable"
                | "denied"
                | "revoked"
                | "hash_mismatch"
                | "backup_scope_changed"
                | "backup_path_rejected"
                | "invalid_request"
                | "conflict"
                | "not_found"
        ),
        _ => !matches!(
            code,
            "connection_unavailable"
                | "lan_unavailable"
                | "cancelled"
                | "settings_changed"
                | "storage_failure"
        ),
    };
    ErrorClassification {
        is_access_retryable,
        is_os_retryable,
        is_pause,
        is_fatal_in_pool,
        records_job_issue,
    }
}

/// ADR0029 29/2: catalog what completed when run has no error or only `review_required`.
pub fn should_write_recovery_catalog(outcome_error: Option<&str>, has_catalog_keys: bool) -> bool {
    has_catalog_keys && matches!(outcome_error, None | Some("review_required"))
}

/// `backupSince` filter policy:
/// - Explicit `rebackup`/`review` flows are never filtered.
/// - Items with missing (`None`) or non-positive (`<= 0`) timestamps are never silently dropped.
pub fn evaluate_backup_since(
    item_timestamp_ms: Option<i64>,
    since_ms: Option<i64>,
    is_explicit_rebackup_or_review: bool,
) -> bool {
    if is_explicit_rebackup_or_review {
        return true;
    }
    let Some(since) = since_ms else {
        return true;
    };
    let Some(ts) = item_timestamp_ms else {
        return true;
    };
    if ts <= 0 {
        return true;
    }
    ts >= since
}
