use kloda_sync_engine::ffi::{
    MAX_ACTIVE_SESSIONS, kloda_sync_engine_create, kloda_sync_engine_destroy,
    kloda_sync_engine_eval, kloda_sync_engine_next_action, kloda_sync_engine_report_outcome,
};
use serde_json::Value;
use std::ptr;

const TARGET: &str = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA";
const SOURCE: &str = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

struct HandleGuard(Vec<u64>);
impl Drop for HandleGuard {
    fn drop(&mut self) {
        for h in self.0.drain(..) {
            unsafe {
                kloda_sync_engine_destroy(h);
            }
        }
    }
}

fn create_json(body: &str) -> (i32, u64) {
    let mut handle = 99u64;
    let rc = unsafe { kloda_sync_engine_create(body.as_ptr(), body.len(), &mut handle) };
    (rc, handle)
}

fn read_next_action(handle: u64) -> String {
    let mut needed = 0usize;
    let rc = unsafe { kloda_sync_engine_next_action(handle, ptr::null_mut(), 0, &mut needed) };
    assert_eq!(rc, 2);
    assert!(needed > 2);

    // Undersized buffer with sentinel bytes must not be modified.
    let mut sentinel = [0xAAu8; 2];
    let mut written_small = 0usize;
    let rc_small = unsafe {
        kloda_sync_engine_next_action(handle, sentinel.as_mut_ptr(), 2, &mut written_small)
    };
    assert_eq!(rc_small, 2);
    assert_eq!(written_small, needed);
    assert_eq!(sentinel, [0xAA, 0xAA]);

    let mut buf = vec![0u8; needed];
    let mut written = 0usize;
    let rc2 =
        unsafe { kloda_sync_engine_next_action(handle, buf.as_mut_ptr(), buf.len(), &mut written) };
    assert_eq!(rc2, 0);
    assert_eq!(written, needed);
    String::from_utf8(buf).unwrap()
}

#[test]
fn ffi_two_pass_sizing_idempotency_and_handle_lifecycle() {
    let cfg = format!(
        r#"{{"session":"cloud_publish","family":"cloud_dav","target":"{TARGET}","binding":"b1","source":"{SOURCE}","reference":"ref","relative_path":"Files/a.txt","revision":"r1","sha256":"{TARGET}","size":1,"source_identity":"files:1","kind":"file","freshly_prepared":true,"reliable_revision":false}}"#
    );
    let (rc, handle) = create_json(&cfg);
    assert_eq!(rc, 0);
    assert!(handle > 0);

    let first = read_next_action(handle);
    let second = read_next_action(handle);
    assert_eq!(first, second);
    let parsed: Value = serde_json::from_str(&first).unwrap();
    assert_eq!(parsed["status"], "command");
    assert_eq!(parsed["command_id"], 1);

    let stale = br#"{"command_id":999,"outcome":{"type":"ok"}}"#;
    assert_eq!(
        unsafe { kloda_sync_engine_report_outcome(handle, stale.as_ptr(), stale.len()) },
        1
    );

    let ok = br#"{"command_id":1,"outcome":{"type":"ok"}}"#;
    assert_eq!(
        unsafe { kloda_sync_engine_report_outcome(handle, ok.as_ptr(), ok.len()) },
        0
    );
    let next: Value = serde_json::from_str(&read_next_action(handle)).unwrap();
    assert_eq!(next["command_id"], 2);
    assert_eq!(next["command"]["type"], "load_candidates");

    assert_eq!(unsafe { kloda_sync_engine_destroy(handle) }, 0);
    assert_eq!(unsafe { kloda_sync_engine_destroy(handle) }, 1);
    let mut w = 7usize;
    assert_eq!(
        unsafe { kloda_sync_engine_next_action(handle, ptr::null_mut(), 0, &mut w) },
        1
    );
    assert_eq!(w, 0);
}

#[test]
fn ffi_eval_boolean_ok_secret_rejection_and_session_cap() {
    for secret_field in ["password", "token", "secret"] {
        let bad = format!(
            r#"{{"session":"cloud_publish","family":"cloud_dav","target":"{TARGET}","binding":"b1","source":"{SOURCE}","reference":"ref","relative_path":"Files/a.txt","revision":"r1","sha256":"{TARGET}","size":1,"source_identity":"files:1","kind":"file","freshly_prepared":true,"reliable_revision":false,"{secret_field}":"nope"}}"#
        );
        let (rc, handle) = create_json(&bad);
        assert_eq!(rc, 1, "must reject unknown field {secret_field}");
        assert_eq!(handle, 0);
    }

    assert_eq!(
        unsafe { kloda_sync_engine_create(ptr::null(), 0, ptr::null_mut()) },
        1
    );
    assert_eq!(unsafe { kloda_sync_engine_destroy(0) }, 1);

    // Eval success returns JSON boolean `true`
    let req_ok = br#"{"op":"evaluate_backup_since","item_timestamp_ms":null,"since_ms":1000,"is_explicit_rebackup_or_review":false}"#;
    let mut needed = 0usize;
    assert_eq!(
        unsafe {
            kloda_sync_engine_eval(
                req_ok.as_ptr(),
                req_ok.len(),
                ptr::null_mut(),
                0,
                &mut needed,
            )
        },
        2
    );
    let mut buf = vec![0u8; needed];
    let mut written = 0usize;
    assert_eq!(
        unsafe {
            kloda_sync_engine_eval(
                req_ok.as_ptr(),
                req_ok.len(),
                buf.as_mut_ptr(),
                buf.len(),
                &mut written,
            )
        },
        0
    );
    let resp_ok: Value = serde_json::from_slice(&buf[..written]).unwrap();
    assert_eq!(resp_ok["ok"], Value::Bool(true));
    assert_eq!(resp_ok["value"], Value::Bool(true));

    // Eval error returns JSON boolean `false`
    let req_err = br#"{"op":"temporary_path","relative_path":"no-slash","job_id":"bad"}"#;
    let mut err_needed = 0usize;
    assert_eq!(
        unsafe {
            kloda_sync_engine_eval(
                req_err.as_ptr(),
                req_err.len(),
                ptr::null_mut(),
                0,
                &mut err_needed,
            )
        },
        2
    );
    let mut err_buf = vec![0u8; err_needed];
    let mut err_written = 0usize;
    assert_eq!(
        unsafe {
            kloda_sync_engine_eval(
                req_err.as_ptr(),
                req_err.len(),
                err_buf.as_mut_ptr(),
                err_buf.len(),
                &mut err_written,
            )
        },
        0
    );
    let resp_err: Value = serde_json::from_slice(&err_buf[..err_written]).unwrap();
    assert_eq!(resp_err["ok"], Value::Bool(false));
    assert_eq!(resp_err["error"], "invalid_request");

    // MAX_ACTIVE_SESSIONS cap rejects the 257th handle and recovers cleanly.
    let batch_cfg = r#"{"session":"batch_scheduler","family":"cloud_dav","max_concurrency":1}"#;
    let mut guard = HandleGuard(Vec::new());
    for _ in 0..MAX_ACTIVE_SESSIONS {
        let (rc, h) = create_json(batch_cfg);
        assert_eq!(rc, 0);
        guard.0.push(h);
    }
    let (rc_over, h_over) = create_json(batch_cfg);
    assert_eq!(rc_over, 1);
    assert_eq!(h_over, 0);
    drop(guard);
    let (rc_after, h_after) = create_json(batch_cfg);
    assert_eq!(rc_after, 0);
    assert_eq!(unsafe { kloda_sync_engine_destroy(h_after) }, 0);
}
