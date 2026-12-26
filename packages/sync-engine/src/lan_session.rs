//! LAN (SFTP / SMB / FTPS) session-reuse publish state machine.
//!
//! Enforces single pre-ACK retry fence: reopen & retry AT MOST once, and ONLY
//! when `allow_pre_ack_retry && !retried_once && !had_wire_ack && native_code == 8`.

use crate::cloud_session::SessionTick;
use crate::protocol::{
    Command, FinishedResult, LanPriorState, LanPublishInput, Outcome, RemoteVerifyStatus,
};
use crate::types::{DestinationFamily, EngineError};
use crate::validation::{is_canonical_uuid, validate_bounded_text, validate_target_id};

enum LanStage {
    CheckInitial,
    CheckPrior,
    VerifyRemote { prior_job_id: String },
    ValidateAfterVerify { prior_job_id: String },
    CheckAfterVerify { prior_job_id: String },
    RecordVerified { prior_job_id: String },
    RecordMismatch { prior_job_id: String },
    InsertJob,
    OpenSession,
    ExecuteTransfer,
    CloseForRetry,
    ReopenForRetry,
    CompleteJob,
    MarkIssue { native_code: i32, fail_code: String },
}

pub struct LanPublishSession {
    cfg: LanPublishInput,
    stage: LanStage,
    has_open_session: bool,
    retried_once: bool,
}

impl LanPublishSession {
    pub fn new(cfg: LanPublishInput) -> Result<Self, EngineError> {
        if !matches!(
            cfg.family,
            DestinationFamily::LanSftp | DestinationFamily::LanSmb | DestinationFamily::LanFtps
        ) || !is_canonical_uuid(&cfg.job_id)
        {
            return Err(EngineError::invalid_request());
        }
        validate_target_id(cfg.family, &cfg.target)?;
        validate_bounded_text(&cfg.binding, 4096)?;
        let has_open_session = cfg.has_open_session;
        Ok(Self {
            cfg,
            stage: LanStage::CheckInitial,
            has_open_session,
            retried_once: false,
        })
    }

    pub fn current_command(&self) -> Command {
        match &self.stage {
            LanStage::CheckInitial | LanStage::CheckAfterVerify { .. } => Command::CheckContext,
            LanStage::CheckPrior => Command::CheckLanPriorState {
                job_id: self.cfg.job_id.clone(),
            },
            LanStage::VerifyRemote { prior_job_id } => Command::VerifyRemoteCompleted {
                job_id: prior_job_id.clone(),
            },
            LanStage::ValidateAfterVerify { prior_job_id } => Command::ValidateSource {
                job_id: Some(prior_job_id.clone()),
            },
            LanStage::RecordVerified { prior_job_id } => Command::RecordLanVerification {
                job_id: prior_job_id.clone(),
                mismatch: false,
            },
            LanStage::RecordMismatch { prior_job_id } => Command::RecordLanVerification {
                job_id: prior_job_id.clone(),
                mismatch: true,
            },
            LanStage::InsertJob => Command::InsertLanJob {
                job_id: self.cfg.job_id.clone(),
            },
            LanStage::OpenSession | LanStage::ReopenForRetry => Command::OpenLanSession {
                job_id: self.cfg.job_id.clone(),
            },
            LanStage::ExecuteTransfer => Command::ExecuteLanTransfer {
                job_id: self.cfg.job_id.clone(),
            },
            LanStage::CloseForRetry => Command::CloseLanSession,
            LanStage::CompleteJob => Command::CompleteLanJob {
                job_id: self.cfg.job_id.clone(),
            },
            LanStage::MarkIssue { native_code, .. } => Command::MarkLanIssue {
                job_id: self.cfg.job_id.clone(),
                native_code: *native_code,
            },
        }
    }

    fn next_after_insert(&mut self) {
        self.stage = if self.has_open_session {
            LanStage::ExecuteTransfer
        } else {
            LanStage::OpenSession
        };
    }

    pub fn apply(&mut self, outcome: Outcome) -> Result<SessionTick, EngineError> {
        match (&self.stage, outcome) {
            (LanStage::CheckInitial, Outcome::Ok) => {
                if self.cfg.reuse_known {
                    self.stage = LanStage::CheckPrior;
                } else if self.cfg.already_inserted {
                    self.next_after_insert();
                } else {
                    self.stage = LanStage::InsertJob;
                }
            }
            (LanStage::CheckPrior, Outcome::LanPrior { state }) => match state {
                LanPriorState::KnownCompleted { job_id } => {
                    if !is_canonical_uuid(&job_id) {
                        return Err(EngineError::outcome_unknown());
                    }
                    self.stage = LanStage::VerifyRemote {
                        prior_job_id: job_id,
                    };
                }
                LanPriorState::Unresolved { job_id } => {
                    if !is_canonical_uuid(&job_id) {
                        return Err(EngineError::outcome_unknown());
                    }
                    return Ok(SessionTick::Fail {
                        code: "review_required".into(),
                        job_id: Some(job_id),
                    });
                }
                LanPriorState::None => {
                    if self.cfg.already_inserted {
                        self.next_after_insert();
                    } else {
                        self.stage = LanStage::InsertJob;
                    }
                }
            },
            (LanStage::VerifyRemote { prior_job_id }, Outcome::RemoteVerified { status }) => {
                let prior = prior_job_id.clone();
                match status {
                    RemoteVerifyStatus::Verified => {
                        self.stage = LanStage::ValidateAfterVerify {
                            prior_job_id: prior,
                        };
                    }
                    RemoteVerifyStatus::HashMismatch => {
                        self.stage = LanStage::RecordMismatch {
                            prior_job_id: prior,
                        };
                    }
                }
            }
            (LanStage::ValidateAfterVerify { prior_job_id }, Outcome::Ok) => {
                self.stage = LanStage::CheckAfterVerify {
                    prior_job_id: prior_job_id.clone(),
                };
            }
            (LanStage::CheckAfterVerify { prior_job_id }, Outcome::Ok) => {
                self.stage = LanStage::RecordVerified {
                    prior_job_id: prior_job_id.clone(),
                };
            }
            (LanStage::RecordVerified { prior_job_id }, Outcome::Ok) => {
                return Ok(SessionTick::Finish(FinishedResult::LanPublished {
                    job_id: prior_job_id.clone(),
                    reused_known: true,
                    retried_once: false,
                }));
            }
            (LanStage::RecordMismatch { prior_job_id }, Outcome::Ok | Outcome::Failed { .. }) => {
                return Ok(SessionTick::Fail {
                    code: "native_7".into(),
                    job_id: Some(prior_job_id.clone()),
                });
            }
            (LanStage::InsertJob, Outcome::Ok) => {
                self.next_after_insert();
            }
            (LanStage::OpenSession | LanStage::ReopenForRetry, Outcome::Ok) => {
                self.has_open_session = true;
                self.stage = LanStage::ExecuteTransfer;
            }
            (LanStage::ExecuteTransfer, Outcome::LanTransferred) => {
                self.stage = LanStage::CompleteJob;
            }
            (
                LanStage::ExecuteTransfer,
                Outcome::LanTransferFailed {
                    native_code,
                    had_wire_ack,
                },
            ) => {
                let can_retry = self.cfg.allow_pre_ack_retry
                    && !self.retried_once
                    && !had_wire_ack
                    && native_code == 8;
                if can_retry {
                    self.retried_once = true;
                    self.stage = LanStage::CloseForRetry;
                } else {
                    self.stage = LanStage::MarkIssue {
                        native_code,
                        fail_code: format!("native_{native_code}"),
                    };
                }
            }
            (LanStage::CloseForRetry, Outcome::Ok | Outcome::Failed { .. }) => {
                self.has_open_session = false;
                self.stage = LanStage::ReopenForRetry;
            }
            (LanStage::CompleteJob, Outcome::Ok) => {
                return Ok(SessionTick::Finish(FinishedResult::LanPublished {
                    job_id: self.cfg.job_id.clone(),
                    reused_known: false,
                    retried_once: self.retried_once,
                }));
            }
            (LanStage::CompleteJob, Outcome::Failed { code }) => {
                self.stage = LanStage::MarkIssue {
                    native_code: 4,
                    fail_code: code,
                };
            }
            (LanStage::MarkIssue { fail_code, .. }, Outcome::Ok | Outcome::Failed { .. }) => {
                return Ok(SessionTick::Fail {
                    code: fail_code.clone(),
                    job_id: Some(self.cfg.job_id.clone()),
                });
            }
            (_, Outcome::Failed { code }) => {
                return Ok(SessionTick::Fail {
                    code,
                    job_id: Some(self.cfg.job_id.clone()),
                });
            }
            _ => return Err(EngineError::invalid_request()),
        }
        Ok(SessionTick::Emit(Box::new(self.current_command())))
    }
}
