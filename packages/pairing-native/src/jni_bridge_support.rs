use crate::{
    error::{PairingError, Result},
    handle::Action,
    owner::PairingOwner,
};
use jni::{objects::JString, sys::jstring, JNIEnv};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc, LazyLock, Mutex,
    },
};

static OWNERS: LazyLock<Mutex<HashMap<i64, Arc<PairingOwner>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));
static NEXT: AtomicI64 = AtomicI64::new(1);

pub(super) fn owners() -> &'static Mutex<HashMap<i64, Arc<PairingOwner>>> {
    &OWNERS
}

pub(super) fn allocate_id() -> Result<i64> {
    let mut current = NEXT.load(Ordering::Acquire);
    loop {
        let next = current
            .checked_add(1)
            .ok_or(PairingError::NativeUnsupported)?;
        match NEXT.compare_exchange_weak(current, next, Ordering::AcqRel, Ordering::Acquire) {
            Ok(_) => return Ok(current),
            Err(observed) => current = observed,
        }
    }
}

pub(super) fn failure(env: &mut JNIEnv<'_>, error: PairingError) {
    let _ = env.exception_clear();
    let _ = env.throw_new("java/lang/IllegalStateException", error.code());
}

pub(super) fn reference(id: i64) -> Result<Arc<PairingOwner>> {
    owners()
        .lock()
        .map_err(|_| PairingError::OutcomeUnknown)?
        .get(&id)
        .cloned()
        .ok_or(PairingError::CandidateStale)
}

pub(super) fn text(env: &mut JNIEnv<'_>, value: &JString<'_>, limit: i32) -> Result<String> {
    let length = env
        .call_method(value, "length", "()I", &[])
        .and_then(|v| v.i())
        .map_err(|_| PairingError::InvalidQr)?;
    if length < 0 || length > limit {
        return Err(PairingError::InvalidQr);
    }
    let text: String = env
        .get_string(value)
        .map_err(|_| PairingError::InvalidQr)?
        .into();
    if !text.is_ascii() {
        return Err(PairingError::InvalidQr);
    }
    Ok(text)
}

pub(super) fn json_text(env: &mut JNIEnv<'_>, value: &JString<'_>, limit: i32) -> Result<String> {
    let length = env
        .call_method(value, "length", "()I", &[])
        .and_then(|v| v.i())
        .map_err(|_| PairingError::InvalidRequest)?;
    if length < 0 || length > limit {
        return Err(PairingError::InvalidRequest);
    }
    env.get_string(value)
        .map(|text| text.into())
        .map_err(|_| PairingError::InvalidRequest)
}

pub(super) fn reply(env: &mut JNIEnv<'_>, id: i64, action: Result<Action>) -> jstring {
    let result = action
        .and_then(|action| {
            let owner = reference(id)?;
            let action = if matches!(
                &action,
                Action::Scan(_) | Action::Approve { .. } | Action::Resume { .. }
            ) {
                owner.foreground_action(action)?
            } else {
                action
            };
            owner.invoke(action)
        })
        .and_then(|status| status.json());
    match result {
        Ok(json) => match env.new_string(json.as_str()) {
            Ok(value) => value.into_raw(),
            Err(_) => {
                failure(env, PairingError::OutcomeUnknown);
                std::ptr::null_mut()
            }
        },
        Err(error) => {
            failure(env, error);
            std::ptr::null_mut()
        }
    }
}
