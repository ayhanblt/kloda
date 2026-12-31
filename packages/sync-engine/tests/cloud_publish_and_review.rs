use kloda_sync_engine::{
    CloudPublishInput, CloudReviewInput, Command, DestinationFamily, EngineSession, EngineStep,
    FinishedResult, Outcome, OutcomeEnvelope, RemoteState, ReviewAction, SessionConfig, UploadKind,
    UploadPhase, UploadRecord,
};

const TARGET: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA";
const SOURCE: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const JOB_ID: &str = "11111111-2222-4333-8444-555555555555";
const SNAP_ID: &str = "bbbbbbbbbbbbbbbbbbbbbA";

fn publish_cfg(freshly_prepared: bool) -> CloudPublishInput {
    CloudPublishInput {
        family: DestinationFamily::CloudDav,
        target: TARGET.into(),
        binding: "bind-1".into(),
        source: SOURCE.into(),
        reference: "content://doc/1".into(),
        relative_path: "Files/docs/photo.jpg".into(),
        revision: "rev-1".into(),
        sha256: TARGET.into(),
        size: 42,
        source_identity: "files:id1".into(),
        kind: UploadKind::File,
        freshly_prepared,
        reliable_revision: true,
    }
}

fn sample_job(phase: UploadPhase, issue: Option<&str>) -> UploadRecord {
    UploadRecord {
        id: JOB_ID.into(),
        target: TARGET.into(),
        binding: "bind-1".into(),
        source: SOURCE.into(),
        reference: "content://doc/1".into(),
        relative_path: "Files/docs/photo.jpg".into(),
        revision: "rev-1".into(),
        snapshot: SNAP_ID.into(),
        sha256: TARGET.into(),
        size: 42,
        phase,
        issue: issue.map(str::to_string),
        skipped: false,
        kind: Some(UploadKind::File),
        source_identity: Some("files:id1".into()),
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

fn loaded(job: UploadRecord, publication_path: Option<&str>) -> Outcome {
    Outcome::JobLoaded {
        job: Some(Box::new(job)),
        publication_path: publication_path.map(str::to_string),
    }
}

#[test]
fn fresh_cloud_publish_persists_acks_loads_job_under_lock_and_completes() {
    let mut s = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(true))).unwrap();
    assert!(matches!(cmd_of(s.next_action()), Command::CheckContext));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::LoadCandidates { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Candidates { jobs: vec![] })),
        Command::PrepareSnapshot
    ));
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            Outcome::PreparedSnapshot {
                job_id: JOB_ID.into(),
                snapshot_id: SNAP_ID.into(),
                sha256: TARGET.into(),
                size: 42
            }
        )),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::InsertJob { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::TrackRunJob { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::AcquireJobLock { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::LoadJob { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            loaded(sample_job(UploadPhase::Prepared, None), None)
        )),
        Command::CheckContext
    ));
    assert!(
        matches!(cmd_of(&step_reply(&mut s, Outcome::Ok)), Command::InspectRemote { path, .. } if path.contains(".kloda-upload-"))
    );
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            Outcome::RemoteInspected {
                state: RemoteState::Missing
            }
        )),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::UploadTemp { .. }
    ));
    // UploadTemp ACK persists BEFORE CheckContext.
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::AdvanceJobPhase {
            from: UploadPhase::Prepared,
            to: UploadPhase::Uploaded,
            ..
        }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CheckContext
    ));
    // just_uploaded skips temp re-inspect.
    assert!(
        matches!(cmd_of(&step_reply(&mut s, Outcome::Ok)), Command::InspectRemote { path, .. } if path == "Files/docs/photo.jpg")
    );
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            Outcome::RemoteInspected {
                state: RemoteState::Missing
            }
        )),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::AdvanceJobPhase {
            from: UploadPhase::Uploaded,
            to: UploadPhase::Moving,
            ..
        }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::MoveNoOverwrite { .. }
    ));
    // MoveNoOverwrite ACK persists BEFORE CheckContext.
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::AdvanceJobPhase {
            from: UploadPhase::Moving,
            to: UploadPhase::Moved,
            ..
        }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CheckContext
    ));
    assert!(
        matches!(cmd_of(&step_reply(&mut s, Outcome::Ok)), Command::InspectRemote { path, .. } if path == "Files/docs/photo.jpg")
    );
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s,
            Outcome::RemoteInspected {
                state: RemoteState::Match
            }
        )),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::ValidateSource { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CompleteJob { .. }
    ));
    // Lock released before post-complete checks/discard/revision.
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::ReleaseJobLock { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::DiscardSnapshot { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::RecordCompletedRevision { .. }
    ));
    match step_reply(&mut s, Outcome::Ok) {
        EngineStep::Finished {
            result:
                FinishedResult::Published {
                    reused_existing: false,
                    job,
                },
        } => {
            assert_eq!(job.phase, UploadPhase::Completed);
        }
        other => panic!("expected Published, got {other:?}"),
    }
}

#[test]
fn snapshot_discard_preserves_failure_code_and_retains_on_insert_failure() {
    let mut s = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(true))).unwrap();
    step_reply(&mut s, Outcome::Ok);
    step_reply(&mut s, Outcome::Candidates { jobs: vec![] });
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::PreparedSnapshot { job_id: JOB_ID.into(), snapshot_id: SNAP_ID.into(), sha256: TARGET.into(), size: 999 })),
        Command::DiscardSnapshot { snapshot_id } if snapshot_id == SNAP_ID
    ));
    assert!(
        matches!(step_reply(&mut s, Outcome::Ok), EngineStep::Failed { code, .. } if code == "source_changed")
    );

    // CheckBeforeInsert failure preserves exact code ("cancelled").
    let mut s_cancel =
        EngineSession::create(SessionConfig::CloudPublish(publish_cfg(true))).unwrap();
    step_reply(&mut s_cancel, Outcome::Ok);
    step_reply(&mut s_cancel, Outcome::Candidates { jobs: vec![] });
    step_reply(
        &mut s_cancel,
        Outcome::PreparedSnapshot {
            job_id: JOB_ID.into(),
            snapshot_id: SNAP_ID.into(),
            sha256: TARGET.into(),
            size: 42,
        },
    );
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s_cancel,
            Outcome::Failed {
                code: "cancelled".into()
            }
        )),
        Command::DiscardSnapshot { .. }
    ));
    assert!(
        matches!(step_reply(&mut s_cancel, Outcome::Ok), EngineStep::Failed { code, .. } if code == "cancelled")
    );

    // InsertJob failure retains snapshot (insertion uncertainty).
    let mut s2 = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(true))).unwrap();
    step_reply(&mut s2, Outcome::Ok);
    step_reply(&mut s2, Outcome::Candidates { jobs: vec![] });
    step_reply(
        &mut s2,
        Outcome::PreparedSnapshot {
            job_id: JOB_ID.into(),
            snapshot_id: SNAP_ID.into(),
            sha256: TARGET.into(),
            size: 42,
        },
    );
    step_reply(&mut s2, Outcome::Ok);
    assert!(
        matches!(step_reply(&mut s2, Outcome::Failed { code: "storage_failure".into() }), EngineStep::Failed { code, .. } if code == "storage_failure")
    );
}

#[test]
fn cloud_publish_edge_cases_pending_mismatch_prelock_resume_and_reuse() {
    // Family and sha256 guards
    let mut bad_fam = publish_cfg(true);
    bad_fam.family = DestinationFamily::LanSftp;
    assert!(EngineSession::create(SessionConfig::CloudPublish(bad_fam)).is_err());
    let mut bad_sha = publish_cfg(true);
    bad_sha.sha256 = "not-base64".into();
    assert!(EngineSession::create(SessionConfig::CloudPublish(bad_sha)).is_err());

    // Pending mismatch records "settings_changed" then fails "review_required".
    let mut mm = sample_job(UploadPhase::Prepared, None);
    mm.binding = "other-bind".into();
    let mut s = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(true))).unwrap();
    step_reply(&mut s, Outcome::Ok);
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Candidates { jobs: vec![mm] })),
        Command::RecordIssue { code, skipped: false, .. } if code == "settings_changed"
    ));
    assert!(
        matches!(step_reply(&mut s, Outcome::Ok), EngineStep::Failed { code, .. } if code == "review_required")
    );

    // Pre-lock ValidateSource failure MUST NOT emit ReleaseJobLock.
    let mut s_pre = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(false))).unwrap();
    step_reply(&mut s_pre, Outcome::Ok);
    step_reply(
        &mut s_pre,
        Outcome::Candidates {
            jobs: vec![sample_job(UploadPhase::Prepared, None)],
        },
    );
    assert!(matches!(
        cmd_of(&step_reply(&mut s_pre, Outcome::Ok)),
        Command::ValidateSource { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s_pre, Outcome::Failed { code: "source_changed".into() })),
        Command::RecordIssue { code, .. } if code == "source_changed"
    ));
    assert!(
        matches!(step_reply(&mut s_pre, Outcome::Ok), EngineStep::Failed { code, .. } if code == "source_changed")
    );

    // Resumed Uploaded checks context after InspectTempResumed and honors alternate publication_path.
    let mut s_res = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(true))).unwrap();
    step_reply(&mut s_res, Outcome::Ok);
    step_reply(
        &mut s_res,
        Outcome::Candidates {
            jobs: vec![sample_job(UploadPhase::Uploaded, None)],
        },
    );
    step_reply(&mut s_res, Outcome::Ok); // TrackRunJob
    step_reply(&mut s_res, Outcome::Ok); // CheckContext
    step_reply(&mut s_res, Outcome::Ok); // AcquireJobLock
    step_reply(
        &mut s_res,
        loaded(
            sample_job(UploadPhase::Uploaded, None),
            Some("Files/docs/alt.jpg"),
        ),
    ); // LoadJob
    step_reply(&mut s_res, Outcome::Ok); // CheckContext
    assert!(
        matches!(cmd_of(s_res.next_action()), Command::InspectRemote { path, .. } if path.contains(".kloda-upload-"))
    );
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s_res,
            Outcome::RemoteInspected {
                state: RemoteState::Match
            }
        )),
        Command::CheckContext
    ));
    assert!(
        matches!(cmd_of(&step_reply(&mut s_res, Outcome::Ok)), Command::InspectRemote { path, .. } if path == "Files/docs/alt.jpg")
    );
    assert!(matches!(
        cmd_of(&step_reply(
            &mut s_res,
            Outcome::Failed {
                code: "connection_unavailable".into()
            }
        )),
        Command::ReleaseJobLock { .. }
    ));
    assert!(
        matches!(step_reply(&mut s_res, Outcome::Ok), EngineStep::Failed { code, .. } if code == "connection_unavailable")
    );

    // ReuseCompleted runs CheckContext and RecordCompletedRevision before finishing.
    let mut s_reuse =
        EngineSession::create(SessionConfig::CloudPublish(publish_cfg(true))).unwrap();
    step_reply(&mut s_reuse, Outcome::Ok);
    step_reply(
        &mut s_reuse,
        Outcome::Candidates {
            jobs: vec![sample_job(UploadPhase::Completed, None)],
        },
    );
    assert!(matches!(
        cmd_of(&step_reply(&mut s_reuse, Outcome::Ok)),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s_reuse, Outcome::Ok)),
        Command::RecordCompletedRevision { .. }
    ));
    assert!(matches!(
        step_reply(&mut s_reuse, Outcome::Ok),
        EngineStep::Finished {
            result: FinishedResult::Published {
                reused_existing: true,
                ..
            }
        }
    ));
}

#[test]
fn cloud_review_validation_lock_safety_skip_and_keep_both() {
    // KeepBoth requires valid utc_timestamp and nonce8 upfront.
    assert!(
        EngineSession::create(SessionConfig::CloudReview(CloudReviewInput {
            family: DestinationFamily::CloudDav,
            job_id: JOB_ID.into(),
            action: ReviewAction::KeepBoth,
            utc_timestamp: None,
            nonce8: None,
        }))
        .is_err()
    );

    // Skip works without utc_timestamp/nonce8 and is terminal != Completed.
    let mut skip = EngineSession::create(SessionConfig::CloudReview(CloudReviewInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
        action: ReviewAction::Skip,
        utc_timestamp: None,
        nonce8: None,
    }))
    .unwrap();
    step_reply(&mut skip, Outcome::Ok);
    step_reply(&mut skip, Outcome::Ok);
    assert!(matches!(
        cmd_of(&step_reply(
            &mut skip,
            loaded(sample_job(UploadPhase::Uploaded, Some("conflict")), None)
        )),
        Command::RecordIssue { skipped: true, .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut skip, Outcome::Ok)),
        Command::ReleaseJobLock { .. }
    ));
    assert!(matches!(
        step_reply(&mut skip, Outcome::Ok),
        EngineStep::Finished {
            result: FinishedResult::Reviewed {
                executed: false,
                skipped: true,
                ..
            }
        }
    ));

    // Corrupt publication_path in LoadJob MUST release lock and fail "outcome_unknown".
    let mut corrupt = EngineSession::create(SessionConfig::CloudReview(CloudReviewInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
        action: ReviewAction::Recheck,
        utc_timestamp: None,
        nonce8: None,
    }))
    .unwrap();
    step_reply(&mut corrupt, Outcome::Ok);
    step_reply(&mut corrupt, Outcome::Ok);
    assert!(matches!(
        cmd_of(&step_reply(
            &mut corrupt,
            loaded(
                sample_job(UploadPhase::Uploaded, Some("conflict")),
                Some("Files/../evil")
            )
        )),
        Command::ReleaseJobLock { .. }
    ));
    assert!(
        matches!(step_reply(&mut corrupt, Outcome::Ok), EngineStep::Failed { code, .. } if code == "outcome_unknown")
    );

    // KeepBoth selects conflict copy path and clears issue.
    let mut kb = EngineSession::create(SessionConfig::CloudReview(CloudReviewInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
        action: ReviewAction::KeepBoth,
        utc_timestamp: Some("20261226-120000".into()),
        nonce8: Some("deadbeef".into()),
    }))
    .unwrap();
    step_reply(&mut kb, Outcome::Ok);
    step_reply(&mut kb, Outcome::Ok);
    step_reply(
        &mut kb,
        loaded(sample_job(UploadPhase::Uploaded, Some("conflict")), None),
    );
    step_reply(&mut kb, Outcome::Ok);
    step_reply(&mut kb, Outcome::Ok);
    step_reply(
        &mut kb,
        Outcome::RemoteInspected {
            state: RemoteState::Match,
        },
    );
    step_reply(
        &mut kb,
        Outcome::RemoteInspected {
            state: RemoteState::Match,
        },
    );
    assert!(
        matches!(cmd_of(kb.next_action()), Command::InspectRemote { path, .. } if path.contains(" (Kloda 20261226-120000 aaaaaaaa deadbeef).jpg"))
    );
    step_reply(
        &mut kb,
        Outcome::RemoteInspected {
            state: RemoteState::Missing,
        },
    );
    step_reply(&mut kb, Outcome::Ok);
    assert!(
        matches!(cmd_of(kb.next_action()), Command::ChoosePublicationPath { path, .. } if path.contains(" (Kloda 20261226-120000 aaaaaaaa deadbeef).jpg"))
    );
    step_reply(&mut kb, Outcome::Ok);
    step_reply(&mut kb, Outcome::Ok);
    assert!(matches!(
        cmd_of(kb.next_action()),
        Command::ClearJobIssue { .. }
    ));
}

#[test]
fn cloud_execute_happy_path_skipped_conflict_and_busy() {
    use kloda_sync_engine::CloudExecuteInput;

    // 1. Happy path: prepared -> uploaded -> moving -> moved -> completed.
    let mut s = EngineSession::create(SessionConfig::CloudExecute(CloudExecuteInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
    }))
    .unwrap();
    assert!(matches!(
        cmd_of(s.next_action()),
        Command::AcquireJobLock { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::LoadJob { .. }
    ));
    let mut legacy = sample_job(UploadPhase::Prepared, None);
    legacy.kind = None;
    legacy.source_identity = None;
    assert!(matches!(
        cmd_of(&step_reply(&mut s, loaded(legacy, None))),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::InspectRemote { .. }
    ));
    step_reply(
        &mut s,
        Outcome::RemoteInspected {
            state: RemoteState::Missing,
        },
    );
    step_reply(&mut s, Outcome::Ok);
    assert!(matches!(
        cmd_of(s.next_action()),
        Command::UploadTemp { .. }
    ));
    // ACK MUST persist before CheckContext.
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::AdvanceJobPhase {
            from: UploadPhase::Prepared,
            to: UploadPhase::Uploaded,
            ..
        }
    ));
    step_reply(&mut s, Outcome::Ok);
    step_reply(&mut s, Outcome::Ok);
    assert!(matches!(
        cmd_of(s.next_action()),
        Command::InspectRemote { .. }
    ));
    step_reply(
        &mut s,
        Outcome::RemoteInspected {
            state: RemoteState::Missing,
        },
    );
    step_reply(&mut s, Outcome::Ok);
    assert!(matches!(
        cmd_of(s.next_action()),
        Command::AdvanceJobPhase {
            from: UploadPhase::Uploaded,
            to: UploadPhase::Moving,
            ..
        }
    ));
    step_reply(&mut s, Outcome::Ok);
    assert!(matches!(
        cmd_of(s.next_action()),
        Command::MoveNoOverwrite { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::AdvanceJobPhase {
            from: UploadPhase::Moving,
            to: UploadPhase::Moved,
            ..
        }
    ));
    step_reply(&mut s, Outcome::Ok);
    step_reply(&mut s, Outcome::Ok);
    step_reply(
        &mut s,
        Outcome::RemoteInspected {
            state: RemoteState::Match,
        },
    );
    step_reply(&mut s, Outcome::Ok);
    step_reply(&mut s, Outcome::Ok);
    assert!(matches!(
        cmd_of(s.next_action()),
        Command::CompleteJob { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::ReleaseJobLock { .. }
    ));
    assert!(matches!(
        step_reply(&mut s, Outcome::Ok),
        EngineStep::Finished {
            result: FinishedResult::Executed { executed: true, .. }
        }
    ));

    // 2. Skipped or issue-bearing row returns Executed { executed: false }.
    let mut sk = EngineSession::create(SessionConfig::CloudExecute(CloudExecuteInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
    }))
    .unwrap();
    step_reply(&mut sk, Outcome::Ok);
    let mut skipped_job = sample_job(UploadPhase::Uploaded, Some("conflict"));
    skipped_job.skipped = true;
    step_reply(&mut sk, loaded(skipped_job, None));
    assert!(matches!(
        cmd_of(&step_reply(&mut sk, Outcome::Ok)),
        Command::ReleaseJobLock { .. }
    ));
    assert!(matches!(
        step_reply(&mut sk, Outcome::Ok),
        EngineStep::Finished {
            result: FinishedResult::Executed {
                executed: false,
                ..
            }
        }
    ));

    // 3. Conflict releases lock WITHOUT emitting RecordIssue.
    let mut cf = EngineSession::create(SessionConfig::CloudExecute(CloudExecuteInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
    }))
    .unwrap();
    step_reply(&mut cf, Outcome::Ok);
    step_reply(
        &mut cf,
        loaded(sample_job(UploadPhase::Uploaded, None), None),
    );
    step_reply(&mut cf, Outcome::Ok);
    step_reply(
        &mut cf,
        Outcome::RemoteInspected {
            state: RemoteState::Match,
        },
    );
    step_reply(&mut cf, Outcome::Ok);
    assert!(matches!(
        cmd_of(&step_reply(
            &mut cf,
            Outcome::RemoteInspected {
                state: RemoteState::Match
            }
        )),
        Command::ReleaseJobLock { .. }
    ));
    assert!(matches!(
        step_reply(&mut cf, Outcome::Ok),
        EngineStep::Failed { code, .. } if code == "conflict"
    ));

    // 4. Cancel after MoveNoOverwrite ACK still persists Moved before CheckContext.
    let mut cancel = EngineSession::create(SessionConfig::CloudExecute(CloudExecuteInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
    }))
    .unwrap();
    step_reply(&mut cancel, Outcome::Ok);
    step_reply(
        &mut cancel,
        loaded(sample_job(UploadPhase::Moving, None), None),
    );
    step_reply(&mut cancel, Outcome::Ok);
    step_reply(
        &mut cancel,
        Outcome::RemoteInspected {
            state: RemoteState::Match,
        },
    );
    step_reply(&mut cancel, Outcome::Ok);
    step_reply(
        &mut cancel,
        Outcome::RemoteInspected {
            state: RemoteState::Missing,
        },
    );
    step_reply(&mut cancel, Outcome::Ok);
    assert!(matches!(
        cmd_of(cancel.next_action()),
        Command::MoveNoOverwrite { .. }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut cancel, Outcome::Ok)),
        Command::AdvanceJobPhase {
            from: UploadPhase::Moving,
            to: UploadPhase::Moved,
            ..
        }
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut cancel, Outcome::Ok)),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(
            &mut cancel,
            Outcome::Failed {
                code: "settings_changed".into()
            }
        )),
        Command::ReleaseJobLock { .. }
    ));
    assert!(matches!(
        step_reply(&mut cancel, Outcome::Ok),
        EngineStep::Failed { code, .. } if code == "settings_changed"
    ));

    // 5. AcquireJobLock failure does NOT emit ReleaseJobLock.
    let mut busy = EngineSession::create(SessionConfig::CloudExecute(CloudExecuteInput {
        family: DestinationFamily::CloudDav,
        job_id: JOB_ID.into(),
    }))
    .unwrap();
    assert!(matches!(
        step_reply(
            &mut busy,
            Outcome::Failed {
                code: "backup_busy".into()
            }
        ),
        EngineStep::Failed { code, .. } if code == "backup_busy"
    ));
}

#[test]
fn cloud_publish_reuses_completed_job_when_newer_skipped_candidate_exists() {
    let mut completed_older = sample_job(UploadPhase::Completed, None);
    completed_older.id = "22222222-3333-4444-8555-666666666666".into();
    let mut skipped_newer = sample_job(UploadPhase::Uploaded, Some("conflict"));
    skipped_newer.skipped = true;

    let mut s = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(false))).unwrap();
    step_reply(&mut s, Outcome::Ok); // CheckContext -> LoadCandidates
    let next = step_reply(
        &mut s,
        Outcome::Candidates {
            jobs: vec![skipped_newer, completed_older.clone()],
        },
    );
    assert!(matches!(
        cmd_of(&next),
        Command::TrackRunJob { job_id } if job_id == &completed_older.id
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::CheckContext
    ));
    assert!(matches!(
        cmd_of(&step_reply(&mut s, Outcome::Ok)),
        Command::RecordCompletedRevision { .. }
    ));
    let done = step_reply(&mut s, Outcome::Ok);
    assert!(matches!(
        done,
        EngineStep::Finished {
            result: FinishedResult::Published {
                reused_existing: true,
                ..
            }
        }
    ));
}

#[test]
fn cloud_publish_prepares_new_job_when_only_skipped_candidate_exists() {
    let mut skipped_job = sample_job(UploadPhase::Uploaded, Some("conflict"));
    skipped_job.skipped = true;

    let mut s = EngineSession::create(SessionConfig::CloudPublish(publish_cfg(false))).unwrap();
    step_reply(&mut s, Outcome::Ok); // CheckContext -> LoadCandidates
    let next = step_reply(
        &mut s,
        Outcome::Candidates {
            jobs: vec![skipped_job],
        },
    );
    assert!(matches!(cmd_of(&next), Command::PrepareSnapshot));
}
