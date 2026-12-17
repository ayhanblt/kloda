#[cfg(target_os = "windows")]
mod imp {
    use std::iter::once;

    #[link(name = "kernel32")]
    extern "system" {
        fn RegisterApplicationRestart(pwzcommandline: *const u16, dwflags: u32) -> i32;
    }

    #[link(name = "netapi32")]
    extern "system" {
        fn NetGetJoinInformation(
            lpserver: *const u16,
            lpnamebuffer: *mut *mut u16,
            buffertype: *mut u32,
        ) -> u32;
        fn NetApiBufferFree(buffer: *const u8) -> u32;
    }

    pub fn register_restart() {
        let args: Vec<u16> = "--kloda-background".encode_utf16().chain(once(0)).collect();
        // 3 = RESTART_NO_CRASH (1) | RESTART_NO_HANG (2): restart on Store update/reboot only.
        let _ = unsafe { RegisterApplicationRestart(args.as_ptr(), 3) };
    }

    pub fn is_domain_joined() -> bool {
        const NET_SETUP_DOMAIN_NAME: u32 = 3;
        let mut name_buf: *mut u16 = std::ptr::null_mut();
        let mut join_status: u32 = 0;
        let status =
            unsafe { NetGetJoinInformation(std::ptr::null(), &mut name_buf, &mut join_status) };
        if !name_buf.is_null() {
            unsafe {
                NetApiBufferFree(name_buf as *const u8);
            }
        }
        status == 0 && join_status == NET_SETUP_DOMAIN_NAME
    }
}

#[cfg(not(target_os = "windows"))]
mod imp {
    pub fn register_restart() {}

    pub fn is_domain_joined() -> bool {
        false
    }
}

pub fn register_restart() {
    imp::register_restart();
}

pub fn is_domain_joined() -> bool {
    imp::is_domain_joined()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn non_windows_defaults_are_safe() {
        register_restart();
        #[cfg(not(target_os = "windows"))]
        assert!(!is_domain_joined());
    }
}
