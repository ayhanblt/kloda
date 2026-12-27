//! Boot-clock-aware `SyncRun` retry state machine matching Android & iOS SQLite contracts.

use crate::types::{ClockSample, DestinationFamily, EngineError, classify_error};
use crate::validation::{
    is_canonical_uuid, validate_bounded_text, validate_optional_bounded_text, validate_target_id,
};
use serde::{Deserialize, Serialize};

pub const MAX_ATTEMPTS: u8 = 5;
pub const MAX_OS_ATTEMPTS: u8 = 5;
pub const ACCESS_RETRY_DELAY_MS: i64 = 60_000;
pub const OS_RETRY_DELAY_MS: i64 = 300_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RunPhase {
    Running,
    Waiting,
    Paused,
    Finished,
    NeedsAttention,
    Exhausted,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct SyncRun {
    pub id: String,
    pub family: DestinationFamily,
    pub target: String,
    pub binding: String,
    pub automatic: bool,
    pub occurrence_ms: i64,
    pub phase: RunPhase,
    pub attempts: u8,
    pub os_attempts: u8,
    pub error: Option<String>,
    pub retry_at_ms: Option<i64>,
    pub retry_uptime_ms: Option<i64>,
    pub boot_id: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum RetryEvaluation {
    NotWaiting,
    NotDue { remaining_ms: i64 },
    Rearmed { run: SyncRun },
    Ready { run: SyncRun },
}

impl SyncRun {
    pub fn retry_delay_ms(family: DestinationFamily, code: Option<&str>) -> Option<i64> {
        let code = code?;
        let class = classify_error(family, code);
        if class.is_access_retryable {
            Some(ACCESS_RETRY_DELAY_MS)
        } else if class.is_os_retryable {
            Some(OS_RETRY_DELAY_MS)
        } else {
            None
        }
    }

    pub fn validate(&self) -> Result<(), EngineError> {
        let id_ok = match self.family {
            DestinationFamily::PcDesktop => validate_bounded_text(&self.id, 255).is_ok(),
            _ => is_canonical_uuid(&self.id),
        };
        if !id_ok || self.occurrence_ms < 0 {
            return Err(EngineError::outcome_unknown());
        }
        validate_target_id(self.family, &self.target)?;
        validate_bounded_text(&self.binding, 4096)?;
        validate_optional_bounded_text(self.error.as_deref(), 128)?;

        let min_attempts = if self.family == DestinationFamily::PcDesktop {
            0
        } else {
            1
        };
        if self.attempts < min_attempts
            || self.attempts > MAX_ATTEMPTS
            || !(1..=MAX_OS_ATTEMPTS).contains(&self.os_attempts)
        {
            return Err(EngineError::outcome_unknown());
        }

        if self.phase == RunPhase::Waiting {
            let (Some(retry_at), Some(retry_up), Some(boot)) = (
                self.retry_at_ms,
                self.retry_uptime_ms,
                self.boot_id.as_deref(),
            ) else {
                return Err(EngineError::outcome_unknown());
            };
            if retry_at < 0
                || retry_up < 0
                || validate_bounded_text(boot, 255).is_err()
                || Self::retry_delay_ms(self.family, self.error.as_deref()).is_none()
            {
                return Err(EngineError::outcome_unknown());
            }
        } else if self.retry_at_ms.is_some()
            || self.retry_uptime_ms.is_some()
            || self.boot_id.is_some()
        {
            return Err(EngineError::outcome_unknown());
        }
        Ok(())
    }

    pub fn fail(&self, code: &str, clock: &ClockSample) -> Result<Self, EngineError> {
        self.validate()?;
        validate_bounded_text(code, 128)?;
        let phase_ok = matches!(self.phase, RunPhase::Running | RunPhase::Waiting)
            || (self.family == DestinationFamily::PcDesktop
                && self.phase == RunPhase::Paused
                && code == "settings_changed");
        if !phase_ok || clock.now_ms < 0 || clock.uptime_ms < 0 {
            return Err(EngineError::outcome_unknown());
        }
        let class = classify_error(self.family, code);
        let mut next = self.clone();
        next.error = Some(code.to_string());
        next.retry_at_ms = None;
        next.retry_uptime_ms = None;
        next.boot_id = None;

        if class.is_pause {
            next.phase = RunPhase::Paused;
            next.validate()?;
            return Ok(next);
        }
        let Some(delay) = Self::retry_delay_ms(self.family, Some(code)) else {
            next.phase = if self.family == DestinationFamily::PcDesktop {
                RunPhase::Exhausted
            } else {
                RunPhase::NeedsAttention
            };
            next.validate()?;
            return Ok(next);
        };
        let used = if class.is_access_retryable {
            self.attempts
        } else {
            self.os_attempts
        };
        let limit = if class.is_access_retryable {
            MAX_ATTEMPTS
        } else {
            MAX_OS_ATTEMPTS
        };
        if used >= limit {
            next.phase = RunPhase::Exhausted;
            next.validate()?;
            return Ok(next);
        }
        let Some(boot) = clock.boot_id.as_deref().filter(|b| !b.is_empty()) else {
            next.phase = RunPhase::Exhausted;
            next.error = Some("retry_clock_unavailable".to_string());
            next.validate()?;
            return Ok(next);
        };
        let wall = clock
            .now_ms
            .checked_add(delay)
            .ok_or_else(EngineError::retry_clock_unavailable)?;
        let uptime = clock
            .uptime_ms
            .checked_add(delay)
            .ok_or_else(EngineError::retry_clock_unavailable)?;
        next.phase = RunPhase::Waiting;
        next.retry_at_ms = Some(wall);
        next.retry_uptime_ms = Some(uptime);
        next.boot_id = Some(boot.to_string());
        next.validate()?;
        Ok(next)
    }

    pub fn evaluate_retry(&self, clock: &ClockSample) -> Result<RetryEvaluation, EngineError> {
        self.validate()?;
        if clock.now_ms < 0 || clock.uptime_ms < 0 {
            return Err(EngineError::retry_clock_unavailable());
        }
        if self.phase != RunPhase::Waiting {
            return Ok(RetryEvaluation::NotWaiting);
        }
        let err = self
            .error
            .as_deref()
            .ok_or_else(EngineError::outcome_unknown)?;
        let delay = Self::retry_delay_ms(self.family, Some(err))
            .ok_or_else(EngineError::outcome_unknown)?;
        let retry_uptime = self
            .retry_uptime_ms
            .ok_or_else(EngineError::outcome_unknown)?;
        let rebooted = self.boot_id.as_deref() != clock.boot_id.as_deref();
        let rolled_back = retry_uptime < delay || clock.uptime_ms < retry_uptime - delay;
        if rebooted || rolled_back {
            let rearmed = self.fail(err, clock)?;
            return Ok(RetryEvaluation::Rearmed { run: rearmed });
        }
        if clock.uptime_ms < retry_uptime {
            return Ok(RetryEvaluation::NotDue {
                remaining_ms: retry_uptime - clock.uptime_ms,
            });
        }
        let class = classify_error(self.family, err);
        let (used, limit) = if class.is_access_retryable {
            (self.attempts, MAX_ATTEMPTS)
        } else {
            (self.os_attempts, MAX_OS_ATTEMPTS)
        };
        let mut next = self.clone();
        if used >= limit {
            next.phase = RunPhase::Exhausted;
            next.retry_at_ms = None;
            next.retry_uptime_ms = None;
            next.boot_id = None;
            next.validate()?;
            return Ok(RetryEvaluation::Rearmed { run: next });
        }
        if class.is_access_retryable {
            next.attempts += 1;
        } else {
            next.os_attempts += 1;
        }
        next.phase = RunPhase::Running;
        next.error = None;
        next.retry_at_ms = None;
        next.retry_uptime_ms = None;
        next.boot_id = None;
        next.validate()?;
        Ok(RetryEvaluation::Ready { run: next })
    }

    pub fn finish(&self, counts_match: bool, clock: &ClockSample) -> Result<Self, EngineError> {
        self.validate()?;
        if clock.now_ms < 0 || clock.uptime_ms < 0 {
            return Err(EngineError::retry_clock_unavailable());
        }
        if !counts_match {
            return self.fail("review_required", clock);
        }
        if self.phase != RunPhase::Running {
            return Err(EngineError::outcome_unknown());
        }
        let mut next = self.clone();
        next.phase = RunPhase::Finished;
        next.error = None;
        next.retry_at_ms = None;
        next.retry_uptime_ms = None;
        next.boot_id = None;
        next.validate()?;
        Ok(next)
    }

    pub fn resume_from_user_pause(&self) -> Result<Self, EngineError> {
        self.validate()?;
        let allowed = match self.family {
            DestinationFamily::PcDesktop => {
                self.phase == RunPhase::Paused && self.error.as_deref() != Some("settings_changed")
            }
            _ => self.phase == RunPhase::Paused && self.error.as_deref() == Some("user_pause"),
        };
        if !allowed {
            return Err(EngineError::new("paused"));
        }
        let mut next = self.clone();
        next.phase = RunPhase::Running;
        next.error = None;
        next.retry_at_ms = None;
        next.retry_uptime_ms = None;
        next.boot_id = None;
        next.validate()?;
        Ok(next)
    }
}
