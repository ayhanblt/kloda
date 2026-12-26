use kloda_sync_engine::{
    BatchScheduler, BatchSchedulerConfig, Command, DestinationFamily, EngineSession, EngineStep,
    FinishedResult, HEAVY_THRESHOLD_BYTES, LanPriorState, LanPublishInput, Outcome,
    OutcomeEnvelope, RemoteVerifyStatus, SessionConfig, WorkTicket,
};

const TARGET: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA";
const JOB_ID: &str = "11111111-2222-4333-8444-555555555555";
const PRIOR_ID: &str = "99999999-8888-4777-8666-555555555555";

fn lan_cfg(reuse_known: bool, allow_pre_ack_retry: bool) -> LanPublishInput {
    LanPublishInput {
        family: DestinationFamily::LanSftp,
        job_id: JOB_ID.into(),
        target: TARGET.into(),
        binding: "bind-lan".into(),
        reuse_known,
        already_inserted: false,
        allow_pre_ack_retry,
        has_open_session: true,
    }
}

fn step_reply(session: &mut EngineSession, outcome: Outcome) -> EngineStep {
    let cid = match session.next_action() {
        EngineStep::Command { command_id, .. } => *command_id,
        other => panic!("expected command, got {other:?}"),
    };
    session
        .report_outcome(OutcomeEnvelope {
            command_id: cid,
            outcome,
        })
        .unwrap();
    session.next_action().clone()
}

fn cmd_of(step: &EngineStep) -> &Command {
    match step {
        EngineStep::Command { command, .. } => command.as_ref(),
        other => panic!("expected command, got {other:?}"),
    }
}

#[test]
fn lan_family_guard_and_pre_ack_single_retry_fence() {
    let mut bad = lan_cfg(false, true);
    bad.family = DestinationFamily::CloudDav;
    assert!(EngineSession::create(SessionConfig::LanSessionPublish(bad)).is_err());

    let mut s =
        EngineSession::create(SessionConfig::LanSessionPublish(lan_cfg(false, true))).unwrap();
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::InsertLanJob { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::ExecuteLanTransfer { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            Outcome::LanTransferFailed {
                native_code: 8,
                had_wire_ack: false
            }
        )),
        Command::CloseLanSession
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::OpenLanSession { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::ExecuteLanTransfer { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            Outcome::LanTransferFailed {
                native_code: 8,
                had_wire_ack: false
            }
        )),
        Command::MarkLanIssue { native_code: 8, .. }
    ));
    assert!(
        matches!(step_reply(&mut s, Outcome::Ok), EngineStep::Failed { code, .. } if code == "native_8")
    );

    let mut s2 =
        EngineSession::create(SessionConfig::LanSessionPublish(lan_cfg(false, true))).unwrap();
    step_reply(&mut s2, Outcome::Ok);
    step_reply(&mut s2, Outcome::Ok);
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s2,
            Outcome::LanTransferFailed {
                native_code: 8,
                had_wire_ack: true
            }
        )),
        Command::MarkLanIssue { native_code: 8, .. }
    ));
}

#[test]
fn lan_known_completed_uses_prior_job_id_and_checks_context() {
    let mut s =
        EngineSession::create(SessionConfig::LanSessionPublish(lan_cfg(true, false))).unwrap();
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CheckLanPriorState { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::LanPrior { state: LanPriorState::KnownCompleted { job_id: PRIOR_ID.into() } })),
        Command::VerifyRemoteCompleted { job_id } if job_id == PRIOR_ID
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::RemoteVerified { status: RemoteVerifyStatus::Verified })),
        Command::ValidateSource { job_id } if job_id.as_deref() == Some(PRIOR_ID)
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::RecordLanVerification { job_id, mismatch: false } if job_id == PRIOR_ID
    ));
    assert!(matches!(
        step_reply(&mut s, Outcome::Ok),
        EngineStep::Finished { result: FinishedResult::LanPublished { job_id, reused_known: true, retried_once: false } } if job_id == PRIOR_ID
    ));

    // Unresolved returns prior job_id
    let mut s2 =
        EngineSession::create(SessionConfig::LanSessionPublish(lan_cfg(true, false))).unwrap();
    step_reply(&mut s2, Outcome::Ok);
    assert!(matches!(
        step_reply(&mut s2, Outcome::LanPrior { state: LanPriorState::Unresolved { job_id: PRIOR_ID.into() } }),
        EngineStep::Failed { code, job_id } if code == "review_required" && job_id.as_deref() == Some(PRIOR_ID)
    ));
}

#[test]
fn batch_scheduler_exact_threshold_barrier_pairing_and_fatal_drain() {
    let mut pool = BatchScheduler::new(DestinationFamily::CloudDav, 3);
    pool.enqueue(vec![
        WorkTicket {
            item_id: "exact16".into(),
            conflict_keys: vec![],
            size_bytes: HEAVY_THRESHOLD_BYTES,
            is_heavy_hint: false,
        },
        WorkTicket {
            item_id: "hint_heavy".into(),
            conflict_keys: vec![],
            size_bytes: 0,
            is_heavy_hint: true,
        },
        WorkTicket {
            item_id: "after".into(),
            conflict_keys: vec![],
            size_bytes: 1,
            is_heavy_hint: false,
        },
    ])
    .unwrap();
    // Exact 16 MiB is light; hint_heavy acts as barrier so `after` waits.
    assert_eq!(pool.pop_dispatchable(), vec!["exact16"]);
    assert!(pool.pop_dispatchable().is_empty());
    pool.complete_item("exact16", None).unwrap();
    assert_eq!(pool.pop_dispatchable(), vec!["hint_heavy"]);
    assert!(pool.pop_dispatchable().is_empty());
    pool.complete_item("hint_heavy", None).unwrap();
    assert_eq!(pool.pop_dispatchable(), vec!["after"]);
    pool.complete_item("after", None).unwrap();
    pool.mark_end_of_input();
    assert!(pool.is_drained());

    // Strict command/outcome pairing in EngineSession
    let mut s = EngineSession::create(SessionConfig::BatchScheduler(BatchSchedulerConfig {
        family: DestinationFamily::CloudDav,
        max_concurrency: 2,
    }))
    .unwrap();
    // BatchDispatched while awaiting AwaitBatchEvent fails closed.
    assert!(
        s.report_outcome(OutcomeEnvelope {
            command_id: 1,
            outcome: Outcome::BatchDispatched
        })
        .is_err()
    );
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::BatchEnqueue {
            tickets: vec![
                WorkTicket { item_id: "i1".into(), conflict_keys: vec![], size_bytes: 10, is_heavy_hint: false },
                WorkTicket { item_id: "i2".into(), conflict_keys: vec![], size_bytes: 10, is_heavy_hint: false },
                WorkTicket { item_id: "i3".into(), conflict_keys: vec![], size_bytes: 10, is_heavy_hint: false },
            ],
        })),
        Command::DispatchBatch { item_ids } if item_ids == &vec!["i1".to_string(), "i2".to_string()]
    ));
    // Non-BatchDispatched while awaiting DispatchBatch fails closed.
    assert!(
        s.report_outcome(OutcomeEnvelope {
            command_id: 2,
            outcome: Outcome::BatchEndOfInput
        })
        .is_err()
    );
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::BatchDispatched)),
        Command::AwaitBatchEvent
    ));
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            Outcome::BatchItemDone {
                item_id: "i1".into(),
                error_code: Some("connection_unavailable".into())
            }
        )),
        Command::AwaitBatchEvent
    ));
    assert!(matches!(
        step_reply(&mut s, Outcome::BatchItemDone { item_id: "i2".into(), error_code: None }),
        EngineStep::Failed { code, .. } if code == "connection_unavailable"
    ));

    // Empty batch completes cleanly
    let mut empty = EngineSession::create(SessionConfig::BatchScheduler(BatchSchedulerConfig {
        family: DestinationFamily::CloudDav,
        max_concurrency: 2,
    }))
    .unwrap();
    assert!(matches!(
        step_reply(&mut empty, Outcome::BatchEndOfInput),
        EngineStep::Finished { result: FinishedResult::BatchResult(summary) } if summary.completed_count == 0
    ));
}
