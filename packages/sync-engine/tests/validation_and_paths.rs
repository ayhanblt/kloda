use kloda_sync_engine::types::{
    DestinationFamily, UploadKind, UploadPhase, UploadRecord, classify_error,
    evaluate_backup_since, should_write_recovery_catalog,
};
use kloda_sync_engine::validation::{
    is_base64url_16, is_base64url_32, is_canonical_uuid, is_valid_snapshot_id,
    validate_relative_path, validate_target_id,
};
use kloda_sync_engine::{conflict_copy_path, temporary_path};

const TARGET_32: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA";
const TARGET_16: &str = "bbbbbbbbbbbbbbbbbbbbbA";
const UUID_1: &str = "11111111-2222-4333-8444-555555555555";
const UUID_2: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

fn base_job() -> UploadRecord {
    UploadRecord {
        id: UUID_1.into(),
        target: TARGET_32.into(),
        binding: "bind-1".into(),
        source: UUID_2.into(),
        reference: "content://doc/1".into(),
        relative_path: "Files/docs/report.pdf".into(),
        revision: "rev-1".into(),
        snapshot: TARGET_16.into(),
        sha256: TARGET_32.into(),
        size: 1024,
        phase: UploadPhase::Prepared,
        issue: None,
        skipped: false,
        kind: Some(UploadKind::File),
        source_identity: Some("files:id1".into()),
    }
}

#[test]
fn id_and_snapshot_validators_accept_android_and_ios_formats() {
    assert!(is_canonical_uuid(UUID_1));
    assert!(is_canonical_uuid("11111111-2222-4333-8444-55555555555F"));
    assert!(!is_canonical_uuid("not-a-uuid"));
    assert!(is_base64url_32(TARGET_32));
    assert!(!is_base64url_32(
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaB"
    ));
    assert!(is_base64url_16(TARGET_16));
    assert!(!is_base64url_16("bbbbbbbbbbbbbbbbbbbbbB"));

    assert!(is_valid_snapshot_id(TARGET_16));
    assert!(is_valid_snapshot_id(&format!("{UUID_1}.snapshot")));
    assert!(!is_valid_snapshot_id(
        "11111111-2222-4333-8444-55555555555F.snapshot"
    ));
    assert!(!is_valid_snapshot_id("bad.snapshot"));

    assert!(validate_target_id(DestinationFamily::CloudDav, TARGET_32).is_ok());
    assert!(validate_target_id(DestinationFamily::LanSftp, TARGET_32).is_ok());
    assert!(validate_target_id(DestinationFamily::PcDesktop, TARGET_16).is_ok());
    assert!(validate_target_id(DestinationFamily::PcDesktop, TARGET_32).is_err());
    assert!(validate_target_id(DestinationFamily::CloudDav, TARGET_16).is_err());
}

#[test]
fn relative_path_and_upload_validation_fail_closed() {
    assert!(validate_relative_path("Files/a/b.txt", UUID_2).is_ok());
    assert!(validate_relative_path("Photos/2026/img.jpg", UUID_2).is_ok());
    assert!(validate_relative_path(&format!("{UUID_2}/item.bin"), UUID_2).is_ok());

    for bad in [
        "",
        "Other/a.txt",
        "Files/../secret.txt",
        "Files/./a.txt",
        "Files//a.txt",
        "Files/a\\b.txt",
        "Files/a\nb.txt",
        "Files/a\x7fb.txt",
    ] {
        assert!(
            validate_relative_path(bad, UUID_2).is_err(),
            "must reject {bad:?}"
        );
    }
    let long_seg = format!("Files/{}", "x".repeat(256));
    assert!(validate_relative_path(&long_seg, UUID_2).is_err());

    let android = base_job();
    assert!(android.validate(DestinationFamily::CloudDav).is_ok());
    let mut ios = android.clone();
    ios.snapshot = format!("{UUID_1}.snapshot");
    assert!(ios.validate(DestinationFamily::CloudDav).is_ok());

    let mut bad_skip = android.clone();
    bad_skip.phase = UploadPhase::Completed;
    bad_skip.skipped = true;
    assert!(bad_skip.validate(DestinationFamily::CloudDav).is_err());
}

#[test]
fn upload_phase_transition_matrix_matches_sqlite_trigger() {
    assert!(UploadPhase::Prepared.can_transition_to(UploadPhase::Uploaded));
    assert!(UploadPhase::Uploaded.can_transition_to(UploadPhase::Moving));
    assert!(UploadPhase::Uploaded.can_transition_to(UploadPhase::Conflict));
    assert!(UploadPhase::Moving.can_transition_to(UploadPhase::Moved));
    assert!(UploadPhase::Moving.can_transition_to(UploadPhase::Conflict));
    assert!(UploadPhase::Moved.can_transition_to(UploadPhase::Completed));
    assert!(!UploadPhase::Prepared.can_transition_to(UploadPhase::Completed));
    assert!(!UploadPhase::Completed.can_transition_to(UploadPhase::Prepared));
    assert!(!UploadPhase::Moved.can_transition_to(UploadPhase::Moving));
}

#[test]
fn temporary_and_conflict_copy_paths_handle_utf8_and_bounds() {
    let temp = temporary_path("Files/docs/report.pdf", UUID_1).unwrap();
    assert_eq!(temp, format!("Files/docs/.kloda-upload-{UUID_1}"));
    assert!(temporary_path("report.pdf", UUID_1).is_err());
    assert!(temporary_path("Files/report.pdf", "bad-id").is_err());

    let copy = conflict_copy_path(
        "Files/docs/rapor.pdf",
        "20261226-153045",
        TARGET_32,
        "abcd1234",
    )
    .unwrap();
    assert_eq!(
        copy,
        "Files/docs/rapor (Kloda 20261226-153045 aaaaaaaa abcd1234).pdf"
    );

    // Dotfile without extension
    let dot = conflict_copy_path("Files/.env", "20261226-153045", TARGET_32, "abcd1234").unwrap();
    assert_eq!(dot, "Files/.env (Kloda 20261226-153045 aaaaaaaa abcd1234)");

    // Multibyte Turkish + emoji truncation must stay valid UTF-8 and <= 255 bytes
    let stem = "ŞĞÜÖÇİ📸".repeat(40);
    let long_path = format!("Files/{stem}.jpg");
    let truncated =
        conflict_copy_path(&long_path, "20261226-153045", TARGET_32, "0123abcd").unwrap();
    let filename = truncated.rsplit('/').next().unwrap();
    assert!(
        filename.len() <= 255,
        "filename len {} > 255",
        filename.len()
    );
    assert!(filename.ends_with(" (Kloda 20261226-153045 aaaaaaaa 0123abcd).jpg"));

    // Extension too long leaves no room for stem -> review_required
    let huge_ext = format!("Files/a.{}", "e".repeat(250));
    assert_eq!(
        conflict_copy_path(&huge_ext, "20261226-153045", TARGET_32, "abcd1234")
            .unwrap_err()
            .code,
        "review_required"
    );

    // Gregorian calendar leap-year and days-in-month checks
    assert!(conflict_copy_path("Files/a.txt", "20240229-235959", TARGET_32, "abcd1234").is_ok());
    assert!(conflict_copy_path("Files/a.txt", "20250229-000000", TARGET_32, "abcd1234").is_err());
    assert!(conflict_copy_path("Files/a.txt", "20260231-000000", TARGET_32, "abcd1234").is_err());
    assert!(conflict_copy_path("Files/a.txt", "20260431-000000", TARGET_32, "abcd1234").is_err());
    assert!(conflict_copy_path("Files/a.txt", "00000101-000000", TARGET_32, "abcd1234").is_err());
}

#[test]
fn error_classification_catalog_and_backup_since_policies() {
    let cloud = classify_error(DestinationFamily::CloudDav, "connection_unavailable");
    assert!(cloud.is_access_retryable && cloud.is_fatal_in_pool && !cloud.records_job_issue);

    let lan = classify_error(DestinationFamily::LanSftp, "lan_unavailable");
    assert!(lan.is_access_retryable && lan.is_fatal_in_pool && !lan.records_job_issue);
    assert!(
        !classify_error(DestinationFamily::LanSftp, "connection_unavailable").is_access_retryable
    );

    let pc = classify_error(DestinationFamily::PcDesktop, "remote_unavailable");
    assert!(pc.is_access_retryable && !pc.records_job_issue);
    assert!(!classify_error(DestinationFamily::PcDesktop, "credential_locked").is_os_retryable);
    assert!(classify_error(DestinationFamily::CloudDav, "credential_locked").is_os_retryable);

    // PcDesktop pause code & non-PC isolation
    assert!(classify_error(DestinationFamily::PcDesktop, "paused").is_pause);
    assert!(!classify_error(DestinationFamily::CloudDav, "paused").is_pause);
    assert!(!classify_error(DestinationFamily::LanSftp, "paused").is_pause);

    // PcDesktop records_job_issue matches the 11 per-file blocking codes only
    for code in [
        "source_changed",
        "source_permission_lost",
        "snapshot_unavailable",
        "denied",
        "revoked",
        "hash_mismatch",
        "backup_scope_changed",
        "backup_path_rejected",
        "invalid_request",
        "conflict",
        "not_found",
    ] {
        assert!(
            classify_error(DestinationFamily::PcDesktop, code).records_job_issue,
            "expected records_job_issue for {code}"
        );
    }
    for code in [
        "connection_closed",
        "lan_unavailable",
        "remote_unavailable",
        "os_interrupted",
        "paused",
        "cancelled",
        "settings_changed",
        "storage_failure",
        "local_storage_full",
        "queue_unavailable",
        "outcome_unknown",
    ] {
        assert!(
            !classify_error(DestinationFamily::PcDesktop, code).records_job_issue,
            "expected !records_job_issue for {code}"
        );
    }

    assert!(should_write_recovery_catalog(None, true));
    assert!(should_write_recovery_catalog(Some("review_required"), true));
    assert!(!should_write_recovery_catalog(
        Some("connection_unavailable"),
        true
    ));
    assert!(!should_write_recovery_catalog(None, false));

    // backupSince invariants
    assert!(evaluate_backup_since(Some(100), None, false));
    assert!(evaluate_backup_since(Some(100), Some(1000), true));
    assert!(evaluate_backup_since(None, Some(1000), false));
    assert!(evaluate_backup_since(Some(0), Some(1000), false));
    assert!(evaluate_backup_since(Some(-5), Some(1000), false));
    assert!(!evaluate_backup_since(Some(999), Some(1000), false));
    assert!(evaluate_backup_since(Some(1000), Some(1000), false));
    assert!(evaluate_backup_since(Some(2000), Some(1000), false));
}
