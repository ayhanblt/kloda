use crate::{
    android_context::AndroidContext,
    error::PairingError,
    handle::{Action, NativeContext, OwnerRole},
    owner::PairingOwner,
};
use jni::{
    objects::{JClass, JObject, JString},
    sys::{jboolean, jint, jlong, jstring},
    JNIEnv,
};
use std::{path::PathBuf, sync::Arc};
use zeroize::Zeroizing;

#[path = "jni_bridge_support.rs"]
mod support;
use support::{allocate_id, failure, json_text, owners, reference, reply, text};

#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_setForeground(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    active: jboolean,
) {
    if let Err(error) = reference(id).and_then(|owner| owner.set_foreground(active != 0)) {
        failure(&mut env, error);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_open(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    platform: JObject<'_>,
) -> jlong {
    let result = (|| {
        let vm = env
            .get_java_vm()
            .map_err(|_| PairingError::NativeUnsupported)?;
        let object = env
            .new_global_ref(platform)
            .map_err(|_| PairingError::NativeUnsupported)?;
        let platform = AndroidContext::new(vm, object);
        let directory = platform.call_string("nativeDirectory", "")?;
        let handle = Arc::new(PairingOwner::open(NativeContext {
            directory: PathBuf::from(directory),
            role: OwnerRole::Phone,
            platform,
        })?);
        let id = allocate_id()?;
        owners()
            .lock()
            .map_err(|_| PairingError::OutcomeUnknown)?
            .insert(id, handle);
        Ok(id)
    })();
    match result {
        Ok(id) => id,
        Err(error) => {
            failure(&mut env, error);
            0
        }
    }
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_status(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
) -> jstring {
    reply(&mut env, id, Ok(Action::Status))
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_scan(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    wire: JString<'_>,
) -> jstring {
    let action = text(&mut env, &wire, 512).map(|wire| Action::Scan(Zeroizing::new(wire)));
    reply(&mut env, id, action)
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_approve(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    operation: JString<'_>,
    generation: JString<'_>,
) -> jstring {
    let action = (|| {
        Ok(Action::Approve {
            operation: text(&mut env, &operation, 22)?,
            generation: text(&mut env, &generation, 20)?,
        })
    })();
    reply(&mut env, id, action)
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_deny(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    operation: JString<'_>,
    generation: JString<'_>,
) -> jstring {
    let action = (|| {
        Ok(Action::Deny {
            operation: text(&mut env, &operation, 22)?,
            generation: text(&mut env, &generation, 20)?,
        })
    })();
    reply(&mut env, id, action)
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_cancel(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    operation: JString<'_>,
) -> jstring {
    let action = text(&mut env, &operation, 22).map(|operation| Action::Cancel { operation });
    reply(&mut env, id, action)
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_resume(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    record: JString<'_>,
) -> jstring {
    let action = text(&mut env, &record, 22).map(|record| Action::Resume { record });
    reply(&mut env, id, action)
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_removePairing(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    record: JString<'_>,
    online: jboolean,
) -> jstring {
    let action = text(&mut env, &record, 22).map(|record| Action::RemovePairing {
        record,
        online: online != 0,
    });
    reply(&mut env, id, action)
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_transfer(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
    record: JString<'_>,
    command: JString<'_>,
    descriptor: jint,
) -> jstring {
    let result = (|| {
        let record = text(&mut env, &record, 22)?;
        let command = json_text(
            &mut env,
            &command,
            crate::file_protocol::METADATA_LIMIT as i32,
        )?;
        reference(id)?.transfer(record, &command, descriptor)
    })();
    let result = result.or_else(|error| crate::file_sender_command::json(Err(error)));
    match result.and_then(|json| {
        env.new_string(json)
            .map_err(|_| PairingError::OutcomeUnknown)
    }) {
        Ok(value) => value.into_raw(),
        Err(error) => {
            failure(&mut env, error);
            std::ptr::null_mut()
        }
    }
}
#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_setDeviceName(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    name: JString<'_>,
) {
    if let Ok(text) = json_text(&mut env, &name, 256) {
        crate::device_name::set_local_name(&text);
    }
}

#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_setCellularAllowed(
    _: JNIEnv<'_>,
    _: JClass<'_>,
    allowed: jboolean,
) {
    crate::remote_config::set_cellular_allowed(allowed != 0);
}

#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_setRemoteEnabled(
    _: JNIEnv<'_>,
    _: JClass<'_>,
    enabled: jboolean,
) {
    crate::remote_config::set_remote_enabled(enabled != 0);
}

#[no_mangle]
pub extern "system" fn Java_com_kloda_sync_KlodaPairingJni_close(
    mut env: JNIEnv<'_>,
    _: JClass<'_>,
    id: jlong,
) {
    let result = reference(id).and_then(|owner| owner.invoke(Action::Close));
    if let Err(error) = result {
        failure(&mut env, error)
    }
    if let Ok(mut owners) = owners().lock() {
        owners.remove(&id);
    }
}
