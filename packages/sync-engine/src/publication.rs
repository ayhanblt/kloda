//! Shared `prepared -> uploaded -> moving -> moved -> completed` publication state machine.
//!
//! Enforces two critical invariants:
//! 1. Received mutation ACKs (`UploadTemp`, `MoveNoOverwrite`) persist via `AdvanceJobPhase`
//!    **before** checking context cancellation.
//! 2. `CompleteJob` runs only after destination remote match verification and source re-validation.

use crate::paths::temporary_path;
use crate::protocol::{Command, Outcome};
use crate::types::{EngineError, RemoteState, UploadPhase, UploadRecord};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PubStage {
    InspectTempPrepared,
    CheckAfterInspectTempPrepared,
    UploadTemp,
    AdvanceUploaded,
    CheckAfterUploaded,
    InspectTempResumed,
    CheckAfterInspectTempResumed,
    InspectDest,
    CheckAfterInspectDest,
    AdvanceMoving,
    MoveNoOverwrite,
    AdvanceMoved,
    CheckAfterMoved,
    InspectDestFinal,
    CheckBeforeComplete,
    ValidateBeforeComplete,
    CompleteJob,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PubTick {
    Emit(Command),
    Done(UploadRecord),
    Fail(String),
}

pub struct PublicationMachine {
    pub job: UploadRecord,
    pub temp_path: String,
    pub dest_path: String,
    stage: PubStage,
    just_uploaded: bool,
}

impl PublicationMachine {
    pub fn new(job: UploadRecord, dest_path: String) -> Result<Self, EngineError> {
        let temp_path = temporary_path(&job.relative_path, &job.id)?;
        let stage = match job.phase {
            UploadPhase::Prepared => PubStage::InspectTempPrepared,
            UploadPhase::Uploaded | UploadPhase::Moving => PubStage::InspectTempResumed,
            UploadPhase::Moved => PubStage::InspectDestFinal,
            UploadPhase::Completed | UploadPhase::Conflict => {
                return Err(EngineError::review_required());
            }
        };
        Ok(Self {
            job,
            temp_path,
            dest_path,
            stage,
            just_uploaded: false,
        })
    }

    pub fn current_command(&self) -> Command {
        match self.stage {
            PubStage::InspectTempPrepared | PubStage::InspectTempResumed => {
                Command::InspectRemote {
                    path: self.temp_path.clone(),
                    job: self.job.clone(),
                }
            }
            PubStage::CheckAfterInspectTempPrepared
            | PubStage::CheckAfterUploaded
            | PubStage::CheckAfterInspectTempResumed
            | PubStage::CheckAfterInspectDest
            | PubStage::CheckAfterMoved
            | PubStage::CheckBeforeComplete => Command::CheckContext,
            PubStage::UploadTemp => Command::UploadTemp {
                temp_path: self.temp_path.clone(),
                job: self.job.clone(),
            },
            PubStage::AdvanceUploaded => Command::AdvanceJobPhase {
                job_id: self.job.id.clone(),
                from: UploadPhase::Prepared,
                to: UploadPhase::Uploaded,
            },
            PubStage::InspectDest | PubStage::InspectDestFinal => Command::InspectRemote {
                path: self.dest_path.clone(),
                job: self.job.clone(),
            },
            PubStage::AdvanceMoving => Command::AdvanceJobPhase {
                job_id: self.job.id.clone(),
                from: UploadPhase::Uploaded,
                to: UploadPhase::Moving,
            },
            PubStage::MoveNoOverwrite => Command::MoveNoOverwrite {
                temp_path: self.temp_path.clone(),
                destination_path: self.dest_path.clone(),
            },
            PubStage::AdvanceMoved => Command::AdvanceJobPhase {
                job_id: self.job.id.clone(),
                from: UploadPhase::Moving,
                to: UploadPhase::Moved,
            },
            PubStage::ValidateBeforeComplete => Command::ValidateSource {
                job_id: Some(self.job.id.clone()),
            },
            PubStage::CompleteJob => Command::CompleteJob {
                job: self.job.clone(),
            },
        }
    }

    pub fn apply(&mut self, outcome: Outcome) -> Result<PubTick, EngineError> {
        let next = match (self.stage, outcome) {
            (PubStage::InspectTempPrepared, Outcome::RemoteInspected { state }) => {
                if state != RemoteState::Missing {
                    return Ok(PubTick::Fail("review_required".into()));
                }
                self.stage = PubStage::CheckAfterInspectTempPrepared;
                return Ok(PubTick::Emit(self.current_command()));
            }
            (PubStage::CheckAfterInspectTempPrepared, Outcome::Ok) => PubStage::UploadTemp,
            (PubStage::UploadTemp, Outcome::Ok) => {
                self.just_uploaded = true;
                // ACK MUST persist before checking context cancellation.
                PubStage::AdvanceUploaded
            }
            (PubStage::AdvanceUploaded, Outcome::Ok) => {
                self.job.phase = UploadPhase::Uploaded;
                PubStage::CheckAfterUploaded
            }
            (PubStage::CheckAfterUploaded, Outcome::Ok) => {
                if self.just_uploaded {
                    PubStage::InspectDest
                } else {
                    PubStage::InspectTempResumed
                }
            }
            (PubStage::InspectTempResumed, Outcome::RemoteInspected { state }) => {
                if state != RemoteState::Match {
                    return Ok(PubTick::Fail("review_required".into()));
                }
                PubStage::CheckAfterInspectTempResumed
            }
            (PubStage::CheckAfterInspectTempResumed, Outcome::Ok) => PubStage::InspectDest,
            (PubStage::InspectDest, Outcome::RemoteInspected { state }) => {
                if state != RemoteState::Missing {
                    return Ok(PubTick::Fail("conflict".into()));
                }
                PubStage::CheckAfterInspectDest
            }
            (PubStage::CheckAfterInspectDest, Outcome::Ok) => {
                if self.job.phase == UploadPhase::Uploaded {
                    PubStage::AdvanceMoving
                } else {
                    PubStage::MoveNoOverwrite
                }
            }
            (PubStage::AdvanceMoving, Outcome::Ok) => {
                self.job.phase = UploadPhase::Moving;
                PubStage::MoveNoOverwrite
            }
            // ACK MUST persist before checking context cancellation.
            (PubStage::MoveNoOverwrite, Outcome::Ok) => PubStage::AdvanceMoved,
            (PubStage::AdvanceMoved, Outcome::Ok) => {
                self.job.phase = UploadPhase::Moved;
                PubStage::CheckAfterMoved
            }
            (PubStage::CheckAfterMoved, Outcome::Ok) => PubStage::InspectDestFinal,
            (PubStage::InspectDestFinal, Outcome::RemoteInspected { state }) => {
                if state != RemoteState::Match {
                    return Ok(PubTick::Fail("review_required".into()));
                }
                PubStage::CheckBeforeComplete
            }
            (PubStage::CheckBeforeComplete, Outcome::Ok) => PubStage::ValidateBeforeComplete,
            (PubStage::ValidateBeforeComplete, Outcome::Ok) => PubStage::CompleteJob,
            (PubStage::CompleteJob, Outcome::Ok) => {
                self.job.phase = UploadPhase::Completed;
                return Ok(PubTick::Done(self.job.clone()));
            }
            (_, Outcome::Failed { code }) => return Ok(PubTick::Fail(code)),
            _ => return Err(EngineError::invalid_request()),
        };
        self.stage = next;
        Ok(PubTick::Emit(self.current_command()))
    }
}
