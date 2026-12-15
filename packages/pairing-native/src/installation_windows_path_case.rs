use super::wide;
use std::{
    ffi::OsString,
    fs::File,
    os::windows::{
        ffi::{OsStrExt, OsStringExt},
        io::{AsRawHandle, FromRawHandle},
    },
    path::{Path, PathBuf},
    ptr::null_mut,
};
use windows_sys::Win32::{
    Foundation::INVALID_HANDLE_VALUE,
    Storage::FileSystem::{
        CreateFileW, GetFinalPathNameByHandleW, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_NAME_NORMALIZED, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, OPEN_EXISTING, VOLUME_NAME_DOS,
    },
};

#[link(name = "kernel32")]
extern "system" {
    fn CompareStringOrdinal(
        lp_string1: *const u16,
        cch_count1: i32,
        lp_string2: *const u16,
        cch_count2: i32,
        b_ignore_case: i32,
    ) -> i32;
}

pub(in super::super) fn same_wide_path_ignore_case(left: &[u16], right: &[u16]) -> bool {
    const CSTR_EQUAL: i32 = 2;
    if left.len() != right.len() || left.len() > i32::MAX as usize {
        return false;
    }
    unsafe {
        CompareStringOrdinal(
            left.as_ptr(),
            left.len() as i32,
            right.as_ptr(),
            right.len() as i32,
            1,
        ) == CSTR_EQUAL
    }
}

pub(in super::super) fn same_path_ignore_case(left: &Path, right: &Path) -> bool {
    let left_wide: Vec<u16> = left.as_os_str().encode_wide().collect();
    let right_wide: Vec<u16> = right.as_os_str().encode_wide().collect();
    same_wide_path_ignore_case(&left_wide, &right_wide)
}

pub(super) fn path_starts_with_ignore_case(path: &Path, prefix: &Path) -> bool {
    let mut path_components = path.components();
    for prefix_component in prefix.components() {
        let Some(path_component) = path_components.next() else {
            return false;
        };
        let left: Vec<u16> = path_component.as_os_str().encode_wide().collect();
        let right: Vec<u16> = prefix_component.as_os_str().encode_wide().collect();
        if !same_wide_path_ignore_case(&left, &right) {
            return false;
        }
    }
    true
}

// Align known-folder casing with NTFS on-disk casing (matching Node's realpathSync) without
// ever following reparse points or adopting a redirected path.
pub(super) fn normalize_existing_case_only(path: PathBuf) -> PathBuf {
    let Ok(expected) = wide(&path) else {
        return path;
    };
    let handle = unsafe {
        CreateFileW(
            expected.as_ptr(),
            FILE_READ_ATTRIBUTES,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            null_mut(),
            OPEN_EXISTING,
            FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT,
            null_mut(),
        )
    };
    if handle == INVALID_HANDLE_VALUE {
        return path;
    }
    let file = unsafe { File::from_raw_handle(handle) };
    let mut actual = vec![0u16; expected.len() + 1];
    let length = unsafe {
        GetFinalPathNameByHandleW(
            file.as_raw_handle(),
            actual.as_mut_ptr(),
            actual.len() as u32,
            FILE_NAME_NORMALIZED | VOLUME_NAME_DOS,
        )
    } as usize;
    let expected_no_nul = &expected[..expected.len() - 1];
    if length == expected_no_nul.len()
        && length > 4
        && same_wide_path_ignore_case(&actual[..length], expected_no_nul)
    {
        // Strip the leading `\\?\` prefix returned by VOLUME_NAME_DOS.
        PathBuf::from(OsString::from_wide(&actual[4..length]))
    } else {
        path
    }
}
