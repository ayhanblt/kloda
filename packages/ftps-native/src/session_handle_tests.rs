use super::*;
use std::{io::Read, os::fd::IntoRawFd, os::unix::net::UnixStream, ptr};

unsafe extern "C" fn allow(_: *mut c_void, _: i32, _: u64) -> i32 {
    0
}
unsafe extern "C" fn deny_connect(_: *mut c_void, _: *const u8, _: usize, _: u16) -> i32 {
    -1
}

#[test]
fn invalid_handles_and_malformed_open_fail_closed_and_consume_fds() {
    assert_eq!(
        unsafe { kloda_ftps_session_close(0, None, None, ptr::null_mut()) },
        Error::Invalid as i32
    );
    assert_eq!(
        unsafe { kloda_ftps_session_close(999_999, None, None, ptr::null_mut()) },
        Error::Invalid as i32
    );
    let (ours, mut peer) = UnixStream::pair().unwrap();
    let mut out = 0u64;
    assert_eq!(
        unsafe {
            kloda_ftps_session_open(
                b"{".as_ptr(),
                1,
                ours.into_raw_fd(),
                Some(allow),
                Some(deny_connect),
                ptr::null_mut(),
                &mut out,
            )
        },
        Error::Invalid as i32
    );
    assert_eq!(out, 0);
    assert_eq!(peer.read(&mut [0u8; 1]).unwrap(), 0);
}
