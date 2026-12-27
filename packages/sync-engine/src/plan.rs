//! Sequential multi-destination plan settlement (ADR0023 / ADR0027 §4).

pub use crate::plan_types::{
    DestinationPlanInput, ScheduleAdvance, SettlePlansOutput, SettledDestination, SyncPlan,
};
use crate::run::{RetryEvaluation, RunPhase, SyncRun};
use crate::types::{ClockSample, EngineError};
use crate::validation::{validate_bounded_text, validate_target_id};

pub fn settle_plans(
    inputs: &[DestinationPlanInput],
    clock: &ClockSample,
    clock_changed: bool,
) -> Result<SettlePlansOutput, EngineError> {
    if clock.now_ms < 0 || clock.uptime_ms < 0 {
        return Err(EngineError::retry_clock_unavailable());
    }
    let mut destinations = Vec::with_capacity(inputs.len());
    let mut best: Option<(i64, String, SyncPlan)> = None;

    for input in inputs {
        let settled = settle_one(input, clock, clock_changed)?;
        if let Some(ref plan) = settled.effective_plan {
            let key = (plan.due_ms, plan.target.clone());
            if best
                .as_ref()
                .is_none_or(|(bd, bt, _)| key < (*bd, bt.clone()))
            {
                best = Some((plan.due_ms, plan.target.clone(), plan.clone()));
            }
        }
        destinations.push(settled);
    }

    let (selected_target, selected_plan) = match best {
        Some((_, target, plan)) => (Some(target), Some(plan)),
        None => (None, None),
    };
    Ok(SettlePlansOutput {
        destinations,
        selected_target,
        selected_plan,
    })
}

fn settle_one(
    input: &DestinationPlanInput,
    clock: &ClockSample,
    clock_changed: bool,
) -> Result<SettledDestination, EngineError> {
    validate_target_id(input.family, &input.target)?;
    validate_bounded_text(&input.binding, 4096)?;

    let mut plan_to_save: Option<SyncPlan> = None;
    let mut expected_plan: Option<SyncPlan> = None;
    let mut run_to_save: Option<SyncRun> = None;

    let mut plan = match input
        .existing_plan
        .as_ref()
        .filter(|p| p.binding == input.binding && p.target == input.target)
    {
        Some(old) => {
            old.validate(input.family)?;
            old.clone()
        }
        None => {
            let due = input.schedule.initial_due(clock.now_ms)?;
            let fresh = SyncPlan {
                target: input.target.clone(),
                binding: input.binding.clone(),
                occurrence_ms: due,
                due_ms: due,
                run_id: None,
            };
            plan_to_save = Some(fresh.clone());
            fresh
        }
    };

    let mut active_lease = false;
    if plan.run_id.is_some() {
        if let Some(mut run) = input.existing_run.clone() {
            run.validate()?;
            if plan.run_id.as_deref() != Some(run.id.as_str())
                || run.target != plan.target
                || run.binding != plan.binding
                || !run.automatic
                || run.occurrence_ms != plan.occurrence_ms
            {
                return Err(EngineError::outcome_unknown());
            }
            if input.is_active_lease {
                active_lease = true;
            } else {
                if run.phase == RunPhase::Running {
                    run = run.fail("os_interrupted", clock)?;
                    run_to_save = Some(run.clone());
                }
                if run.phase == RunPhase::Waiting {
                    let new_due = match run.evaluate_retry(clock)? {
                        RetryEvaluation::Rearmed { run: next } => {
                            run = next;
                            run_to_save = Some(run.clone());
                            run.retry_uptime_ms
                                .map(|up| {
                                    clock
                                        .now_ms
                                        .checked_add((up - clock.uptime_ms).max(0))
                                        .ok_or_else(EngineError::retry_clock_unavailable)
                                })
                                .transpose()?
                        }
                        RetryEvaluation::Ready { .. } => {
                            // Keep run Waiting until an execution lease is actually claimed.
                            Some(clock.now_ms)
                        }
                        RetryEvaluation::NotDue { remaining_ms } => Some(
                            clock
                                .now_ms
                                .checked_add(remaining_ms)
                                .ok_or_else(EngineError::retry_clock_unavailable)?,
                        ),
                        RetryEvaluation::NotWaiting => None,
                    };
                    if let Some(revised_due) = new_due
                        && revised_due != plan.due_ms
                    {
                        expected_plan.get_or_insert_with(|| plan.clone());
                        plan.due_ms = revised_due;
                        plan_to_save = Some(plan.clone());
                    }
                }
                let paused_resumable = match input.family {
                    crate::types::DestinationFamily::PcDesktop => {
                        run.error.as_deref() != Some("settings_changed")
                    }
                    _ => run.error.as_deref() == Some("user_pause"),
                };
                let advance = matches!(
                    run.phase,
                    RunPhase::Finished | RunPhase::NeedsAttention | RunPhase::Exhausted
                ) || (run.phase == RunPhase::Paused && !paused_resumable);
                if advance {
                    let due = input
                        .schedule
                        .next_after(clock.now_ms, plan.occurrence_ms)?;
                    expected_plan.get_or_insert_with(|| plan.clone());
                    plan = SyncPlan {
                        target: plan.target.clone(),
                        binding: plan.binding.clone(),
                        occurrence_ms: due,
                        due_ms: due,
                        run_id: None,
                    };
                    plan_to_save = Some(plan.clone());
                }
            }
        }
    } else if clock_changed && plan.due_ms > clock.now_ms {
        let due = input.schedule.initial_due(clock.now_ms)?;
        expected_plan.get_or_insert_with(|| plan.clone());
        plan.occurrence_ms = due;
        plan.due_ms = due;
        plan_to_save = Some(plan.clone());
    }

    Ok(SettledDestination {
        target: input.target.clone(),
        plan_to_save,
        expected_plan,
        run_to_save,
        effective_plan: if active_lease { None } else { Some(plan) },
    })
}

pub fn finish_plan(
    plan: &SyncPlan,
    result_run: &SyncRun,
    clock: &ClockSample,
    schedule: &ScheduleAdvance,
) -> Result<SyncPlan, EngineError> {
    plan.validate(result_run.family)?;
    result_run.validate()?;
    match result_run.phase {
        RunPhase::Waiting => {
            let retry_uptime = result_run
                .retry_uptime_ms
                .ok_or_else(EngineError::outcome_unknown)?;
            let remaining = (retry_uptime - clock.uptime_ms).max(0);
            let due = clock
                .now_ms
                .checked_add(remaining)
                .ok_or_else(EngineError::retry_clock_unavailable)?;
            Ok(SyncPlan {
                due_ms: due,
                ..plan.clone()
            })
        }
        RunPhase::Paused => Ok(plan.clone()),
        _ => {
            let due = schedule.next_after(clock.now_ms, plan.occurrence_ms)?;
            Ok(SyncPlan {
                target: plan.target.clone(),
                binding: plan.binding.clone(),
                occurrence_ms: due,
                due_ms: due,
                run_id: None,
            })
        }
    }
}

pub fn defer_plan(plan: &SyncPlan, now_ms: i64, defer_ms: i64) -> Result<SyncPlan, EngineError> {
    if now_ms < 0 || defer_ms < 0 {
        return Err(EngineError::retry_clock_unavailable());
    }
    let due = now_ms
        .checked_add(defer_ms)
        .ok_or_else(EngineError::retry_clock_unavailable)?;
    Ok(SyncPlan {
        due_ms: due,
        ..plan.clone()
    })
}
