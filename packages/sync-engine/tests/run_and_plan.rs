use kloda_sync_engine::{
    ACCESS_RETRY_DELAY_MS, ClockSample, DestinationFamily, DestinationPlanInput, OS_RETRY_DELAY_MS,
    RetryEvaluation, RunPhase, ScheduleAdvance, SyncPlan, SyncRun, defer_plan, finish_plan,
    settle_plans,
};

const TARGET_A: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA";
const TARGET_B: &str = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbA";
const TARGET_PC: &str = "cccccccccccccccccccccA";
const RUN_ID_1: &str = "11111111-2222-4333-8444-555555555555";
const RUN_ID_2: &str = "22222222-3333-4444-8555-666666666666";

fn clock(now_ms: i64, uptime_ms: i64, boot: Option<&str>) -> ClockSample {
    ClockSample {
        now_ms,
        uptime_ms,
        boot_id: boot.map(str::to_string),
    }
}

fn new_run(family: DestinationFamily, target: &str, id: &str) -> SyncRun {
    SyncRun {
        id: id.into(),
        family,
        target: target.into(),
        binding: "bind".into(),
        automatic: true,
        occurrence_ms: 1_000,
        phase: RunPhase::Running,
        attempts: 1,
        os_attempts: 1,
        error: None,
        retry_at_ms: None,
        retry_uptime_ms: None,
        boot_id: None,
    }
}

#[test]
fn run_access_and_os_retries_are_capped_independently_at_five() {
    let mut r = new_run(DestinationFamily::CloudDav, TARGET_A, RUN_ID_1);
    let mut now = 10_000;
    let mut up = 5_000;
    for expected_attempts in 2..=5 {
        let waiting = r
            .fail("connection_unavailable", &clock(now, up, Some("boot-1")))
            .unwrap();
        assert_eq!(waiting.phase, RunPhase::Waiting);
        assert_eq!(waiting.retry_at_ms, Some(now + ACCESS_RETRY_DELAY_MS));
        assert_eq!(waiting.retry_uptime_ms, Some(up + ACCESS_RETRY_DELAY_MS));
        assert_eq!(
            waiting
                .evaluate_retry(&clock(now + 1000, up + 1000, Some("boot-1")))
                .unwrap(),
            RetryEvaluation::NotDue {
                remaining_ms: ACCESS_RETRY_DELAY_MS - 1000
            }
        );
        let RetryEvaluation::Ready { run: next } = waiting
            .evaluate_retry(&clock(
                now + ACCESS_RETRY_DELAY_MS,
                up + ACCESS_RETRY_DELAY_MS,
                Some("boot-1"),
            ))
            .unwrap()
        else {
            panic!("expected ready");
        };
        assert_eq!(next.attempts, expected_attempts);
        assert_eq!(next.os_attempts, 1);
        r = next;
        now += ACCESS_RETRY_DELAY_MS;
        up += ACCESS_RETRY_DELAY_MS;
    }
    let exhausted = r
        .fail("connection_unavailable", &clock(now, up, Some("boot-1")))
        .unwrap();
    assert_eq!(exhausted.phase, RunPhase::Exhausted);
    assert_eq!(exhausted.attempts, 5);

    // OS retry cap is independent
    let mut lan = new_run(DestinationFamily::LanSmb, TARGET_A, RUN_ID_2);
    for _ in 0..4 {
        let w = lan
            .fail("os_interrupted", &clock(now, up, Some("boot-1")))
            .unwrap();
        assert_eq!(w.retry_uptime_ms, Some(up + OS_RETRY_DELAY_MS));
        let RetryEvaluation::Ready { run: next } = w
            .evaluate_retry(&clock(
                now + OS_RETRY_DELAY_MS,
                up + OS_RETRY_DELAY_MS,
                Some("boot-1"),
            ))
            .unwrap()
        else {
            panic!("expected ready");
        };
        lan = next;
        now += OS_RETRY_DELAY_MS;
        up += OS_RETRY_DELAY_MS;
    }
    assert_eq!(lan.os_attempts, 5);
    assert_eq!(lan.attempts, 1);
    assert_eq!(
        lan.fail("credential_locked", &clock(now, up, Some("boot-1")))
            .unwrap()
            .phase,
        RunPhase::Exhausted
    );
}

#[test]
fn run_reboot_and_rollback_rearm_without_incrementing_attempts() {
    let r = new_run(DestinationFamily::CloudDav, TARGET_A, RUN_ID_1);
    let w = r
        .fail(
            "connection_unavailable",
            &clock(10_000, 50_000, Some("boot-1")),
        )
        .unwrap();

    // Boot ID changed
    let RetryEvaluation::Rearmed { run: after_reboot } = w
        .evaluate_retry(&clock(20_000, 1_000, Some("boot-2")))
        .unwrap()
    else {
        panic!("expected rearmed on reboot");
    };
    assert_eq!(after_reboot.attempts, 1);
    assert_eq!(after_reboot.boot_id.as_deref(), Some("boot-2"));
    assert_eq!(
        after_reboot.retry_uptime_ms,
        Some(1_000 + ACCESS_RETRY_DELAY_MS)
    );

    // Monotonic uptime rolled back below retry_uptime - delay
    let RetryEvaluation::Rearmed {
        run: after_rollback,
    } = w
        .evaluate_retry(&clock(20_000, 40_000, Some("boot-1")))
        .unwrap()
    else {
        panic!("expected rearmed on rollback");
    };
    assert_eq!(after_rollback.attempts, 1);
    assert_eq!(
        after_rollback.retry_uptime_ms,
        Some(40_000 + ACCESS_RETRY_DELAY_MS)
    );
}

#[test]
fn run_missing_boot_overflow_pause_and_pc_desktop_semantics() {
    let r = new_run(DestinationFamily::CloudDav, TARGET_A, RUN_ID_1);
    let no_boot = r
        .fail("connection_unavailable", &clock(100, 100, None))
        .unwrap();
    assert_eq!(no_boot.phase, RunPhase::Exhausted);
    assert_eq!(no_boot.error.as_deref(), Some("retry_clock_unavailable"));

    assert_eq!(
        r.fail("connection_unavailable", &clock(i64::MAX, 100, Some("b")))
            .unwrap_err()
            .code,
        "retry_clock_unavailable"
    );

    let user_paused = r.fail("user_pause", &clock(100, 100, Some("b"))).unwrap();
    assert_eq!(user_paused.phase, RunPhase::Paused);
    assert_eq!(
        user_paused.resume_from_user_pause().unwrap().phase,
        RunPhase::Running
    );

    // Cloud/LAN must reject resuming cancelled/target_pause/settings_changed
    for code in ["cancelled", "target_pause", "settings_changed"] {
        let p = r.fail(code, &clock(100, 100, Some("b"))).unwrap();
        assert_eq!(p.resume_from_user_pause().unwrap_err().code, "paused");
    }

    // Invalid error codes fail closed
    assert!(r.fail("", &clock(100, 100, Some("b"))).is_err());
    assert!(r.fail("bad\0code", &clock(100, 100, Some("b"))).is_err());
    assert!(
        r.fail(&"x".repeat(129), &clock(100, 100, Some("b")))
            .is_err()
    );

    let pc = new_run(DestinationFamily::PcDesktop, TARGET_PC, "plan");
    assert!(pc.validate().is_ok());
    let pc_paused = pc.fail("cancelled", &clock(100, 100, Some("b"))).unwrap();
    assert_eq!(
        pc_paused.resume_from_user_pause().unwrap().phase,
        RunPhase::Running
    );
    let pc_settings = pc
        .fail("settings_changed", &clock(100, 100, Some("b")))
        .unwrap();
    assert_eq!(
        pc_settings.resume_from_user_pause().unwrap_err().code,
        "paused"
    );
    assert_eq!(
        pc.fail("bad_error", &clock(100, 100, Some("b")))
            .unwrap()
            .phase,
        RunPhase::Exhausted
    );
    assert_eq!(
        r.fail("bad_error", &clock(100, 100, Some("b")))
            .unwrap()
            .phase,
        RunPhase::NeedsAttention
    );
}

#[test]
fn settle_plans_picks_earliest_due_and_target_and_skips_active_lease() {
    let now = clock(100_000, 50_000, Some("boot-1"));
    let running_a = new_run(DestinationFamily::CloudDav, TARGET_A, RUN_ID_1);
    let plan_a = SyncPlan {
        target: TARGET_A.into(),
        binding: "bind".into(),
        occurrence_ms: 1_000,
        due_ms: 1_000,
        run_id: Some(RUN_ID_1.into()),
    };
    let plan_b = SyncPlan {
        target: TARGET_B.into(),
        binding: "bind".into(),
        occurrence_ms: 5_000,
        due_ms: 5_000,
        run_id: None,
    };

    // Active lease on A excludes A from selection
    let out = settle_plans(
        &[
            DestinationPlanInput {
                family: DestinationFamily::CloudDav,
                target: TARGET_A.into(),
                binding: "bind".into(),
                existing_plan: Some(plan_a.clone()),
                existing_run: Some(running_a.clone()),
                is_active_lease: true,
                schedule: ScheduleAdvance::Live {
                    min_period_ms: 900_000,
                },
            },
            DestinationPlanInput {
                family: DestinationFamily::CloudDav,
                target: TARGET_B.into(),
                binding: "bind".into(),
                existing_plan: Some(plan_b.clone()),
                existing_run: None,
                is_active_lease: false,
                schedule: ScheduleAdvance::Live {
                    min_period_ms: 900_000,
                },
            },
        ],
        &now,
        false,
    )
    .unwrap();
    assert_eq!(out.selected_target.as_deref(), Some(TARGET_B));
    assert!(out.destinations[0].effective_plan.is_none());

    // Dangling Running run on A (no active lease) transitions to os_interrupted waiting
    let dangling = settle_plans(
        &[DestinationPlanInput {
            family: DestinationFamily::CloudDav,
            target: TARGET_A.into(),
            binding: "bind".into(),
            existing_plan: Some(plan_a.clone()),
            existing_run: Some(running_a),
            is_active_lease: false,
            schedule: ScheduleAdvance::Live {
                min_period_ms: 900_000,
            },
        }],
        &now,
        false,
    )
    .unwrap();
    assert_eq!(
        dangling.destinations[0].run_to_save.as_ref().unwrap().phase,
        RunPhase::Waiting
    );
    assert_eq!(
        dangling.destinations[0]
            .plan_to_save
            .as_ref()
            .unwrap()
            .due_ms,
        100_000 + OS_RETRY_DELAY_MS
    );

    // clock_changed re-plans future unassigned plan
    let future = SyncPlan {
        target: TARGET_B.into(),
        binding: "bind".into(),
        occurrence_ms: 500_000,
        due_ms: 500_000,
        run_id: None,
    };
    let replanned = settle_plans(
        &[DestinationPlanInput {
            family: DestinationFamily::CloudDav,
            target: TARGET_B.into(),
            binding: "bind".into(),
            existing_plan: Some(future),
            existing_run: None,
            is_active_lease: false,
            schedule: ScheduleAdvance::Scheduled {
                next_from_now_ms: 120_000,
                next_after_occurrence_ms: None,
            },
        }],
        &now,
        true,
    )
    .unwrap();
    assert_eq!(replanned.selected_plan.as_ref().unwrap().due_ms, 120_000);

    // finish_plan and defer_plan
    let finished_run = new_run(DestinationFamily::CloudDav, TARGET_A, RUN_ID_1)
        .finish(true, &now)
        .unwrap();
    let next_plan = finish_plan(
        &plan_a,
        &finished_run,
        &now,
        &ScheduleAdvance::Live { min_period_ms: 1 },
    )
    .unwrap();
    assert_eq!(next_plan.due_ms, 100_001);
    assert!(next_plan.run_id.is_none());
    assert_eq!(
        defer_plan(&plan_b, 100_000, 300_000).unwrap().due_ms,
        400_000
    );

    // Waiting run DUE in settle_plans MUST NOT mutate run to Running before lease acquisition
    let waiting_due = new_run(DestinationFamily::CloudDav, TARGET_A, RUN_ID_1)
        .fail(
            "connection_unavailable",
            &clock(10_000, 10_000, Some("boot-1")),
        )
        .unwrap();
    let due_clock = clock(100_000, 100_000, Some("boot-1"));
    let due_out = settle_plans(
        &[DestinationPlanInput {
            family: DestinationFamily::CloudDav,
            target: TARGET_A.into(),
            binding: "bind".into(),
            existing_plan: Some(plan_a.clone()),
            existing_run: Some(waiting_due.clone()),
            is_active_lease: false,
            schedule: ScheduleAdvance::Live {
                min_period_ms: 900_000,
            },
        }],
        &due_clock,
        false,
    )
    .unwrap();
    assert!(due_out.destinations[0].run_to_save.is_none());
    assert_eq!(
        due_out.destinations[0]
            .plan_to_save
            .as_ref()
            .unwrap()
            .due_ms,
        100_000
    );

    // Waiting run REBOOTED in settle_plans rearms run AND updates plan.due_ms
    let reboot_clock = clock(100_000, 1_000, Some("boot-2"));
    let rearm_out = settle_plans(
        &[DestinationPlanInput {
            family: DestinationFamily::CloudDav,
            target: TARGET_A.into(),
            binding: "bind".into(),
            existing_plan: Some(plan_a.clone()),
            existing_run: Some(waiting_due),
            is_active_lease: false,
            schedule: ScheduleAdvance::Live {
                min_period_ms: 900_000,
            },
        }],
        &reboot_clock,
        false,
    )
    .unwrap();
    assert_eq!(
        rearm_out.destinations[0]
            .run_to_save
            .as_ref()
            .unwrap()
            .boot_id
            .as_deref(),
        Some("boot-2")
    );
    assert_eq!(
        rearm_out.destinations[0]
            .plan_to_save
            .as_ref()
            .unwrap()
            .due_ms,
        100_000 + ACCESS_RETRY_DELAY_MS
    );

    // Mismatched plan.run_id != existing_run.id fails closed
    let mismatched_plan = SyncPlan {
        run_id: Some(RUN_ID_2.into()),
        ..plan_a
    };
    assert_eq!(
        settle_plans(
            &[DestinationPlanInput {
                family: DestinationFamily::CloudDav,
                target: TARGET_A.into(),
                binding: "bind".into(),
                existing_plan: Some(mismatched_plan),
                existing_run: Some(new_run(DestinationFamily::CloudDav, TARGET_A, RUN_ID_1)),
                is_active_lease: false,
                schedule: ScheduleAdvance::Live {
                    min_period_ms: 900_000
                },
            }],
            &due_clock,
            false,
        )
        .unwrap_err()
        .code,
        "outcome_unknown"
    );
}
