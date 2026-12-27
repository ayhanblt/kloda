//! LAN (SFTP / SMB / FTPS) session-reuse publish state machine.
//!
//! Single pre-ACK retry fence: reopen & retry AT MOST once, ONLY when
//! `allow_pre_ack_retry && !retried_once && !had_wire_ack && native_code == transport_code`
//! (`3` for `LanSmb`, `8` for `LanSftp` / `LanFtps`).
//! Cold sessions open BEFORE `InsertLanJob` to avoid false `unresolved` rows when offline.

use crate::cloud_session::SessionTick;
use crate::protocol::{
    Command, FinishedResult, LanPriorState, LanPublishInput, Outcome, RemoteVerifyStatus,
};
use crate::types::{DestinationFamily, EngineError};
use crate::validation::{is_canonical_uuid, validate_bounded_text, validate_target_id};

enum LanStage {
    CheckInitial,
    CheckPrior,
    VerifyRemote { prior: String },
    ValidateAfterVerify { prior: String },
    CheckAfterVerify { prior: String },
    RecordVerified { prior: String },
    RecordMismatch { prior: String },
    OpenSession,
    InsertJob,
    ExecuteTransfer,
    CloseForRetry,
    ReopenForRetry,
    CloseThenMarkIssue { native_code: i32, fail_code: String },
    CloseThenFail { fail_code: String },
    CompleteJob,
    MarkIssue { native_code: i32, fail_code: String },
}

pub struct LanPublishSession {
    cfg: LanPublishInput,
    stage: LanStage,
    has_open_session: bool,
    inserted: bool,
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
        let (has_open_session, inserted) = (cfg.has_open_session, cfg.already_inserted);
        Ok(Self {
            cfg,
            stage: LanStage::CheckInitial,
            has_open_session,
            inserted,
            retried_once: false,
        })
    }

    fn transport_native_code(&self) -> i32 {
        if self.cfg.family == DestinationFamily::LanSmb {
            3
        } else {
            8
        }
    }

    fn next_transfer_stage(&mut self) {
        self.stage = if !self.has_open_session {
            LanStage::OpenSession
        } else if !self.inserted {
            LanStage::InsertJob
        } else {
            LanStage::ExecuteTransfer
        };
    }

    fn fail(&self, code: String, job_id: String) -> SessionTick {
        SessionTick::Fail {
            code,
            job_id: Some(job_id),
        }
    }

    pub fn current_command(&self) -> Command {
        let jid = self.cfg.job_id.clone();
        match &self.stage {
            LanStage::CheckInitial | LanStage::CheckAfterVerify { .. } => Command::CheckContext,
            LanStage::CheckPrior => Command::CheckLanPriorState { job_id: jid },
            LanStage::VerifyRemote { prior } => Command::VerifyRemoteCompleted {
                job_id: prior.clone(),
            },
            LanStage::ValidateAfterVerify { prior } => Command::ValidateSource {
                job_id: Some(prior.clone()),
            },
            LanStage::RecordVerified { prior } => Command::RecordLanVerification {
                job_id: prior.clone(),
                mismatch: false,
            },
            LanStage::RecordMismatch { prior } => Command::RecordLanVerification {
                job_id: prior.clone(),
                mismatch: true,
            },
            LanStage::OpenSession | LanStage::ReopenForRetry => {
                Command::OpenLanSession { job_id: jid }
            }
            LanStage::InsertJob => Command::InsertLanJob { job_id: jid },
            LanStage::ExecuteTransfer => Command::ExecuteLanTransfer { job_id: jid },
            LanStage::CloseForRetry
            | LanStage::CloseThenMarkIssue { .. }
            | LanStage::CloseThenFail { .. } => Command::CloseLanSession,
            LanStage::CompleteJob => Command::CompleteLanJob { job_id: jid },
            LanStage::MarkIssue { native_code, .. } => Command::MarkLanIssue {
                job_id: jid,
                native_code: *native_code,
            },
        }
    }

    pub fn apply(&mut self, outcome: Outcome) -> Result<SessionTick, EngineError> {
        let jid = self.cfg.job_id.clone();
        match (&self.stage, outcome) {
            (LanStage::CheckInitial, Outcome::Ok) => {
                if self.cfg.reuse_known {
                    self.stage = LanStage::CheckPrior;
                } else {
                    self.next_transfer_stage();
                }
            }
            (LanStage::CheckPrior, Outcome::LanPrior { state }) => match state {
                LanPriorState::KnownCompleted { job_id } => {
                    if !is_canonical_uuid(&job_id) {
                        return Err(EngineError::outcome_unknown());
                    }
                    self.stage = LanStage::VerifyRemote { prior: job_id };
                }
                LanPriorState::Unresolved { job_id } => {
                    if !is_canonical_uuid(&job_id) {
                        return Err(EngineError::outcome_unknown());
                    }
                    return Ok(self.fail("review_required".into(), job_id));
                }
                LanPriorState::None => self.next_transfer_stage(),
            },
            (LanStage::VerifyRemote { prior }, Outcome::RemoteVerified { status }) => {
                let prior = prior.clone();
                self.stage = match status {
                    RemoteVerifyStatus::Verified => LanStage::ValidateAfterVerify { prior },
                    RemoteVerifyStatus::HashMismatch => LanStage::RecordMismatch { prior },
                };
            }
            (LanStage::ValidateAfterVerify { prior }, Outcome::Ok) => {
                self.stage = LanStage::CheckAfterVerify {
                    prior: prior.clone(),
                };
            }
            (LanStage::CheckAfterVerify { prior }, Outcome::Ok) => {
                self.stage = LanStage::RecordVerified {
                    prior: prior.clone(),
                };
            }
            (LanStage::RecordVerified { prior }, Outcome::Ok) => {
                return Ok(SessionTick::Finish(FinishedResult::LanPublished {
                    job_id: prior.clone(),
                    reused_known: true,
                    retried_once: false,
                }));
            }
            (LanStage::RecordMismatch { prior }, Outcome::Ok) => {
                return Ok(self.fail("native_7".into(), prior.clone()));
            }
            (
                LanStage::VerifyRemote { prior }
                | LanStage::ValidateAfterVerify { prior }
                | LanStage::CheckAfterVerify { prior }
                | LanStage::RecordVerified { prior }
                | LanStage::RecordMismatch { prior },
                Outcome::Failed { code },
            ) => return Ok(self.fail(code, prior.clone())),
            (LanStage::OpenSession, Outcome::Ok) => {
                self.has_open_session = true;
                self.next_transfer_stage();
            }
            (LanStage::OpenSession, Outcome::Failed { code }) => {
                if !self.inserted {
                    return Ok(self.fail(code, jid));
                }
                self.stage = LanStage::MarkIssue {
                    native_code: self.transport_native_code(),
                    fail_code: code,
                };
            }
            (LanStage::InsertJob, Outcome::Ok) => {
                self.inserted = true;
                self.next_transfer_stage();
            }
            (LanStage::InsertJob, Outcome::Failed { code }) => {
                if !self.has_open_session {
                    return Ok(self.fail(code, jid));
                }
                self.stage = LanStage::CloseThenFail { fail_code: code };
            }
            (LanStage::ReopenForRetry, Outcome::Ok) => {
                self.has_open_session = true;
                self.stage = LanStage::ExecuteTransfer;
            }
            (LanStage::ReopenForRetry, Outcome::Failed { code }) => {
                self.stage = LanStage::MarkIssue {
                    native_code: self.transport_native_code(),
                    fail_code: code,
                };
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
                    && native_code == self.transport_native_code();
                if can_retry {
                    self.retried_once = true;
                    self.stage = LanStage::CloseForRetry;
                } else {
                    self.stage = LanStage::CloseThenMarkIssue {
                        native_code,
                        fail_code: format!("native_{native_code}"),
                    };
                }
            }
            (LanStage::ExecuteTransfer, Outcome::Failed { code }) => {
                self.stage = if self.inserted {
                    LanStage::CloseThenMarkIssue {
                        native_code: self.transport_native_code(),
                        fail_code: code,
                    }
                } else {
                    LanStage::CloseThenFail { fail_code: code }
                };
            }
            (LanStage::CloseForRetry, Outcome::Ok | Outcome::Failed { .. }) => {
                self.has_open_session = false;
                self.stage = LanStage::ReopenForRetry;
            }
            (
                LanStage::CloseThenMarkIssue {
                    native_code,
                    fail_code,
                },
                Outcome::Ok | Outcome::Failed { .. },
            ) => {
                self.has_open_session = false;
                self.stage = LanStage::MarkIssue {
                    native_code: *native_code,
                    fail_code: fail_code.clone(),
                };
            }
            (LanStage::CloseThenFail { fail_code }, Outcome::Ok | Outcome::Failed { .. }) => {
                self.has_open_session = false;
                return Ok(self.fail(fail_code.clone(), jid));
            }
            (LanStage::CompleteJob, Outcome::Ok) => {
                return Ok(SessionTick::Finish(FinishedResult::LanPublished {
                    job_id: jid,
                    reused_known: false,
                    retried_once: self.retried_once,
                }));
            }
            (LanStage::CompleteJob, Outcome::Failed { code }) => {
                self.stage = LanStage::CloseThenMarkIssue {
                    native_code: 4,
                    fail_code: code,
                };
            }
            (LanStage::MarkIssue { fail_code, .. }, Outcome::Ok | Outcome::Failed { .. }) => {
                return Ok(self.fail(fail_code.clone(), jid));
            }
            (_, Outcome::Failed { code }) => return Ok(self.fail(code, jid)),
            _ => return Err(EngineError::invalid_request()),
        }
        Ok(SessionTick::Emit(Box::new(self.current_command())))
    }
}
