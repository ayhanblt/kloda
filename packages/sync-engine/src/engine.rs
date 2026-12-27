//! Unified Sans-IO session driver with monotonic `command_id` and idempotent `next_action`.

use crate::cloud_execute::CloudExecuteSession;
use crate::cloud_review::CloudReviewSession;
use crate::cloud_session::{CloudPublishSession, SessionTick};
use crate::lan_session::LanPublishSession;
use crate::protocol::{
    Command, EngineStep, FinishedResult, Outcome, OutcomeEnvelope, SessionConfig,
};
use crate::scheduler::BatchScheduler;
use crate::types::EngineError;

enum SessionKind {
    CloudPublish(Box<CloudPublishSession>),
    CloudExecute(Box<CloudExecuteSession>),
    CloudReview(Box<CloudReviewSession>),
    LanPublish(Box<LanPublishSession>),
    Batch(Box<BatchScheduler>),
}

pub struct EngineSession {
    kind: SessionKind,
    pending_command_id: u64,
    current_step: EngineStep,
    terminated: bool,
}

impl EngineSession {
    pub fn create(config: SessionConfig) -> Result<Self, EngineError> {
        let (kind, first_cmd) = match config {
            SessionConfig::CloudPublish(cfg) => {
                let s = CloudPublishSession::new(cfg)?;
                let cmd = s.current_command();
                (SessionKind::CloudPublish(Box::new(s)), cmd)
            }
            SessionConfig::CloudExecute(cfg) => {
                let s = CloudExecuteSession::new(cfg)?;
                let cmd = s.current_command();
                (SessionKind::CloudExecute(Box::new(s)), cmd)
            }
            SessionConfig::CloudReview(cfg) => {
                let s = CloudReviewSession::new(cfg)?;
                let cmd = s.current_command();
                (SessionKind::CloudReview(Box::new(s)), cmd)
            }
            SessionConfig::LanSessionPublish(cfg) => {
                let s = LanPublishSession::new(cfg)?;
                let cmd = s.current_command();
                (SessionKind::LanPublish(Box::new(s)), cmd)
            }
            SessionConfig::BatchScheduler(cfg) => {
                let s = BatchScheduler::new(cfg.family, cfg.max_concurrency);
                (SessionKind::Batch(Box::new(s)), Command::AwaitBatchEvent)
            }
        };
        Ok(Self {
            kind,
            pending_command_id: 1,
            current_step: EngineStep::Command {
                command_id: 1,
                command: Box::new(first_cmd),
            },
            terminated: false,
        })
    }

    /// Idempotent peek: returns the exact same pending step until `report_outcome` advances state.
    pub fn next_action(&self) -> &EngineStep {
        &self.current_step
    }

    pub fn is_terminated(&self) -> bool {
        self.terminated
    }

    pub fn report_outcome(&mut self, envelope: OutcomeEnvelope) -> Result<(), EngineError> {
        if self.terminated || envelope.command_id != self.pending_command_id {
            return Err(EngineError::invalid_request());
        }

        let expecting_dispatch = matches!(
            &self.current_step,
            EngineStep::Command { command, .. } if matches!(command.as_ref(), Command::DispatchBatch { .. })
        );
        let tick = match &mut self.kind {
            SessionKind::CloudPublish(s) => s.apply(envelope.outcome)?,
            SessionKind::CloudExecute(s) => s.apply(envelope.outcome)?,
            SessionKind::CloudReview(s) => s.apply(envelope.outcome)?,
            SessionKind::LanPublish(s) => s.apply(envelope.outcome)?,
            SessionKind::Batch(scheduler) => {
                Self::step_batch(scheduler, expecting_dispatch, envelope.outcome)?
            }
        };

        match tick {
            SessionTick::Emit(command) => {
                self.pending_command_id = self
                    .pending_command_id
                    .checked_add(1)
                    .ok_or_else(EngineError::invalid_request)?;
                self.current_step = EngineStep::Command {
                    command_id: self.pending_command_id,
                    command,
                };
            }
            SessionTick::Finish(result) => {
                self.terminated = true;
                self.current_step = EngineStep::Finished { result };
            }
            SessionTick::Fail { code, job_id } => {
                self.terminated = true;
                self.current_step = EngineStep::Failed { code, job_id };
            }
        }
        Ok(())
    }

    fn step_batch(
        scheduler: &mut BatchScheduler,
        expecting_dispatch: bool,
        outcome: Outcome,
    ) -> Result<SessionTick, EngineError> {
        if expecting_dispatch {
            if !matches!(outcome, Outcome::BatchDispatched) {
                return Err(EngineError::invalid_request());
            }
        } else {
            match outcome {
                Outcome::BatchEnqueue { tickets } => scheduler.enqueue(tickets)?,
                Outcome::BatchItemDone {
                    item_id,
                    error_code,
                } => scheduler.complete_item(&item_id, error_code.as_deref())?,
                Outcome::BatchEndOfInput => scheduler.mark_end_of_input(),
                _ => return Err(EngineError::invalid_request()),
            }
        }

        let dispatchable = scheduler.pop_dispatchable();
        if !dispatchable.is_empty() {
            return Ok(SessionTick::Emit(Box::new(Command::DispatchBatch {
                item_ids: dispatchable,
            })));
        }
        if scheduler.is_drained() {
            return if let Some(code) = scheduler.fatal_error() {
                Ok(SessionTick::Fail {
                    code: code.to_string(),
                    job_id: None,
                })
            } else {
                Ok(SessionTick::Finish(FinishedResult::BatchResult(
                    scheduler.summary(),
                )))
            };
        }
        Ok(SessionTick::Emit(Box::new(Command::AwaitBatchEvent)))
    }
}
