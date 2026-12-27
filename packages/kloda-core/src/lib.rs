//! Unified mobile native library combining pairing, SMB, SFTP, FTPS, and optional S3.
//! Explicit re-exports prevent LTO / linker GC from stripping any C FFI or JNI symbol.

#[cfg(all(target_os = "android", feature = "android-jni"))]
pub use kloda_pairing_native::jni_bridge::{
    Java_com_kloda_sync_KlodaPairingJni_approve, Java_com_kloda_sync_KlodaPairingJni_cancel,
    Java_com_kloda_sync_KlodaPairingJni_close, Java_com_kloda_sync_KlodaPairingJni_deny,
    Java_com_kloda_sync_KlodaPairingJni_open, Java_com_kloda_sync_KlodaPairingJni_removePairing,
    Java_com_kloda_sync_KlodaPairingJni_resume, Java_com_kloda_sync_KlodaPairingJni_scan,
    Java_com_kloda_sync_KlodaPairingJni_setCellularAllowed,
    Java_com_kloda_sync_KlodaPairingJni_setDeviceName,
    Java_com_kloda_sync_KlodaPairingJni_setForeground,
    Java_com_kloda_sync_KlodaPairingJni_setRemoteEnabled,
    Java_com_kloda_sync_KlodaPairingJni_status, Java_com_kloda_sync_KlodaPairingJni_transfer,
};

#[cfg(all(feature = "ios-ffi", any(target_os = "ios", test)))]
pub use kloda_pairing_native::ios_bridge::{
    kloda_ios_background_begin, kloda_ios_background_end, kloda_ios_background_transfer,
    kloda_ios_open, kloda_ios_reply_free, kloda_ios_request, kloda_ios_set_cellular_allowed,
    kloda_ios_set_device_name, kloda_ios_set_foreground, kloda_ios_set_remote_enabled,
    kloda_ios_suspend, kloda_ios_transfer,
};

#[cfg(all(feature = "ios-ffi", target_os = "ios"))]
pub use kloda_pairing_native::ios_lan_socket::{
    kloda_ios_lan_connect, kloda_ios_lan_current, kloda_ios_lan_lease_check,
    kloda_ios_lan_lease_close, kloda_ios_lan_lease_connect, kloda_ios_lan_lease_open,
    kloda_ios_lan_with_socket,
};

#[cfg(all(unix, feature = "smb"))]
pub use kloda_storage_native::{
    bridge::kloda_smb_publish,
    bridge_socket::kloda_smb_publish_bound,
    read_bound::kloda_smb_read_bound,
    session_handle::{kloda_smb_session_close, kloda_smb_session_open, kloda_smb_session_publish},
};

#[cfg(all(target_os = "android", feature = "android-jni", feature = "smb"))]
pub use kloda_storage_native::android_jni::{
    Java_com_kloda_sync_SmbNativeEngine_closeSession,
    Java_com_kloda_sync_SmbNativeEngine_openSession, Java_com_kloda_sync_SmbNativeEngine_publish,
    Java_com_kloda_sync_SmbNativeEngine_publishBound,
    Java_com_kloda_sync_SmbNativeEngine_publishSession,
    Java_com_kloda_sync_SmbNativeEngine_readBound,
};

#[cfg(all(unix, feature = "sftp"))]
pub use kloda_sftp_native::{
    bridge::{kloda_sftp_probe_fingerprint, kloda_sftp_publish_bound, kloda_sftp_read_bound},
    session_handle::{
        kloda_sftp_session_close, kloda_sftp_session_open, kloda_sftp_session_publish,
    },
};

#[cfg(all(target_os = "android", feature = "android-jni", feature = "sftp"))]
pub use kloda_sftp_native::android_jni::{
    Java_com_kloda_sync_SftpNativeEngine_closeSession,
    Java_com_kloda_sync_SftpNativeEngine_openSession,
    Java_com_kloda_sync_SftpNativeEngine_probeFingerprint,
    Java_com_kloda_sync_SftpNativeEngine_publishBound,
    Java_com_kloda_sync_SftpNativeEngine_publishSession,
    Java_com_kloda_sync_SftpNativeEngine_readBound,
};

#[cfg(all(unix, feature = "ftps"))]
pub use kloda_ftps_native::{
    bridge::{kloda_ftps_publish_bound, kloda_ftps_read_bound},
    session_handle::{
        kloda_ftps_session_close, kloda_ftps_session_open, kloda_ftps_session_publish,
    },
};

#[cfg(all(target_os = "android", feature = "android-jni", feature = "ftps"))]
pub use kloda_ftps_native::android_jni::{
    Java_com_kloda_sync_FtpsNativeEngine_closeSession,
    Java_com_kloda_sync_FtpsNativeEngine_openSession,
    Java_com_kloda_sync_FtpsNativeEngine_publishBound,
    Java_com_kloda_sync_FtpsNativeEngine_publishSession,
    Java_com_kloda_sync_FtpsNativeEngine_readBound,
};

#[cfg(all(unix, feature = "s3"))]
pub use kloda_s3_native::bridge::kloda_s3_json_v1;

#[cfg(all(target_os = "android", feature = "android-jni", feature = "s3"))]
pub use kloda_s3_native::bridge::Java_com_kloda_sync_S3NativeEngine_process;

pub use kloda_sync_engine::ffi::{
    kloda_sync_engine_create, kloda_sync_engine_destroy, kloda_sync_engine_eval,
    kloda_sync_engine_next_action, kloda_sync_engine_report_outcome,
};

#[cfg(all(target_os = "android", feature = "android-jni"))]
pub use kloda_sync_engine::android_jni::{
    Java_com_kloda_sync_SyncEngineJni_create, Java_com_kloda_sync_SyncEngineJni_destroy,
    Java_com_kloda_sync_SyncEngineJni_eval, Java_com_kloda_sync_SyncEngineJni_nextAction,
    Java_com_kloda_sync_SyncEngineJni_reportOutcome,
};
