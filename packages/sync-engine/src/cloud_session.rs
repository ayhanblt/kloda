//! Cloud/WebDAV publish Sans-IO session (ADR0030).

use crate::cloud_candidates::{
    CandidateDecision, PublishStage, build_prepared_job, command_for_stage, resolve_candidates,
    validate_loaded_job, validate_publish_input,
};
use crate::protocol::{CloudPublishInput, Command, FinishedResult, Outcome};
use crate::publication::{PubTick, PublicationMachine};
use crate::types::{EngineError, UploadPhase, UploadRecord, classify_error};

pub enum SessionTick {
    Emit(Box<Command>),
    Finish(FinishedResult),
    Fail {
        code: String,
        job_id: Option<String>,
    },
}

pub struct CloudPublishSession {
    cfg: CloudPublishInput,
    stage: PublishStage,
    job: Option<UploadRecord>,
    publication_path: Option<String>,
    initial_phase: Option<UploadPhase>,
    just_prepared: bool,
}

impl CloudPublishSession {
    pub fn new(cfg: CloudPublishInput) -> Result<Self, EngineError> {
        validate_publish_input(&cfg)?;
        Ok(Self {
            cfg,
            stage: PublishStage::CheckInitial,
            job: None,
            publication_path: None,
            initial_phase: None,
            just_prepared: false,
        })
    }

    pub fn current_command(&self) -> Command {
        command_for_stage(&self.cfg, &self.stage, self.job.as_ref())
    }

    fn emit(&self) -> SessionTick {
        SessionTick::Emit(Box::new(self.current_command()))
    }

    fn finish_published(&self, reused_existing: bool) -> SessionTick {
        SessionTick::Finish(FinishedResult::Published {
            job: Box::new(self.job.clone().expect("job set")),
            reused_existing,
        })
    }

    fn should_record_issue(&self, code: &str) -> bool {
        classify_error(self.cfg.family, code).records_job_issue
            && self.job.as_ref().is_some_and(|j| {
                j.phase != UploadPhase::Completed && !j.skipped && j.issue.is_none()
            })
    }

    fn fail_no_lock(&mut self, code: String) -> SessionTick {
        if self.should_record_issue(&code) {
            let job_id = self.job.as_ref().expect("job set").id.clone();
            self.stage = PublishStage::RecordIssueNoLock {
                job_id,
                issue_code: code.clone(),
                fail_code: code,
            };
            self.emit()
        } else {
            SessionTick::Fail {
                code,
                job_id: self.job.as_ref().map(|j| j.id.clone()),
            }
        }
    }

    fn fail_holding_lock(&mut self, code: String, allow_issue: bool) -> SessionTick {
        let record_issue = allow_issue && self.should_record_issue(&code);
        self.stage = PublishStage::ReleaseLockThenMaybeIssue { code, record_issue };
        self.emit()
    }

    pub fn apply(&mut self, outcome: Outcome) -> Result<SessionTick, EngineError> {
        if let PublishStage::Publishing(machine) = &mut self.stage {
            return match machine.apply(outcome)? {
                PubTick::Emit(cmd) => Ok(SessionTick::Emit(Box::new(cmd))),
                PubTick::Done(completed) => {
                    self.job = Some(completed);
                    self.stage = PublishStage::ReleaseLockAfterPublish;
                    Ok(self.emit())
                }
                PubTick::Fail(code) => Ok(self.fail_holding_lock(code, true)),
            };
        }
        match (&self.stage, outcome) {
            (PublishStage::CheckInitial, Outcome::Ok) => self.stage = PublishStage::LoadCandidates,
            (PublishStage::LoadCandidates, Outcome::Candidates { jobs }) => {
                match resolve_candidates(&self.cfg, &jobs)? {
                    CandidateDecision::Fail { code, job_id } => {
                        return Ok(SessionTick::Fail { code, job_id });
                    }
                    CandidateDecision::PendingMismatch {
                        job_id,
                        record_issue: true,
                    } => {
                        self.stage = PublishStage::RecordIssueNoLock {
                            job_id,
                            issue_code: "settings_changed".into(),
                            fail_code: "review_required".into(),
                        };
                    }
                    CandidateDecision::PendingMismatch {
                        job_id,
                        record_issue: false,
                    } => {
                        return Ok(SessionTick::Fail {
                            code: "review_required".into(),
                            job_id: Some(job_id),
                        });
                    }
                    CandidateDecision::Resume(old) => {
                        self.initial_phase = Some(old.phase);
                        self.job = Some(old);
                        self.stage = PublishStage::TrackRunJob(false);
                    }
                    CandidateDecision::ReuseCompleted(same) => {
                        self.initial_phase = Some(UploadPhase::Completed);
                        self.job = Some(same);
                        self.stage = PublishStage::TrackRunJob(true);
                    }
                    CandidateDecision::PrepareNew => self.stage = PublishStage::PrepareSnapshot,
                }
            }
            (
                PublishStage::PrepareSnapshot,
                Outcome::PreparedSnapshot {
                    job_id,
                    snapshot_id,
                    sha256,
                    size,
                },
            ) => {
                if sha256 != self.cfg.sha256 || size != self.cfg.size {
                    self.stage = PublishStage::DiscardPreInsert {
                        snapshot_id,
                        fail_code: "source_changed".into(),
                    };
                    return Ok(self.emit());
                }
                let job = build_prepared_job(&self.cfg, job_id, snapshot_id, sha256, size)?;
                self.initial_phase = Some(UploadPhase::Prepared);
                self.job = Some(job);
                self.stage = PublishStage::CheckBeforeInsert;
            }
            (
                PublishStage::DiscardPreInsert { fail_code, .. },
                Outcome::Ok | Outcome::Failed { .. },
            ) => {
                return Ok(SessionTick::Fail {
                    code: fail_code.clone(),
                    job_id: self.job.as_ref().map(|j| j.id.clone()),
                });
            }
            (PublishStage::CheckBeforeInsert, Outcome::Ok) => {
                self.just_prepared = true;
                self.stage = PublishStage::InsertJob;
            }
            (PublishStage::CheckBeforeInsert, Outcome::Failed { code }) => {
                let snapshot_id = self.job.as_ref().expect("job set").snapshot.clone();
                self.stage = PublishStage::DiscardPreInsert {
                    snapshot_id,
                    fail_code: code,
                };
            }
            (PublishStage::InsertJob, Outcome::Ok) => self.stage = PublishStage::TrackRunJob(false),
            (PublishStage::InsertJob, Outcome::Failed { code }) => {
                return Ok(SessionTick::Fail {
                    code,
                    job_id: self.job.as_ref().map(|j| j.id.clone()),
                });
            }
            (PublishStage::TrackRunJob(true), Outcome::Ok) => {
                self.stage = PublishStage::CheckAfterReuseTrack;
            }
            (PublishStage::CheckAfterReuseTrack, Outcome::Ok) => {
                if self.cfg.reliable_revision {
                    self.stage = PublishStage::RecordReuseRevision;
                } else {
                    return Ok(self.finish_published(true));
                }
            }
            (PublishStage::RecordReuseRevision, Outcome::Ok) => {
                return Ok(self.finish_published(true));
            }
            (PublishStage::TrackRunJob(false), Outcome::Ok) => {
                self.stage = if !self.cfg.freshly_prepared && !self.just_prepared {
                    PublishStage::ValidateAfterTrack
                } else {
                    PublishStage::CheckBeforeLock
                };
            }
            (PublishStage::ValidateAfterTrack, Outcome::Ok) => {
                self.stage = PublishStage::CheckBeforeLock;
            }
            (PublishStage::CheckBeforeLock, Outcome::Ok) => self.stage = PublishStage::AcquireLock,
            (PublishStage::AcquireLock, Outcome::Ok) => self.stage = PublishStage::LoadJob,
            (
                PublishStage::LoadJob,
                Outcome::JobLoaded {
                    job,
                    publication_path,
                },
            ) => match validate_loaded_job(self.cfg.family, job, publication_path) {
                Ok((loaded, dest)) => {
                    self.job = Some(loaded);
                    self.publication_path = Some(dest);
                    self.stage = PublishStage::CheckAfterLoadJob;
                }
                Err(_) => return Ok(self.fail_holding_lock("outcome_unknown".into(), false)),
            },
            (PublishStage::CheckAfterLoadJob, Outcome::Ok) => {
                let job = self.job.clone().expect("job set");
                if job.skipped || job.issue.is_some() {
                    return Ok(self.fail_holding_lock("review_required".into(), false));
                }
                if job.phase == UploadPhase::Completed {
                    self.stage = PublishStage::ReleaseLockAfterPublish;
                } else {
                    let dest = self.publication_path.clone().expect("dest set");
                    self.stage =
                        PublishStage::Publishing(Box::new(PublicationMachine::new(job, dest)?));
                }
            }
            (PublishStage::ReleaseLockAfterPublish, Outcome::Ok | Outcome::Failed { .. }) => {
                self.stage = PublishStage::CheckAfterPublish;
            }
            (PublishStage::CheckAfterPublish, Outcome::Ok) => {
                self.stage = if self.initial_phase != Some(UploadPhase::Completed) {
                    PublishStage::DiscardPostComplete
                } else if self.cfg.reliable_revision {
                    PublishStage::RecordRevision
                } else {
                    return Ok(self.finish_published(false));
                };
            }
            (PublishStage::DiscardPostComplete, Outcome::Ok) => {
                if self.cfg.reliable_revision {
                    self.stage = PublishStage::RecordRevision;
                } else {
                    return Ok(self.finish_published(false));
                }
            }
            (PublishStage::RecordRevision, Outcome::Ok) => {
                return Ok(self.finish_published(false));
            }
            (
                PublishStage::ReleaseLockThenMaybeIssue { code, record_issue },
                Outcome::Ok | Outcome::Failed { .. },
            ) => {
                if *record_issue {
                    let job_id = self.job.as_ref().expect("job set").id.clone();
                    self.stage = PublishStage::RecordIssueNoLock {
                        job_id,
                        issue_code: code.clone(),
                        fail_code: code.clone(),
                    };
                } else {
                    return Ok(SessionTick::Fail {
                        code: code.clone(),
                        job_id: self.job.as_ref().map(|j| j.id.clone()),
                    });
                }
            }
            (
                PublishStage::RecordIssueNoLock {
                    job_id, fail_code, ..
                },
                Outcome::Ok | Outcome::Failed { .. },
            ) => {
                return Ok(SessionTick::Fail {
                    code: fail_code.clone(),
                    job_id: Some(job_id.clone()),
                });
            }
            (PublishStage::LoadJob | PublishStage::CheckAfterLoadJob, Outcome::Failed { code }) => {
                return Ok(self.fail_holding_lock(code, false));
            }
            (
                PublishStage::ValidateAfterTrack | PublishStage::CheckBeforeLock,
                Outcome::Failed { code },
            ) => {
                return Ok(self.fail_no_lock(code));
            }
            (_, Outcome::Failed { code }) => {
                return Ok(SessionTick::Fail {
                    code,
                    job_id: self.job.as_ref().map(|j| j.id.clone()),
                });
            }
            _ => return Err(EngineError::invalid_request()),
        }
        Ok(self.emit())
    }
}
