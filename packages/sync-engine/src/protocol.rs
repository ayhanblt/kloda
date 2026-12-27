//! Strict Sans-IO `Step/Command` and `Outcome` wire contracts (ADR0030).

use crate::scheduler::{PoolSummary, WorkTicket};
use crate::types::{
    DestinationFamily, RemoteState, ReviewAction, UploadKind, UploadPhase, UploadRecord,
};
use serde::{Deserialize, Serialize};

pub use crate::eval::{EvalRequest, EvalResponse, EvalValue, eval_request};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloudPublishInput {
    pub family: DestinationFamily,
    pub target: String,
    pub binding: String,
    pub source: String,
    pub reference: String,
    pub relative_path: String,
    pub revision: String,
    pub sha256: String,
    pub size: i64,
    pub source_identity: String,
    pub kind: UploadKind,
    pub freshly_prepared: bool,
    pub reliable_revision: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloudExecuteInput {
    pub family: DestinationFamily,
    pub job_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloudReviewInput {
    pub family: DestinationFamily,
    pub job_id: String,
    pub action: ReviewAction,
    #[serde(default)]
    pub utc_timestamp: Option<String>,
    #[serde(default)]
    pub nonce8: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LanPublishInput {
    pub family: DestinationFamily,
    pub job_id: String,
    pub target: String,
    pub binding: String,
    pub reuse_known: bool,
    pub already_inserted: bool,
    pub allow_pre_ack_retry: bool,
    pub has_open_session: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct BatchSchedulerConfig {
    pub family: DestinationFamily,
    pub max_concurrency: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "session", rename_all = "snake_case", deny_unknown_fields)]
pub enum SessionConfig {
    CloudPublish(CloudPublishInput),
    CloudExecute(CloudExecuteInput),
    CloudReview(CloudReviewInput),
    LanSessionPublish(LanPublishInput),
    BatchScheduler(BatchSchedulerConfig),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum EngineStep {
    Command {
        command_id: u64,
        command: Box<Command>,
    },
    Finished {
        result: FinishedResult,
    },
    Failed {
        code: String,
        job_id: Option<String>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum FinishedResult {
    Published {
        job: Box<UploadRecord>,
        reused_existing: bool,
    },
    Executed {
        executed: bool,
        job_id: String,
    },
    Reviewed {
        executed: bool,
        skipped: bool,
        job_id: String,
    },
    LanPublished {
        job_id: String,
        reused_known: bool,
        retried_once: bool,
    },
    BatchResult(PoolSummary),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Command {
    CheckContext,
    LoadCandidates {
        target: String,
        source: String,
        reference: String,
    },
    PrepareSnapshot,
    DiscardSnapshot {
        snapshot_id: String,
    },
    InsertJob {
        job: UploadRecord,
    },
    TrackRunJob {
        job_id: String,
    },
    ValidateSource {
        job_id: Option<String>,
    },
    ValidateReviewSource {
        job: UploadRecord,
    },
    AcquireJobLock {
        job_id: String,
    },
    ReleaseJobLock {
        job_id: String,
    },
    LoadJob {
        job_id: String,
    },
    InspectRemote {
        path: String,
        job: UploadRecord,
    },
    UploadTemp {
        temp_path: String,
        job: UploadRecord,
    },
    AdvanceJobPhase {
        job_id: String,
        from: UploadPhase,
        to: UploadPhase,
    },
    MoveNoOverwrite {
        temp_path: String,
        destination_path: String,
    },
    ChoosePublicationPath {
        job_id: String,
        path: String,
    },
    ClearJobIssue {
        job_id: String,
    },
    RecordIssue {
        job_id: String,
        code: String,
        skipped: bool,
    },
    CompleteJob {
        job: UploadRecord,
    },
    RecordCompletedRevision {
        job: UploadRecord,
        revision: String,
    },
    CheckLanPriorState {
        job_id: String,
    },
    VerifyRemoteCompleted {
        job_id: String,
    },
    RecordLanVerification {
        job_id: String,
        mismatch: bool,
    },
    InsertLanJob {
        job_id: String,
    },
    OpenLanSession {
        job_id: String,
    },
    CloseLanSession,
    ExecuteLanTransfer {
        job_id: String,
    },
    CompleteLanJob {
        job_id: String,
    },
    MarkLanIssue {
        job_id: String,
        native_code: i32,
    },
    DispatchBatch {
        item_ids: Vec<String>,
    },
    AwaitBatchEvent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum LanPriorState {
    None,
    KnownCompleted { job_id: String },
    Unresolved { job_id: String },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RemoteVerifyStatus {
    Verified,
    HashMismatch,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OutcomeEnvelope {
    pub command_id: u64,
    pub outcome: Outcome,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
pub enum Outcome {
    Ok,
    Failed {
        code: String,
    },
    Candidates {
        jobs: Vec<UploadRecord>,
    },
    PreparedSnapshot {
        job_id: String,
        snapshot_id: String,
        sha256: String,
        size: i64,
    },
    JobLoaded {
        job: Option<Box<UploadRecord>>,
        publication_path: Option<String>,
    },
    RemoteInspected {
        state: RemoteState,
    },
    LanPrior {
        state: LanPriorState,
    },
    RemoteVerified {
        status: RemoteVerifyStatus,
    },
    LanTransferred,
    LanTransferFailed {
        native_code: i32,
        had_wire_ack: bool,
    },
    BatchDispatched,
    BatchEnqueue {
        tickets: Vec<WorkTicket>,
    },
    BatchItemDone {
        item_id: String,
        error_code: Option<String>,
    },
    BatchEndOfInput,
}
