//! ADR0025 Cloud/WebDAV explicit review Sans-IO session.

use crate::cloud_candidates::validate_loaded_job;
use crate::cloud_session::SessionTick;
use crate::paths::{conflict_copy_path, temporary_path};
use crate::protocol::{CloudReviewInput, Command, FinishedResult, Outcome};
use crate::publication::{PubTick, PublicationMachine};
use crate::types::{
    DestinationFamily, EngineError, RemoteState, ReviewAction, UploadPhase, UploadRecord,
};
use crate::validation::{is_canonical_uuid, validate_nonce8, validate_utc_timestamp};

enum ReviewStage {
    AcquireLock,
    CheckInitial,
    LoadJob,
    RecordSkip,
    ValidateReview,
    CheckAfterValidate,
    InspectTempKeepBoth,
    InspectSelectedKeepBoth,
    InspectCandidateKeepBoth(String),
    CheckBeforeChoose(String),
    ChoosePath(String),
    CheckBeforeClear,
    ClearIssue,
    Publishing(Box<PublicationMachine>),
    RecordIssueAndRelease { code: String },
    ReleaseDone { executed: bool, skipped: bool },
    ReleaseFail { code: String },
}

pub struct CloudReviewSession {
    cfg: CloudReviewInput,
    stage: ReviewStage,
    job: Option<UploadRecord>,
    selected_path: Option<String>,
}

impl CloudReviewSession {
    pub fn new(cfg: CloudReviewInput) -> Result<Self, EngineError> {
        if cfg.family != DestinationFamily::CloudDav || !is_canonical_uuid(&cfg.job_id) {
            return Err(EngineError::invalid_request());
        }
        if cfg.action == ReviewAction::KeepBoth {
            let ts = cfg
                .utc_timestamp
                .as_deref()
                .ok_or_else(EngineError::invalid_request)?;
            let nonce = cfg
                .nonce8
                .as_deref()
                .ok_or_else(EngineError::invalid_request)?;
            validate_utc_timestamp(ts).map_err(|_| EngineError::invalid_request())?;
            validate_nonce8(nonce).map_err(|_| EngineError::invalid_request())?;
        }
        Ok(Self {
            cfg,
            stage: ReviewStage::AcquireLock,
            job: None,
            selected_path: None,
        })
    }

    pub fn current_command(&self) -> Command {
        match &self.stage {
            ReviewStage::AcquireLock => Command::AcquireJobLock {
                job_id: self.cfg.job_id.clone(),
            },
            ReviewStage::CheckInitial
            | ReviewStage::CheckAfterValidate
            | ReviewStage::CheckBeforeChoose(_)
            | ReviewStage::CheckBeforeClear => Command::CheckContext,
            ReviewStage::LoadJob => Command::LoadJob {
                job_id: self.cfg.job_id.clone(),
            },
            ReviewStage::RecordSkip => {
                let code = self
                    .job
                    .as_ref()
                    .and_then(|j| j.issue.clone())
                    .unwrap_or_else(|| "review_required".into());
                Command::RecordIssue {
                    job_id: self.cfg.job_id.clone(),
                    code,
                    skipped: true,
                }
            }
            ReviewStage::ValidateReview => Command::ValidateReviewSource {
                job: self.job.clone().expect("job loaded"),
            },
            ReviewStage::InspectTempKeepBoth => {
                let job = self.job.clone().expect("job loaded");
                let temp = temporary_path(&job.relative_path, &job.id).expect("validated path");
                Command::InspectRemote { path: temp, job }
            }
            ReviewStage::InspectSelectedKeepBoth => Command::InspectRemote {
                path: self.selected_path.clone().expect("selected"),
                job: self.job.clone().expect("job loaded"),
            },
            ReviewStage::InspectCandidateKeepBoth(path) => Command::InspectRemote {
                path: path.clone(),
                job: self.job.clone().expect("job loaded"),
            },
            ReviewStage::ChoosePath(path) => Command::ChoosePublicationPath {
                job_id: self.cfg.job_id.clone(),
                path: path.clone(),
            },
            ReviewStage::ClearIssue => Command::ClearJobIssue {
                job_id: self.cfg.job_id.clone(),
            },
            ReviewStage::Publishing(m) => m.current_command(),
            ReviewStage::RecordIssueAndRelease { code } => Command::RecordIssue {
                job_id: self.cfg.job_id.clone(),
                code: code.clone(),
                skipped: false,
            },
            ReviewStage::ReleaseDone { .. } | ReviewStage::ReleaseFail { .. } => {
                Command::ReleaseJobLock {
                    job_id: self.cfg.job_id.clone(),
                }
            }
        }
    }

    fn fail_with_issue(&mut self, code: String) -> SessionTick {
        self.stage = if self
            .job
            .as_ref()
            .is_some_and(|j| j.phase != UploadPhase::Completed && !j.skipped)
        {
            ReviewStage::RecordIssueAndRelease { code }
        } else {
            ReviewStage::ReleaseFail { code }
        };
        SessionTick::Emit(Box::new(self.current_command()))
    }

    pub fn apply(&mut self, outcome: Outcome) -> Result<SessionTick, EngineError> {
        if let ReviewStage::Publishing(machine) = &mut self.stage {
            return match machine.apply(outcome)? {
                PubTick::Emit(cmd) => Ok(SessionTick::Emit(Box::new(cmd))),
                PubTick::Done(_) => {
                    self.stage = ReviewStage::ReleaseDone {
                        executed: true,
                        skipped: false,
                    };
                    Ok(SessionTick::Emit(Box::new(self.current_command())))
                }
                PubTick::Fail(code) => Ok(self.fail_with_issue(code)),
            };
        }
        match (&self.stage, outcome) {
            (ReviewStage::AcquireLock, Outcome::Ok) => {
                self.stage = ReviewStage::CheckInitial;
            }
            (ReviewStage::CheckInitial, Outcome::Ok) => {
                self.stage = ReviewStage::LoadJob;
            }
            (
                ReviewStage::LoadJob,
                Outcome::JobLoaded {
                    job,
                    publication_path,
                },
            ) => {
                let Ok((job, dest)) = validate_loaded_job(self.cfg.family, job, publication_path)
                else {
                    self.stage = ReviewStage::ReleaseFail {
                        code: "outcome_unknown".into(),
                    };
                    return Ok(SessionTick::Emit(Box::new(self.current_command())));
                };
                if job.phase == UploadPhase::Completed || job.skipped {
                    self.stage = ReviewStage::ReleaseFail {
                        code: "review_required".into(),
                    };
                    return Ok(SessionTick::Emit(Box::new(self.current_command())));
                }
                self.selected_path = Some(dest);
                self.job = Some(job);
                self.stage = if self.cfg.action == ReviewAction::Skip {
                    ReviewStage::RecordSkip
                } else {
                    ReviewStage::ValidateReview
                };
            }
            (ReviewStage::RecordSkip, Outcome::Ok) => {
                self.stage = ReviewStage::ReleaseDone {
                    executed: false,
                    skipped: true,
                };
            }
            (ReviewStage::ValidateReview, Outcome::Ok) => {
                self.stage = ReviewStage::CheckAfterValidate;
            }
            (ReviewStage::CheckAfterValidate, Outcome::Ok) => {
                if self.cfg.action == ReviewAction::KeepBoth {
                    let job = self.job.as_ref().expect("job");
                    let ok = matches!(job.phase, UploadPhase::Uploaded | UploadPhase::Moving)
                        && job.issue.as_deref() == Some("conflict");
                    if !ok {
                        return Ok(self.fail_with_issue("review_required".into()));
                    }
                    self.stage = ReviewStage::InspectTempKeepBoth;
                } else {
                    self.stage = ReviewStage::CheckBeforeClear;
                }
            }
            (ReviewStage::InspectTempKeepBoth, Outcome::RemoteInspected { state }) => {
                if state != RemoteState::Match {
                    return Ok(self.fail_with_issue("review_required".into()));
                }
                self.stage = ReviewStage::InspectSelectedKeepBoth;
            }
            (ReviewStage::InspectSelectedKeepBoth, Outcome::RemoteInspected { state }) => {
                let job = self.job.as_ref().expect("job");
                let selected = self.selected_path.clone().expect("selected");
                if selected != job.relative_path && state == RemoteState::Missing {
                    self.stage = ReviewStage::CheckBeforeChoose(selected);
                } else if state == RemoteState::Missing {
                    return Ok(self.fail_with_issue("review_required".into()));
                } else {
                    let (Some(ts), Some(nonce)) = (
                        self.cfg.utc_timestamp.as_deref(),
                        self.cfg.nonce8.as_deref(),
                    ) else {
                        return Ok(self.fail_with_issue("review_required".into()));
                    };
                    match conflict_copy_path(&job.relative_path, ts, &job.sha256, nonce) {
                        Ok(cand) => {
                            self.stage = ReviewStage::InspectCandidateKeepBoth(cand);
                        }
                        Err(e) => return Ok(self.fail_with_issue(e.code)),
                    }
                }
            }
            (ReviewStage::InspectCandidateKeepBoth(cand), Outcome::RemoteInspected { state }) => {
                if state != RemoteState::Missing {
                    return Ok(self.fail_with_issue("conflict".into()));
                }
                self.stage = ReviewStage::CheckBeforeChoose(cand.clone());
            }
            (ReviewStage::CheckBeforeChoose(path), Outcome::Ok) => {
                self.stage = ReviewStage::ChoosePath(path.clone());
            }
            (ReviewStage::ChoosePath(path), Outcome::Ok) => {
                self.selected_path = Some(path.clone());
                self.stage = ReviewStage::CheckBeforeClear;
            }
            (ReviewStage::CheckBeforeClear, Outcome::Ok) => {
                self.stage = ReviewStage::ClearIssue;
            }
            (ReviewStage::ClearIssue, Outcome::Ok) => {
                let mut job = self.job.clone().expect("job");
                job.issue = None;
                let dest = self.selected_path.clone().expect("selected");
                self.stage = ReviewStage::Publishing(Box::new(PublicationMachine::new(job, dest)?));
            }
            (ReviewStage::RecordIssueAndRelease { code }, Outcome::Ok | Outcome::Failed { .. }) => {
                self.stage = ReviewStage::ReleaseFail { code: code.clone() };
            }
            (
                ReviewStage::ReleaseDone { executed, skipped },
                Outcome::Ok | Outcome::Failed { .. },
            ) => {
                return Ok(SessionTick::Finish(FinishedResult::Reviewed {
                    executed: *executed,
                    skipped: *skipped,
                    job_id: self.cfg.job_id.clone(),
                }));
            }
            (ReviewStage::ReleaseFail { code }, Outcome::Ok | Outcome::Failed { .. }) => {
                return Ok(SessionTick::Fail {
                    code: code.clone(),
                    job_id: Some(self.cfg.job_id.clone()),
                });
            }
            (ReviewStage::AcquireLock, Outcome::Failed { code }) => {
                return Ok(SessionTick::Fail {
                    code,
                    job_id: Some(self.cfg.job_id.clone()),
                });
            }
            (_, Outcome::Failed { code }) => {
                return Ok(self.fail_with_issue(code));
            }
            _ => return Err(EngineError::invalid_request()),
        }
        Ok(SessionTick::Emit(Box::new(self.current_command())))
    }
}
