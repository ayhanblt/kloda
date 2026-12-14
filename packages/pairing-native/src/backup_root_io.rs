use crate::error::{PairingError, Result};
use cap_std::fs::{Dir, File, OpenOptions};
use std::io;

#[cfg(unix)]
pub(super) fn identity(directory: &Dir) -> Result<[u8; 24]> {
    use cap_std::fs::MetadataExt;
    let metadata = directory.dir_metadata().map_err(target_error)?;
    if metadata.ino() == 0 {
        return Err(PairingError::NativeUnsupported);
    }
    let mut bytes = [0; 24];
    bytes[..8].copy_from_slice(&metadata.dev().to_be_bytes());
    bytes[16..].copy_from_slice(&metadata.ino().to_be_bytes());
    Ok(bytes)
}

#[cfg(windows)]
pub(super) fn identity(directory: &Dir) -> Result<[u8; 24]> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO,
    };
    let mut information: FILE_ID_INFO = unsafe { std::mem::zeroed() };
    if unsafe {
        GetFileInformationByHandleEx(
            directory.as_raw_handle().cast(),
            FileIdInfo,
            (&mut information as *mut FILE_ID_INFO).cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    } == 0
    {
        return Err(target_error(io::Error::last_os_error()));
    }
    if information.FileId.Identifier == [0; 16] {
        return Err(PairingError::NativeUnsupported);
    }
    let mut bytes = [0; 24];
    bytes[..8].copy_from_slice(&information.VolumeSerialNumber.to_be_bytes());
    bytes[8..].copy_from_slice(&information.FileId.Identifier);
    Ok(bytes)
}

#[cfg(not(any(unix, windows)))]
pub(super) fn identity(_: &Dir) -> Result<[u8; 24]> {
    Err(PairingError::NativeUnsupported)
}

#[cfg(unix)]
pub(crate) fn sync_dir(directory: &Dir) -> Result<()> {
    use std::os::unix::io::{AsRawFd, FromRawFd};
    // Reopen as an O_RDONLY directory fd so fsync works on Linux when cap-std holds an O_PATH fd.
    let fd = unsafe {
        libc::openat(
            directory.as_raw_fd(),
            c".".as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(target_error(io::Error::last_os_error()));
    }
    let file = unsafe { std::fs::File::from_raw_fd(fd) };
    file.sync_all().map_err(target_error)
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn sync_dir(_: &Dir) -> Result<()> {
    Err(PairingError::NativeUnsupported)
}

#[cfg(windows)]
pub(crate) fn sync_dir(directory: &Dir) -> Result<()> {
    // Windows rejects FlushFileBuffers on directory handles with ERROR_ACCESS_DENIED (5)
    // for standard users; NTFS durability is provided by file-handle sync_all().
    let _ = identity(directory)?;
    Ok(())
}

pub(crate) fn open_file(directory: &Dir, name: &str, create: bool, writable: bool) -> Result<File> {
    if name.is_empty()
        || !name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        || matches!(name, "." | "..")
    {
        return Err(PairingError::BackupPathRejected);
    }
    if !create {
        regular(&directory.symlink_metadata(name).map_err(target_error)?)?;
    }
    let mut options = OpenOptions::new();
    options
        .read(true)
        .write(writable || create)
        .create_new(create);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use cap_std::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = directory.open_with(name, &options).map_err(target_error)?;
    regular(&file.metadata().map_err(target_error)?)?;
    Ok(file)
}

pub(crate) fn open_visible_file(directory: &Dir, name: &str, writable: bool) -> Result<File> {
    if matches!(name, "." | "..") || !crate::file_schema::safe_name(name) {
        return Err(PairingError::BackupPathRejected);
    }
    regular(&directory.symlink_metadata(name).map_err(target_error)?)?;
    let mut options = OpenOptions::new();
    options.read(true).write(writable).create_new(false);
    #[cfg(unix)]
    {
        use cap_std::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    #[cfg(windows)]
    {
        use cap_std::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_FLAG_OPEN_REPARSE_POINT;
        options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    }
    let file = directory.open_with(name, &options).map_err(target_error)?;
    regular(&file.metadata().map_err(target_error)?)?;
    Ok(file)
}

fn regular(metadata: &cap_std::fs::Metadata) -> Result<()> {
    if !metadata.is_file() || metadata.is_symlink() {
        return Err(PairingError::BackupPathRejected);
    }
    #[cfg(windows)]
    {
        use cap_std::fs::MetadataExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(PairingError::BackupPathRejected);
        }
    }
    Ok(())
}

#[cfg(unix)]
pub(crate) fn file_identity(file: &File) -> Result<[u8; 24]> {
    use cap_std::fs::MetadataExt;
    let metadata = file.metadata().map_err(target_error)?;
    regular(&metadata)?;
    if metadata.ino() == 0 {
        return Err(PairingError::NativeUnsupported);
    }
    let mut bytes = [0; 24];
    bytes[..8].copy_from_slice(&metadata.dev().to_be_bytes());
    bytes[16..].copy_from_slice(&metadata.ino().to_be_bytes());
    Ok(bytes)
}

#[cfg(windows)]
pub(crate) fn file_identity(file: &File) -> Result<[u8; 24]> {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Storage::FileSystem::{
        FileIdInfo, GetFileInformationByHandleEx, FILE_ID_INFO,
    };
    let mut information: FILE_ID_INFO = unsafe { std::mem::zeroed() };
    if unsafe {
        GetFileInformationByHandleEx(
            file.as_raw_handle().cast(),
            FileIdInfo,
            (&mut information as *mut FILE_ID_INFO).cast(),
            std::mem::size_of::<FILE_ID_INFO>() as u32,
        )
    } == 0
    {
        return Err(target_error(io::Error::last_os_error()));
    }
    if information.FileId.Identifier == [0; 16] {
        return Err(PairingError::NativeUnsupported);
    }
    let mut bytes = [0; 24];
    bytes[..8].copy_from_slice(&information.VolumeSerialNumber.to_be_bytes());
    bytes[8..].copy_from_slice(&information.FileId.Identifier);
    Ok(bytes)
}

#[cfg(not(any(unix, windows)))]
pub(crate) fn file_identity(_: &File) -> Result<[u8; 24]> {
    Err(PairingError::NativeUnsupported)
}

pub(crate) fn target_error(error: io::Error) -> PairingError {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::{ERROR_LOCK_VIOLATION, ERROR_SHARING_VIOLATION};
        let code = error.raw_os_error();
        if code == Some(ERROR_SHARING_VIOLATION as i32) || code == Some(ERROR_LOCK_VIOLATION as i32)
        {
            return PairingError::BackupBusy;
        }
    }
    match error.kind() {
        io::ErrorKind::WouldBlock => PairingError::BackupBusy,
        io::ErrorKind::PermissionDenied => PairingError::BackupPermissionDenied,
        io::ErrorKind::StorageFull | io::ErrorKind::QuotaExceeded => PairingError::BackupFull,
        io::ErrorKind::InvalidInput | io::ErrorKind::NotADirectory => {
            PairingError::BackupPathRejected
        }
        _ => PairingError::BackupUnavailable,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn full_or_quota_exhausted_target_is_not_missing_or_permission_denied() {
        for kind in [io::ErrorKind::StorageFull, io::ErrorKind::QuotaExceeded] {
            assert_eq!(
                target_error(io::Error::from(kind)),
                PairingError::BackupFull
            );
        }
        assert_eq!(
            target_error(io::Error::from(io::ErrorKind::PermissionDenied)),
            PairingError::BackupPermissionDenied
        );
    }

    #[cfg(windows)]
    #[test]
    fn sharing_and_lock_violations_are_retryable_not_permanent_permissions() {
        for code in [32, 33] {
            assert_eq!(
                target_error(io::Error::from_raw_os_error(code)),
                PairingError::BackupBusy
            );
        }
        assert_eq!(
            target_error(io::Error::from_raw_os_error(5)),
            PairingError::BackupPermissionDenied
        );
    }

    #[cfg(windows)]
    #[test]
    fn sync_dir_succeeds_on_local_windows_directory() {
        use cap_std::ambient_authority;
        let dir = std::env::temp_dir().join(format!("kloda-sync-dir-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let opened = Dir::open_ambient_dir(&dir, ambient_authority()).unwrap();
        assert_eq!(sync_dir(&opened), Ok(()));
        drop(opened);
        let _ = std::fs::remove_dir_all(&dir);
    }
}
