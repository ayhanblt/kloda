//! Pure Sans-IO Step/Command backup state machine (ADR0030).
//!
//! Contains zero OS/network/disk/SQLite I/O, zero threads, zero callbacks,
//! and zero credential custody.

#[cfg(feature = "android-jni")]
pub mod android_jni;
mod cloud_candidates;
pub mod cloud_execute;
pub mod cloud_review;
pub mod cloud_session;
pub mod engine;
pub mod eval;
pub mod ffi;
pub mod lan_session;
pub mod paths;
pub mod plan;
mod plan_types;
pub mod protocol;
pub mod publication;
pub mod run;
pub mod scheduler;
pub mod types;
pub mod validation;

pub use engine::EngineSession;
pub use paths::{conflict_copy_path, temporary_path};
pub use plan::{
    DestinationPlanInput, ScheduleAdvance, SettlePlansOutput, SettledDestination, SyncPlan,
    defer_plan, finish_plan, settle_plans,
};
pub use protocol::{
    BatchSchedulerConfig, CloudExecuteInput, CloudPublishInput, CloudReviewInput, Command,
    EngineStep, EvalRequest, EvalResponse, FinishedResult, LanPriorState, LanPublishInput, Outcome,
    OutcomeEnvelope, RemoteVerifyStatus, SessionConfig,
};
pub use run::{
    ACCESS_RETRY_DELAY_MS, MAX_ATTEMPTS, MAX_OS_ATTEMPTS, OS_RETRY_DELAY_MS, RetryEvaluation,
    RunPhase, SyncRun,
};
pub use scheduler::{BatchScheduler, HEAVY_THRESHOLD_BYTES, PoolSummary, WorkTicket};
pub use types::{
    ClockSample, DestinationFamily, EngineError, ErrorClassification, RemoteState, ReviewAction,
    UploadKind, UploadPhase, UploadRecord, classify_error, evaluate_backup_since,
    should_write_recovery_catalog,
};
