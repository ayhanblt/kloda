//! Stateless single-shot `eval` request/response types and dispatcher (ADR0030).

use crate::paths::{conflict_copy_path, temporary_path};
use crate::plan::{
    DestinationPlanInput, ScheduleAdvance, SettlePlansOutput, SyncPlan, defer_plan, finish_plan,
    settle_plans,
};
use crate::run::{RetryEvaluation, SyncRun};
use crate::types::{
    ClockSample, DestinationFamily, EngineError, ErrorClassification, UploadRecord, classify_error,
    evaluate_backup_since, should_write_recovery_catalog,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum EvalRequest {
    ValidateUpload {
        family: DestinationFamily,
        job: UploadRecord,
    },
    TemporaryPath {
        relative_path: String,
        job_id: String,
    },
    ConflictCopyPath {
        relative_path: String,
        utc_timestamp: String,
        sha256: String,
        nonce8: String,
    },
    ClassifyError {
        family: DestinationFamily,
        code: String,
    },
    RunFail {
        run: SyncRun,
        code: String,
        clock: ClockSample,
    },
    RunEvaluateRetry {
        run: SyncRun,
        clock: ClockSample,
    },
    RunFinish {
        run: SyncRun,
        counts_match: bool,
        clock: ClockSample,
    },
    RunResumeUserPause {
        run: SyncRun,
    },
    SettlePlans {
        inputs: Vec<DestinationPlanInput>,
        clock: ClockSample,
        clock_changed: bool,
    },
    FinishPlan {
        plan: SyncPlan,
        result_run: SyncRun,
        clock: ClockSample,
        schedule: ScheduleAdvance,
    },
    DeferPlan {
        plan: SyncPlan,
        now_ms: i64,
        defer_ms: i64,
    },
    ShouldWriteRecoveryCatalog {
        outcome_error: Option<String>,
        has_catalog_keys: bool,
    },
    EvaluateBackupSince {
        item_timestamp_ms: Option<i64>,
        since_ms: Option<i64>,
        is_explicit_rebackup_or_review: bool,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct EvalResponse {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<EvalValue>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl EvalResponse {
    pub fn ok(value: EvalValue) -> Self {
        Self {
            ok: true,
            value: Some(value),
            error: None,
        }
    }

    pub fn err(error: String) -> Self {
        Self {
            ok: false,
            value: None,
            error: Some(error),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum EvalValue {
    Bool(bool),
    Text(String),
    Classification(ErrorClassification),
    Run(Box<SyncRun>),
    Retry(Box<RetryEvaluation>),
    Settled(Box<SettlePlansOutput>),
    Plan(Box<SyncPlan>),
    Unit(()),
}

pub fn eval_request(req: EvalRequest) -> EvalResponse {
    let result: Result<EvalValue, EngineError> = match req {
        EvalRequest::ValidateUpload { family, job } => {
            job.validate(family).map(|()| EvalValue::Unit(()))
        }
        EvalRequest::TemporaryPath {
            relative_path,
            job_id,
        } => temporary_path(&relative_path, &job_id).map(EvalValue::Text),
        EvalRequest::ConflictCopyPath {
            relative_path,
            utc_timestamp,
            sha256,
            nonce8,
        } => conflict_copy_path(&relative_path, &utc_timestamp, &sha256, &nonce8)
            .map(EvalValue::Text),
        EvalRequest::ClassifyError { family, code } => {
            Ok(EvalValue::Classification(classify_error(family, &code)))
        }
        EvalRequest::RunFail { run, code, clock } => {
            run.fail(&code, &clock).map(|r| EvalValue::Run(Box::new(r)))
        }
        EvalRequest::RunEvaluateRetry { run, clock } => run
            .evaluate_retry(&clock)
            .map(|r| EvalValue::Retry(Box::new(r))),
        EvalRequest::RunFinish {
            run,
            counts_match,
            clock,
        } => run
            .finish(counts_match, &clock)
            .map(|r| EvalValue::Run(Box::new(r))),
        EvalRequest::RunResumeUserPause { run } => run
            .resume_from_user_pause()
            .map(|r| EvalValue::Run(Box::new(r))),
        EvalRequest::SettlePlans {
            inputs,
            clock,
            clock_changed,
        } => settle_plans(&inputs, &clock, clock_changed).map(|s| EvalValue::Settled(Box::new(s))),
        EvalRequest::FinishPlan {
            plan,
            result_run,
            clock,
            schedule,
        } => {
            finish_plan(&plan, &result_run, &clock, &schedule).map(|p| EvalValue::Plan(Box::new(p)))
        }
        EvalRequest::DeferPlan {
            plan,
            now_ms,
            defer_ms,
        } => defer_plan(&plan, now_ms, defer_ms).map(|p| EvalValue::Plan(Box::new(p))),
        EvalRequest::ShouldWriteRecoveryCatalog {
            outcome_error,
            has_catalog_keys,
        } => Ok(EvalValue::Bool(should_write_recovery_catalog(
            outcome_error.as_deref(),
            has_catalog_keys,
        ))),
        EvalRequest::EvaluateBackupSince {
            item_timestamp_ms,
            since_ms,
            is_explicit_rebackup_or_review,
        } => Ok(EvalValue::Bool(evaluate_backup_since(
            item_timestamp_ms,
            since_ms,
            is_explicit_rebackup_or_review,
        ))),
    };
    match result {
        Ok(value) => EvalResponse::ok(value),
        Err(err) => EvalResponse::err(err.code),
    }
}
