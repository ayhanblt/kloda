//! Bounded, panic-safe C FFI boundary (ADR0030).
//! Caller owns all buffers; zero callbacks, zero retained pointers, zero credentials.

use crate::engine::EngineSession;
use crate::protocol::{EvalRequest, OutcomeEnvelope, SessionConfig, eval_request};
use std::collections::HashMap;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, LazyLock, Mutex};

pub const MAX_INPUT: usize = 1024 * 1024;
pub const MAX_OUTPUT: usize = 4 * 1024 * 1024;
pub const MAX_ACTIVE_SESSIONS: usize = 256;

static NEXT_HANDLE: AtomicU64 = AtomicU64::new(1);
static SESSIONS: LazyLock<Mutex<HashMap<u64, Arc<Mutex<EngineSession>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn create_from_json(input: &[u8]) -> Result<u64, ()> {
    let config: SessionConfig = serde_json::from_slice(input).map_err(|_| ())?;
    let session = EngineSession::create(config).map_err(|_| ())?;
    let mut map = SESSIONS.lock().map_err(|_| ())?;
    if map.len() >= MAX_ACTIVE_SESSIONS {
        return Err(());
    }
    let handle = NEXT_HANDLE.fetch_add(1, Ordering::Relaxed);
    if handle == 0 || handle > i64::MAX as u64 {
        return Err(());
    }
    map.insert(handle, Arc::new(Mutex::new(session)));
    Ok(handle)
}

pub(crate) fn next_action_json(handle: u64) -> Result<Vec<u8>, ()> {
    if handle == 0 {
        return Err(());
    }
    let entry = SESSIONS
        .lock()
        .map_err(|_| ())?
        .get(&handle)
        .cloned()
        .ok_or(())?;
    let guard = entry.lock().map_err(|_| ())?;
    let bytes = serde_json::to_vec(guard.next_action()).map_err(|_| ())?;
    if bytes.len() > MAX_OUTPUT {
        return Err(());
    }
    Ok(bytes)
}

pub(crate) fn report_outcome_json(handle: u64, input: &[u8]) -> Result<(), ()> {
    if handle == 0 {
        return Err(());
    }
    let envelope: OutcomeEnvelope = serde_json::from_slice(input).map_err(|_| ())?;
    let entry = SESSIONS
        .lock()
        .map_err(|_| ())?
        .get(&handle)
        .cloned()
        .ok_or(())?;
    let mut guard = entry.lock().map_err(|_| ())?;
    guard.report_outcome(envelope).map_err(|_| ())
}

pub(crate) fn destroy_handle(handle: u64) -> Result<(), ()> {
    if handle == 0 {
        return Err(());
    }
    let mut map = SESSIONS.lock().map_err(|_| ())?;
    if map.remove(&handle).is_some() {
        Ok(())
    } else {
        Err(())
    }
}

pub(crate) fn eval_json(input: &[u8]) -> Result<Vec<u8>, ()> {
    let req: EvalRequest = serde_json::from_slice(input).map_err(|_| ())?;
    let resp = eval_request(req);
    let bytes = serde_json::to_vec(&resp).map_err(|_| ())?;
    if bytes.len() > MAX_OUTPUT {
        return Err(());
    }
    Ok(bytes)
}

/// # Safety
/// `output` (when `output_cap > 0`) and `out_written` must point to valid non-overlapping allocations.
unsafe fn write_output(
    bytes: &[u8],
    output: *mut u8,
    output_cap: usize,
    out_written: *mut usize,
) -> i32 {
    unsafe { *out_written = bytes.len() };
    if output_cap < bytes.len() {
        return 2;
    }
    if !bytes.is_empty() {
        unsafe { std::ptr::copy_nonoverlapping(bytes.as_ptr(), output, bytes.len()) };
    }
    0
}

fn validate_out_args(output: *mut u8, output_cap: usize, out_written: *mut usize) -> bool {
    if out_written.is_null() {
        return false;
    }
    unsafe { *out_written = 0 };
    output_cap <= MAX_OUTPUT && (output_cap == 0 || !output.is_null())
}

/// # Safety
/// `input` must point to `input_len` readable bytes; `out_handle` must be writable and non-null.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sync_engine_create(
    input: *const u8,
    input_len: usize,
    out_handle: *mut u64,
) -> i32 {
    if out_handle.is_null() {
        return 1;
    }
    unsafe { *out_handle = 0 };
    if input.is_null() || input_len == 0 || input_len > MAX_INPUT {
        return 1;
    }
    let result = catch_unwind(AssertUnwindSafe(|| {
        let slice = unsafe { std::slice::from_raw_parts(input, input_len) };
        create_from_json(slice)
    }));
    match result {
        Ok(Ok(handle)) => {
            unsafe { *out_handle = handle };
            0
        }
        _ => 1,
    }
}

/// # Safety
/// `output` (when `output_cap > 0`) and `out_written` must point to valid writable allocations.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sync_engine_next_action(
    handle: u64,
    output: *mut u8,
    output_cap: usize,
    out_written: *mut usize,
) -> i32 {
    if !validate_out_args(output, output_cap, out_written) {
        return 1;
    }
    let result = catch_unwind(AssertUnwindSafe(|| {
        let bytes = next_action_json(handle)?;
        Ok::<i32, ()>(unsafe { write_output(&bytes, output, output_cap, out_written) })
    }));
    match result {
        Ok(Ok(code)) => code,
        _ => 1,
    }
}

/// # Safety
/// `input` must point to `input_len` readable bytes.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sync_engine_report_outcome(
    handle: u64,
    input: *const u8,
    input_len: usize,
) -> i32 {
    if input.is_null() || input_len == 0 || input_len > MAX_INPUT {
        return 1;
    }
    let result = catch_unwind(AssertUnwindSafe(|| {
        let slice = unsafe { std::slice::from_raw_parts(input, input_len) };
        report_outcome_json(handle, slice)
    }));
    match result {
        Ok(Ok(())) => 0,
        _ => 1,
    }
}

/// # Safety
/// Releases an active session handle. Invalid or already-destroyed handles return `1`.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sync_engine_destroy(handle: u64) -> i32 {
    let result = catch_unwind(AssertUnwindSafe(|| destroy_handle(handle)));
    match result {
        Ok(Ok(())) => 0,
        _ => 1,
    }
}

/// # Safety
/// `input` must point to `input_len` readable bytes; `output`/`out_written` must be valid writable allocations.
#[unsafe(no_mangle)]
pub unsafe extern "C" fn kloda_sync_engine_eval(
    input: *const u8,
    input_len: usize,
    output: *mut u8,
    output_cap: usize,
    out_written: *mut usize,
) -> i32 {
    if !validate_out_args(output, output_cap, out_written) {
        return 1;
    }
    if input.is_null() || input_len == 0 || input_len > MAX_INPUT {
        return 1;
    }
    let result = catch_unwind(AssertUnwindSafe(|| {
        let slice = unsafe { std::slice::from_raw_parts(input, input_len) };
        let bytes = eval_json(slice)?;
        Ok::<i32, ()>(unsafe { write_output(&bytes, output, output_cap, out_written) })
    }));
    match result {
        Ok(Ok(code)) => code,
        _ => 1,
    }
}
