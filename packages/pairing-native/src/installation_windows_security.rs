use super::principal::{principals, same};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::{ffi::c_void, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{GetLastError, LocalFree, HANDLE},
    Security::{
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        *,
    },
    Storage::FileSystem::FILE_ALL_ACCESS,
    System::SystemServices::ACCESS_ALLOWED_ACE_TYPE,
};

// Windows builds record the failed predicate label (no paths); non-Windows evaluates directly.
macro_rules! rule {
    ($name:ident, $expression:expr) => {{
        #[cfg(any(target_os = "windows", test))]
        {
            diagnostic::at(
                crate::startup_diagnostics::Stage::SecurityRule(
                    crate::startup_diagnostics::SecurityRule::$name,
                ),
                || $expression,
            )
        }
        #[cfg(not(any(target_os = "windows", test)))]
        {
            $expression
        }
    }};
}

#[path = "installation_windows_security_user.rs"]
mod user;
pub(super) use user::user_directory;
#[cfg(test)]
use user::{
    is_allowed_user_directory_writer, is_orphaned_local_account_sid,
    is_trusted_user_directory_owner, user_directory_ace, UserDirectoryAce,
};

pub(super) fn check(value: i32) -> Result<()> {
    if value == 0 {
        diagnostic::record(
            Some(Operation::SecurityValidation),
            PairingError::StorageFailure,
            None,
        );
        Err(PairingError::StorageFailure)
    } else {
        Ok(())
    }
}

pub(super) fn os_check(value: i32, operation: Operation) -> Result<()> {
    if value == 0 {
        let code = unsafe { GetLastError() };
        diagnostic::record(Some(operation), PairingError::StorageFailure, Some(code));
        Err(PairingError::StorageFailure)
    } else {
        Ok(())
    }
}

struct Descriptor(*mut c_void);
impl Drop for Descriptor {
    fn drop(&mut self) {
        unsafe {
            LocalFree(self.0);
        }
    }
}
struct Security {
    _descriptor: Descriptor,
    owner: PSID,
    acl: *mut ACL,
    control: u16,
}
fn security(handle: HANDLE) -> Result<Security> {
    let mut descriptor = null_mut();
    let mut owner = null_mut();
    let mut acl = null_mut();
    let status = unsafe {
        GetSecurityInfo(
            handle,
            SE_FILE_OBJECT,
            OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION,
            &mut owner,
            null_mut(),
            &mut acl,
            null_mut(),
            &mut descriptor,
        )
    };
    let descriptor = Descriptor(descriptor);
    if status != 0 {
        diagnostic::record(
            Some(Operation::SecurityInfo),
            PairingError::StorageFailure,
            Some(status),
        );
    }
    if status != 0 || descriptor.0.is_null() || owner.is_null() || acl.is_null() {
        return rule!(DescriptorPresence, Err(PairingError::StorageFailure));
    }
    rule!(OwnerSidValidity, check(unsafe { IsValidSid(owner) }))?;
    rule!(AclValidity, check(unsafe { IsValidAcl(acl) }))?;
    let mut control = 0;
    let mut revision = 0;
    os_check(
        unsafe { GetSecurityDescriptorControl(descriptor.0, &mut control, &mut revision) },
        Operation::GetControl,
    )?;
    Ok(Security {
        _descriptor: descriptor,
        owner,
        acl,
        control,
    })
}

fn ace_allow_parts(
    pointer: *mut c_void,
    header: &ACE_HEADER,
) -> Result<(*const ACCESS_ALLOWED_ACE, PSID)> {
    let sid_offset = std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart);
    if (header.AceSize as usize) < sid_offset + 8 {
        return rule!(AceHeaderSize, Err(PairingError::StorageFailure));
    }
    let sid = unsafe { pointer.cast::<u8>().add(sid_offset).cast::<c_void>() };
    // Bound the variable-length SID before IsValidSid/GetLengthSid may read it.
    let count = unsafe { *sid.cast::<u8>().add(1) } as usize;
    if sid_offset + 8 + count * 4 > header.AceSize as usize {
        return rule!(AceSidBounds, Err(PairingError::StorageFailure));
    }
    rule!(AceSidValidity, check(unsafe { IsValidSid(sid) }))?;
    Ok((pointer.cast(), sid))
}

fn ace(acl: *mut ACL, index: u32) -> Result<(*const ACCESS_ALLOWED_ACE, PSID)> {
    let mut pointer = null_mut();
    os_check(
        unsafe { GetAce(acl, index, &mut pointer) },
        Operation::GetAce,
    )?;
    let header = unsafe { &*pointer.cast::<ACE_HEADER>() };
    if header.AceType as u32 != ACCESS_ALLOWED_ACE_TYPE {
        return rule!(AceType, Err(PairingError::StorageFailure));
    }
    ace_allow_parts(pointer, header)
}

pub(super) fn protected(handle: HANDLE, directory: bool, inherited_sqlite: bool) -> Result<()> {
    let result = protected_inner(handle, directory, inherited_sqlite);
    if let Err(error) = result {
        diagnostic::record(Some(Operation::SecurityValidation), error, None);
    }
    result
}
fn protected_inner(handle: HANDLE, directory: bool, inherited_sqlite: bool) -> Result<()> {
    let principals = rule!(Principals, principals())?;
    let security = security(handle)?;
    // SQLite creates database/WAL/SHM files with NULL security attributes, so elevated or
    // UAC-disabled administrator tokens assign BUILTIN\Administrators as TokenOwner while
    // inheriting our protected two-ACE DACL (user + SYSTEM).
    let owner_ok = same(security.owner, &principals.user)
        || (inherited_sqlite && same(security.owner, &principals.administrators));
    if !owner_ok || (!inherited_sqlite && security.control & SE_DACL_PROTECTED == 0) {
        return rule!(
            ProtectedOwnerAndInheritance,
            Err(PairingError::StorageFailure)
        );
    }
    if unsafe { (*security.acl).AceCount } != 2 {
        return rule!(ProtectedAceCount, Err(PairingError::StorageFailure));
    }
    let mut seen = [false; 2];
    for index in 0..2 {
        let (ace, sid) = ace(security.acl, index)?;
        let ace = unsafe { &*ace };
        let flags = if directory {
            (OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE) as u8
        } else if inherited_sqlite && security.control & SE_DACL_PROTECTED == 0 {
            INHERITED_ACE as u8
        } else {
            0
        };
        if ace.Mask != FILE_ALL_ACCESS || ace.Header.AceFlags != flags {
            return rule!(ProtectedAceMaskAndFlags, Err(PairingError::StorageFailure));
        }
        let slot = if same(sid, &principals.user) {
            0
        } else if same(sid, &principals.system) {
            1
        } else {
            return rule!(ProtectedAcePrincipal, Err(PairingError::StorageFailure));
        };
        if seen[slot] {
            return rule!(
                ProtectedDuplicatePrincipal,
                Err(PairingError::StorageFailure)
            );
        }
        seen[slot] = true;
    }
    Ok(())
}

#[cfg(test)]
#[path = "installation_windows_security_tests.rs"]
mod tests;
