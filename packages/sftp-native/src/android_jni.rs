use jni::{
    JNIEnv,
    objects::{JClass, JObject, JString},
    sys::jint,
};
use std::{
    ffi::c_void,
    fs::File,
    os::fd::{FromRawFd, IntoRawFd},
};
struct Owner<'a> {
    env: JNIEnv<'a>,
    callback: JObject<'a>,
}
unsafe extern "C" fn receipt(context: *mut c_void, event: i32, bytes: u64) -> i32 {
    let owner = unsafe { &mut *context.cast::<Owner<'_>>() };
    match owner
        .env
        .call_method(
            &owner.callback,
            "onEvent",
            "(IJ)I",
            &[event.into(), (bytes as i64).into()],
        )
        .and_then(|v| v.i())
    {
        Ok(value) => value,
        Err(_) => {
            let _ = owner.env.exception_clear();
            1
        }
    }
}
fn run<'a>(
    mut env: JNIEnv<'a>,
    json: JString<'a>,
    file: i32,
    socket: i32,
    callback: JObject<'a>,
    writing: bool,
) -> i32 {
    if file >= 0 && file == socket {
        drop(unsafe { File::from_raw_fd(file) });
        return 1;
    }
    let file = if file >= 0 {
        Some(unsafe { File::from_raw_fd(file) })
    } else {
        None
    };
    let socket = if socket >= 0 {
        Some(unsafe { File::from_raw_fd(socket) })
    } else {
        None
    };
    let (Some(file), Some(socket)) = (file, socket) else {
        return 1;
    };
    let json: String = match env.get_string(&json) {
        Ok(value) => value.into(),
        Err(_) => {
            let _ = env.exception_clear();
            return 1;
        }
    };
    if json.is_empty() || json.len() > 16384 || callback.is_null() {
        return 1;
    }
    let mut owner = Owner { env, callback };
    let context = (&mut owner as *mut Owner<'_>).cast();
    if writing {
        unsafe {
            crate::bridge::kloda_sftp_publish_bound(
                json.as_ptr(),
                json.len(),
                file.into_raw_fd(),
                socket.into_raw_fd(),
                Some(receipt),
                context,
            )
        }
    } else {
        unsafe {
            crate::bridge::kloda_sftp_read_bound(
                json.as_ptr(),
                json.len(),
                file.into_raw_fd(),
                socket.into_raw_fd(),
                Some(receipt),
                context,
            )
        }
    }
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SftpNativeEngine_publishBound<'a>(
    env: JNIEnv<'a>,
    _: JClass<'a>,
    json: JString<'a>,
    file: jint,
    socket: jint,
    callback: JObject<'a>,
) -> jint {
    run(env, json, file, socket, callback, true)
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SftpNativeEngine_readBound<'a>(
    env: JNIEnv<'a>,
    _: JClass<'a>,
    json: JString<'a>,
    file: jint,
    socket: jint,
    callback: JObject<'a>,
) -> jint {
    run(env, json, file, socket, callback, false)
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SftpNativeEngine_probeFingerprint<'a>(
    mut env: JNIEnv<'a>,
    _: JClass<'a>,
    address: JString<'a>,
    port: jint,
    socket: jint,
) -> jni::sys::jstring {
    let reply = (|| -> String {
        let addr: String = match env.get_string(&address) {
            Ok(value) => value.into(),
            Err(_) => {
                let _ = env.exception_clear();
                if socket >= 0 {
                    drop(unsafe { File::from_raw_fd(socket) });
                }
                return "ERR:1".to_string();
            }
        };
        let Ok(port) = u16::try_from(port) else {
            if socket >= 0 {
                drop(unsafe { File::from_raw_fd(socket) });
            }
            return "ERR:1".to_string();
        };
        let mut buf = [0u8; 128];
        let mut len = 0usize;
        let code = unsafe {
            crate::bridge::kloda_sftp_probe_fingerprint(
                addr.as_ptr(),
                addr.len(),
                port,
                socket,
                buf.as_mut_ptr(),
                buf.len(),
                &mut len,
            )
        };
        if code != 0 {
            return format!("ERR:{code}");
        }
        std::str::from_utf8(&buf[..len])
            .map(ToOwned::to_owned)
            .unwrap_or_else(|_| "ERR:6".to_string())
    })();
    env.new_string(reply)
        .map(|s| s.into_raw())
        .unwrap_or(std::ptr::null_mut())
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SftpNativeEngine_openSession<'a>(
    mut env: JNIEnv<'a>,
    _: JClass<'a>,
    json: JString<'a>,
    socket: jint,
    callback: JObject<'a>,
) -> jni::sys::jlong {
    let socket = (socket >= 0).then(|| unsafe { File::from_raw_fd(socket) });
    let Some(socket) = socket else { return -1 };
    let json: String = match env.get_string(&json) {
        Ok(value) => value.into(),
        Err(_) => {
            let _ = env.exception_clear();
            return -1;
        }
    };
    if json.is_empty() || json.len() > 16384 || callback.is_null() {
        return -1;
    }
    let mut owner = Owner { env, callback };
    let context = (&mut owner as *mut Owner<'_>).cast();
    let mut handle = 0u64;
    let code = unsafe {
        crate::session_handle::kloda_sftp_session_open(
            json.as_ptr(),
            json.len(),
            socket.into_raw_fd(),
            Some(receipt),
            context,
            &mut handle,
        )
    };
    if code == 0 && handle > 0 {
        handle as jni::sys::jlong
    } else {
        -(code.max(1) as jni::sys::jlong)
    }
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SftpNativeEngine_publishSession<'a>(
    mut env: JNIEnv<'a>,
    _: JClass<'a>,
    handle: jni::sys::jlong,
    json: JString<'a>,
    file: jint,
    callback: JObject<'a>,
) -> jint {
    let file = (file >= 0).then(|| unsafe { File::from_raw_fd(file) });
    let Some(file) = file else { return 1 };
    if handle <= 0 || callback.is_null() {
        return 1;
    }
    let json: String = match env.get_string(&json) {
        Ok(value) => value.into(),
        Err(_) => {
            let _ = env.exception_clear();
            return 1;
        }
    };
    if json.is_empty() || json.len() > 16384 {
        return 1;
    }
    let mut owner = Owner { env, callback };
    let context = (&mut owner as *mut Owner<'_>).cast();
    unsafe {
        crate::session_handle::kloda_sftp_session_publish(
            handle as u64,
            json.as_ptr(),
            json.len(),
            file.into_raw_fd(),
            Some(receipt),
            context,
        )
    }
}
#[unsafe(no_mangle)]
pub extern "system" fn Java_com_kloda_sync_SftpNativeEngine_closeSession<'a>(
    _env: JNIEnv<'a>,
    _: JClass<'a>,
    handle: jni::sys::jlong,
) -> jint {
    if handle <= 0 {
        return 1;
    }
    unsafe { crate::session_handle::kloda_sftp_session_close(handle as u64) }
}
