//! Standalone Cloud/WebDAV publication execution Sans-IO session (ADR0030).
//!
//! Wraps `PublicationMachine` with per-job lock acquisition and context checks,
//! without recording `journal.issue(...)` on failure (preserving standalone
//! `execute(id)` parity for callers and contract tests).

use crate::cloud_candidates::validate_loaded_job;
use crate::cloud_session::SessionTick;
use crate::protocol::{CloudExecuteInput, Command, FinishedResult, Outcome};
use crate::publication::{PubTick, PublicationMachine};
use crate::types::{DestinationFamily, EngineError, UploadPhase, UploadRecord};
use crate::validation::is_canonical_uuid;

enum ExecuteStage {
    AcquireLock,
    LoadJob,
    CheckAfterLoad,
    CheckCompleted,
    Publishing(Box<PublicationMachine>),
    ReleaseDone { executed: bool },
    ReleaseFail { code: String },
}

pub struct CloudExecuteSession {
    job_id: String,
    family: DestinationFamily,
    stage: ExecuteStage,
    loaded: Option<(UploadRecord, String)>,
}

impl CloudExecuteSession {
    pub fn new(cfg: CloudExecuteInput) -> Result<Self, EngineError> {
        if cfg.family != DestinationFamily::CloudDav || !is_canonical_uuid(&cfg.job_id) {
            return Err(EngineError::invalid_request());
        }
        Ok(Self {
            job_id: cfg.job_id,
            family: cfg.family,
            stage: ExecuteStage::AcquireLock,
            loaded: None,
        })
    }

    pub fn current_command(&self) -> Command {
        match &self.stage {
            ExecuteStage::AcquireLock => Command::AcquireJobLock {
                job_id: self.job_id.clone(),
            },
            ExecuteStage::LoadJob => Command::LoadJob {
                job_id: self.job_id.clone(),
            },
            ExecuteStage::CheckAfterLoad | ExecuteStage::CheckCompleted => Command::CheckContext,
            ExecuteStage::Publishing(machine) => machine.current_command(),
            ExecuteStage::ReleaseDone { .. } | ExecuteStage::ReleaseFail { .. } => {
                Command::ReleaseJobLock {
                    job_id: self.job_id.clone(),
                }
            }
        }
    }

    pub fn apply(&mut self, outcome: Outcome) -> Result<SessionTick, EngineError> {
        if let ExecuteStage::Publishing(machine) = &mut self.stage {
            return match machine.apply(outcome)? {
                PubTick::Emit(cmd) => Ok(SessionTick::Emit(Box::new(cmd))),
                PubTick::Done(_) => {
                    self.stage = ExecuteStage::ReleaseDone { executed: true };
                    Ok(SessionTick::Emit(Box::new(self.current_command())))
                }
                PubTick::Fail(code) => {
                    self.stage = ExecuteStage::ReleaseFail { code };
                    Ok(SessionTick::Emit(Box::new(self.current_command())))
                }
            };
        }
        match (&self.stage, outcome) {
            (ExecuteStage::AcquireLock, Outcome::Ok) => {
                self.stage = ExecuteStage::LoadJob;
            }
            (ExecuteStage::AcquireLock, Outcome::Failed { code }) => {
                return Ok(SessionTick::Fail {
                    code,
                    job_id: Some(self.job_id.clone()),
                });
            }
            (
                ExecuteStage::LoadJob,
                Outcome::JobLoaded {
                    job,
                    publication_path,
                },
            ) => {
                let Ok(pair) = validate_loaded_job(self.family, job, publication_path) else {
                    self.stage = ExecuteStage::ReleaseFail {
                        code: "outcome_unknown".into(),
                    };
                    return Ok(SessionTick::Emit(Box::new(self.current_command())));
                };
                self.loaded = Some(pair);
                self.stage = ExecuteStage::CheckAfterLoad;
            }
            (ExecuteStage::CheckAfterLoad, Outcome::Ok) => {
                let (job, dest) = self.loaded.take().expect("job loaded");
                if job.skipped || job.issue.is_some() {
                    self.stage = ExecuteStage::ReleaseDone { executed: false };
                } else if job.phase == UploadPhase::Completed {
                    self.stage = ExecuteStage::CheckCompleted;
                } else {
                    self.stage =
                        ExecuteStage::Publishing(Box::new(PublicationMachine::new(job, dest)?));
                }
            }
            (ExecuteStage::CheckCompleted, Outcome::Ok) => {
                self.stage = ExecuteStage::ReleaseDone { executed: true };
            }
            (ExecuteStage::ReleaseDone { executed }, Outcome::Ok | Outcome::Failed { .. }) => {
                return Ok(SessionTick::Finish(FinishedResult::Executed {
                    executed: *executed,
                    job_id: self.job_id.clone(),
                }));
            }
            (ExecuteStage::ReleaseFail { code }, Outcome::Ok | Outcome::Failed { .. }) => {
                return Ok(SessionTick::Fail {
                    code: code.clone(),
                    job_id: Some(self.job_id.clone()),
                });
            }
            (_, Outcome::Failed { code }) => {
                self.stage = ExecuteStage::ReleaseFail { code };
            }
            _ => return Err(EngineError::invalid_request()),
        }
        Ok(SessionTick::Emit(Box::new(self.current_command())))
    }
}
