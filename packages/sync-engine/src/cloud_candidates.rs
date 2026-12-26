//! Shared candidate resolution, job validation, and `PublishStage` helpers for `CloudPublishSession`.

use crate::protocol::{CloudPublishInput, Command};
use crate::publication::PublicationMachine;
use crate::types::{DestinationFamily, EngineError, UploadPhase, UploadRecord};
use crate::validation::{
    is_base64url_32, is_canonical_uuid, validate_bounded_text, validate_relative_path,
    validate_target_id,
};

pub(crate) fn validate_publish_input(cfg: &CloudPublishInput) -> Result<(), EngineError> {
    if cfg.family != DestinationFamily::CloudDav
        || !is_canonical_uuid(&cfg.source)
        || cfg.size < 0
        || !is_base64url_32(&cfg.sha256)
    {
        return Err(EngineError::invalid_request());
    }
    validate_target_id(cfg.family, &cfg.target)?;
    validate_bounded_text(&cfg.binding, 8192)?;
    validate_bounded_text(&cfg.reference, 8192)?;
    validate_relative_path(&cfg.relative_path, &cfg.source)?;
    validate_bounded_text(&cfg.revision, 8192)?;
    validate_bounded_text(&cfg.source_identity, 255)?;
    Ok(())
}

pub(crate) fn build_prepared_job(
    cfg: &CloudPublishInput,
    job_id: String,
    snapshot_id: String,
    sha256: String,
    size: i64,
) -> Result<UploadRecord, EngineError> {
    let job = UploadRecord {
        id: job_id,
        target: cfg.target.clone(),
        binding: cfg.binding.clone(),
        source: cfg.source.clone(),
        reference: cfg.reference.clone(),
        relative_path: cfg.relative_path.clone(),
        revision: cfg.revision.clone(),
        snapshot: snapshot_id,
        sha256,
        size,
        phase: UploadPhase::Prepared,
        issue: None,
        skipped: false,
        kind: Some(cfg.kind),
        source_identity: Some(cfg.source_identity.clone()),
    };
    job.validate(cfg.family)?;
    Ok(job)
}

pub(crate) enum CandidateDecision {
    Resume(UploadRecord),
    ReuseCompleted(UploadRecord),
    PrepareNew,
    PendingMismatch {
        job_id: String,
        record_issue: bool,
    },
    Fail {
        code: String,
        job_id: Option<String>,
    },
}

pub(crate) fn resolve_candidates(
    cfg: &CloudPublishInput,
    jobs: &[UploadRecord],
) -> Result<CandidateDecision, EngineError> {
    for j in jobs {
        j.validate(cfg.family)?;
    }
    let pending: Vec<_> = jobs
        .iter()
        .filter(|j| j.phase != UploadPhase::Completed && !j.skipped)
        .collect();
    if pending.len() > 1 {
        return Ok(CandidateDecision::Fail {
            code: "review_required".into(),
            job_id: None,
        });
    }
    if let Some(old) = pending.first() {
        let matches = old.binding == cfg.binding
            && old.source_identity.as_deref() == Some(cfg.source_identity.as_str())
            && old.relative_path == cfg.relative_path
            && old.sha256 == cfg.sha256
            && old.size == cfg.size;
        return Ok(if matches {
            CandidateDecision::Resume((*old).clone())
        } else {
            CandidateDecision::PendingMismatch {
                job_id: old.id.clone(),
                record_issue: old.issue.is_none(),
            }
        });
    }
    if let Some(same) = jobs.iter().find(|j| {
        j.relative_path == cfg.relative_path && j.sha256 == cfg.sha256 && j.size == cfg.size
    }) {
        if same.source_identity.as_deref() != Some(cfg.source_identity.as_str()) {
            return Ok(CandidateDecision::Fail {
                code: "source_identity_unknown".into(),
                job_id: Some(same.id.clone()),
            });
        }
        if same.skipped || same.phase != UploadPhase::Completed {
            return Ok(CandidateDecision::Fail {
                code: "review_required".into(),
                job_id: Some(same.id.clone()),
            });
        }
        return Ok(CandidateDecision::ReuseCompleted(same.clone()));
    }
    Ok(CandidateDecision::PrepareNew)
}

pub(crate) fn validate_loaded_job(
    family: DestinationFamily,
    job: Option<Box<UploadRecord>>,
    publication_path: Option<String>,
) -> Result<(UploadRecord, String), EngineError> {
    let loaded = job.map(|b| *b).ok_or_else(EngineError::outcome_unknown)?;
    loaded.validate(family)?;
    let dest = match publication_path {
        Some(p) => {
            validate_relative_path(&p, &loaded.source)?;
            p
        }
        None => loaded.relative_path.clone(),
    };
    Ok((loaded, dest))
}

pub(crate) enum PublishStage {
    CheckInitial,
    LoadCandidates,
    PrepareSnapshot,
    DiscardPreInsert {
        snapshot_id: String,
        fail_code: String,
    },
    CheckBeforeInsert,
    InsertJob,
    TrackRunJob(bool),
    CheckAfterReuseTrack,
    RecordReuseRevision,
    ValidateAfterTrack,
    CheckBeforeLock,
    AcquireLock,
    LoadJob,
    CheckAfterLoadJob,
    Publishing(Box<PublicationMachine>),
    ReleaseLockAfterPublish,
    ReleaseLockThenMaybeIssue {
        code: String,
        record_issue: bool,
    },
    CheckAfterPublish,
    DiscardPostComplete,
    RecordRevision,
    RecordIssueNoLock {
        job_id: String,
        issue_code: String,
        fail_code: String,
    },
}

pub(crate) fn command_for_stage(
    cfg: &CloudPublishInput,
    stage: &PublishStage,
    job: Option<&UploadRecord>,
) -> Command {
    let jid = || job.expect("job set").id.clone();
    match stage {
        PublishStage::CheckInitial
        | PublishStage::CheckBeforeInsert
        | PublishStage::CheckAfterReuseTrack
        | PublishStage::CheckBeforeLock
        | PublishStage::CheckAfterLoadJob
        | PublishStage::CheckAfterPublish => Command::CheckContext,
        PublishStage::LoadCandidates => Command::LoadCandidates {
            target: cfg.target.clone(),
            source: cfg.source.clone(),
            reference: cfg.reference.clone(),
        },
        PublishStage::PrepareSnapshot => Command::PrepareSnapshot,
        PublishStage::DiscardPreInsert { snapshot_id, .. } => Command::DiscardSnapshot {
            snapshot_id: snapshot_id.clone(),
        },
        PublishStage::InsertJob => Command::InsertJob {
            job: job.cloned().expect("job set"),
        },
        PublishStage::TrackRunJob(_) => Command::TrackRunJob { job_id: jid() },
        PublishStage::ValidateAfterTrack => Command::ValidateSource {
            job_id: Some(jid()),
        },
        PublishStage::AcquireLock => Command::AcquireJobLock { job_id: jid() },
        PublishStage::LoadJob => Command::LoadJob { job_id: jid() },
        PublishStage::Publishing(m) => m.current_command(),
        PublishStage::ReleaseLockAfterPublish | PublishStage::ReleaseLockThenMaybeIssue { .. } => {
            Command::ReleaseJobLock { job_id: jid() }
        }
        PublishStage::DiscardPostComplete => Command::DiscardSnapshot {
            snapshot_id: job.expect("job set").snapshot.clone(),
        },
        PublishStage::RecordRevision | PublishStage::RecordReuseRevision => {
            Command::RecordCompletedRevision {
                job: job.cloned().expect("job set"),
                revision: cfg.revision.clone(),
            }
        }
        PublishStage::RecordIssueNoLock {
            job_id, issue_code, ..
        } => Command::RecordIssue {
            job_id: job_id.clone(),
            code: issue_code.clone(),
            skipped: false,
        },
    }
}
