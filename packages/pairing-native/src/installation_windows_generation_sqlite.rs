use super::{handles, security, OwnerLock};
use crate::startup_diagnostics::Operation;
use std::{
    fs::File,
    os::windows::io::{AsRawHandle, FromRawHandle},
};
use windows_sys::Win32::{Foundation::HANDLE, Storage::FileSystem::*};

impl OwnerLock {
    pub(crate) fn sqlite_validate(&self, leaf: &str, actual: HANDLE) -> bool {
        let Some(pins) = &self._pins._generation else {
            return false;
        };
        let expected = match leaf {
            "pairing.sqlite3" => &pins.database,
            "pairing.sqlite3-wal" => &pins.wal,
            _ => return false,
        };
        let mut original = BY_HANDLE_FILE_INFORMATION::default();
        let mut opened = BY_HANDLE_FILE_INFORMATION::default();
        let mut original_id = FILE_ID_INFO::default();
        let mut actual_id = FILE_ID_INFO::default();
        // Borrow only; SQLite remains the sole owner of its handle.
        if security::os_check(
            unsafe { GetFileInformationByHandle(expected.as_raw_handle(), &mut original) },
            Operation::FileInformation,
        )
        .is_err()
            || security::os_check(
                unsafe { GetFileInformationByHandle(actual, &mut opened) },
                Operation::FileInformation,
            )
            .is_err()
        {
            return false;
        }
        if security::os_check(
            unsafe {
                GetFileInformationByHandleEx(
                    expected.as_raw_handle(),
                    FileIdInfo,
                    (&mut original_id as *mut FILE_ID_INFO).cast(),
                    std::mem::size_of::<FILE_ID_INFO>() as u32,
                )
            },
            Operation::FileInformation,
        )
        .is_err()
            || security::os_check(
                unsafe {
                    GetFileInformationByHandleEx(
                        actual,
                        FileIdInfo,
                        (&mut actual_id as *mut FILE_ID_INFO).cast(),
                        std::mem::size_of::<FILE_ID_INFO>() as u32,
                    )
                },
                Operation::FileInformation,
            )
            .is_err()
        {
            return false;
        }
        // ManuallyDrop borrows the SQLite handle without ever closing it.
        let borrowed = std::mem::ManuallyDrop::new(unsafe { File::from_raw_handle(actual) });
        security::protected(actual, false, true).is_ok()
            && handles::check_final_path(&borrowed, &self.directory.join(leaf)).is_ok()
            && original_id.VolumeSerialNumber == actual_id.VolumeSerialNumber
            && original_id.FileId.Identifier == actual_id.FileId.Identifier
            && opened.dwFileAttributes
                & (FILE_ATTRIBUTE_REPARSE_POINT
                    | FILE_ATTRIBUTE_DIRECTORY
                    | FILE_ATTRIBUTE_OFFLINE
                    | FILE_ATTRIBUTE_RECALL_ON_OPEN
                    | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS)
                == 0
            && opened.nNumberOfLinks == 1
            && unsafe { GetFileType(actual) } == FILE_TYPE_DISK
            && (
                original.dwVolumeSerialNumber,
                original.nFileIndexHigh,
                original.nFileIndexLow,
            ) == (
                opened.dwVolumeSerialNumber,
                opened.nFileIndexHigh,
                opened.nFileIndexLow,
            )
    }
}
