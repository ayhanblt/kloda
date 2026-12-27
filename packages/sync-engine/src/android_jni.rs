//! Android JNI bindings for `com.kloda.sync.SyncEngineJni` (ADR0030).

use crate::ffi::{
    MAX_INPUT, create_from_json, destroy_handle, eval_json, next_action_json, report_outcome_json,
};
use jni::JNIEnv;
use jni::objects::{JByteArray, JClass};
use jni::sys::{jbyteArray, jint, jlong};
use std::panic::{AssertUnwindSafe, catch_unwind};

fn read_input(env: &JNIEnv<'_>, input: &JByteArray<'_>) -> Option<Vec<u8>> {
    let length = env.get_array_length(input).ok()?;
    if length <= 0 || length as usize > MAX_INPUT {
        return None;
    }
    env.convert_byte_array(input).ok()
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SyncEngineJni_create(
    env: JNIEnv<'_>,
    _class: JClass<'_>,
    input: JByteArray<'_>,
) -> jlong {
    let Some(bytes) = read_input(&env, &input) else {
        return 0;
    };
    let result = catch_unwind(AssertUnwindSafe(|| create_from_json(&bytes)));
    match result {
        Ok(Ok(handle)) => handle as jlong,
        _ => 0,
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SyncEngineJni_nextAction(
    env: JNIEnv<'_>,
    _class: JClass<'_>,
    handle: jlong,
) -> jbyteArray {
    if handle <= 0 {
        return std::ptr::null_mut();
    }
    let result = catch_unwind(AssertUnwindSafe(|| next_action_json(handle as u64)));
    let Ok(Ok(output)) = result else {
        return std::ptr::null_mut();
    };
    env.byte_array_from_slice(&output)
        .map(JByteArray::into_raw)
        .unwrap_or(std::ptr::null_mut())
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SyncEngineJni_reportOutcome(
    env: JNIEnv<'_>,
    _class: JClass<'_>,
    handle: jlong,
    input: JByteArray<'_>,
) -> jint {
    if handle <= 0 {
        return 1;
    }
    let Some(bytes) = read_input(&env, &input) else {
        return 1;
    };
    let result = catch_unwind(AssertUnwindSafe(|| {
        report_outcome_json(handle as u64, &bytes)
    }));
    match result {
        Ok(Ok(())) => 0,
        _ => 1,
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SyncEngineJni_destroy(
    _env: JNIEnv<'_>,
    _class: JClass<'_>,
    handle: jlong,
) -> jint {
    if handle <= 0 {
        return 1;
    }
    let result = catch_unwind(AssertUnwindSafe(|| destroy_handle(handle as u64)));
    match result {
        Ok(Ok(())) => 0,
        _ => 1,
    }
}

#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SyncEngineJni_eval(
    env: JNIEnv<'_>,
    _class: JClass<'_>,
    input: JByteArray<'_>,
) -> jbyteArray {
    let Some(bytes) = read_input(&env, &input) else {
        return std::ptr::null_mut();
    };
    let result = catch_unwind(AssertUnwindSafe(|| eval_json(&bytes)));
    let Ok(Ok(output)) = result else {
        return std::ptr::null_mut();
    };
    env.byte_array_from_slice(&output)
        .map(JByteArray::into_raw)
        .unwrap_or(std::ptr::null_mut())
}
