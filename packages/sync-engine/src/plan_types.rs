//! Core `SyncPlan` and `ScheduleAdvance` types for multi-destination planning.

use crate::run::SyncRun;
use crate::types::{DestinationFamily, EngineError};
use crate::validation::{is_canonical_uuid, validate_bounded_text, validate_target_id};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SyncPlan {
    pub target: String,
    pub binding: String,
    pub occurrence_ms: i64,
    pub due_ms: i64,
    pub run_id: Option<String>,
}

impl SyncPlan {
    pub fn validate(&self, family: DestinationFamily) -> Result<(), EngineError> {
        validate_target_id(family, &self.target)?;
        validate_bounded_text(&self.binding, 4096)?;
        if self.occurrence_ms < 0 || self.due_ms < 0 {
            return Err(EngineError::outcome_unknown());
        }
        if let Some(run_id) = self.run_id.as_deref() {
            let ok = match family {
                DestinationFamily::PcDesktop => validate_bounded_text(run_id, 255).is_ok(),
                _ => is_canonical_uuid(run_id),
            };
            if !ok {
                return Err(EngineError::outcome_unknown());
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum ScheduleAdvance {
    Live {
        min_period_ms: i64,
    },
    Scheduled {
        next_from_now_ms: i64,
        next_after_occurrence_ms: Option<i64>,
    },
}

impl ScheduleAdvance {
    pub fn initial_due(&self, now_ms: i64) -> Result<i64, EngineError> {
        if now_ms < 0 {
            return Err(EngineError::retry_clock_unavailable());
        }
        match self {
            Self::Live { min_period_ms } => {
                if *min_period_ms < 1 {
                    return Err(EngineError::invalid_request());
                }
                Ok(now_ms)
            }
            Self::Scheduled {
                next_from_now_ms, ..
            } => {
                if *next_from_now_ms < 0 {
                    return Err(EngineError::retry_clock_unavailable());
                }
                Ok(*next_from_now_ms)
            }
        }
    }

    pub fn next_after(&self, now_ms: i64, occurrence_ms: i64) -> Result<i64, EngineError> {
        if now_ms < 0 || occurrence_ms < 0 {
            return Err(EngineError::retry_clock_unavailable());
        }
        match self {
            Self::Live { min_period_ms } => {
                if *min_period_ms < 1 {
                    return Err(EngineError::invalid_request());
                }
                now_ms
                    .max(occurrence_ms)
                    .checked_add(*min_period_ms)
                    .ok_or_else(EngineError::retry_clock_unavailable)
            }
            Self::Scheduled {
                next_from_now_ms,
                next_after_occurrence_ms,
            } => {
                let due = next_after_occurrence_ms.unwrap_or(*next_from_now_ms);
                if due < 0 {
                    return Err(EngineError::retry_clock_unavailable());
                }
                Ok(due)
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct DestinationPlanInput {
    pub family: DestinationFamily,
    pub target: String,
    pub binding: String,
    pub existing_plan: Option<SyncPlan>,
    pub existing_run: Option<SyncRun>,
    pub is_active_lease: bool,
    pub schedule: ScheduleAdvance,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettledDestination {
    pub target: String,
    pub plan_to_save: Option<SyncPlan>,
    pub expected_plan: Option<SyncPlan>,
    pub run_to_save: Option<SyncRun>,
    pub effective_plan: Option<SyncPlan>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SettlePlansOutput {
    pub destinations: Vec<SettledDestination>,
    pub selected_target: Option<String>,
    pub selected_plan: Option<SyncPlan>,
}
