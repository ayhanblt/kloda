use super::principal::{principals, same};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::{ffi::c_void, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{GetLastError, LocalFree, ERROR_NONE_MAPPED, GENERIC_ALL, GENERIC_WRITE, HANDLE},
    Security::{
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        *,
    },
    Storage::FileSystem::{
        DELETE, FILE_ALL_ACCESS, FILE_DELETE_CHILD, FILE_WRITE_ATTRIBUTES, FILE_WRITE_EA,
        WRITE_DAC, WRITE_OWNER,
    },
    System::SystemServices::{
        ACCESS_ALLOWED_ACE_TYPE, ACCESS_ALLOWED_CALLBACK_ACE_TYPE, ACCESS_DENIED_ACE_TYPE,
        ACCESS_DENIED_CALLBACK_ACE_TYPE, ACCESS_DENIED_OBJECT_ACE_TYPE,
    },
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

enum UserDirectoryAce {
    Deny,
    Allow(*const ACCESS_ALLOWED_ACE, PSID),
}

// Shared user/MSIX ancestors (%LOCALAPPDATA%, LocalCache\Local, com.kloda.desktop) may carry
// corporate GPO / DLP / MSIX deny ACEs (which only restrict access) or conditional allow ACEs
// (ACCESS_ALLOWED_CALLBACK_ACE, which shares the exact Header/Mask/SidStart prefix).
fn user_directory_ace(acl: *mut ACL, index: u32) -> Result<UserDirectoryAce> {
    let mut pointer = null_mut();
    os_check(
        unsafe { GetAce(acl, index, &mut pointer) },
        Operation::GetAce,
    )?;
    let header = unsafe { &*pointer.cast::<ACE_HEADER>() };
    match header.AceType as u32 {
        ACCESS_DENIED_ACE_TYPE
        | ACCESS_DENIED_CALLBACK_ACE_TYPE
        | ACCESS_DENIED_OBJECT_ACE_TYPE => {
            if (header.AceSize as usize) < std::mem::size_of::<ACE_HEADER>() {
                return rule!(AceHeaderSize, Err(PairingError::StorageFailure));
            }
            Ok(UserDirectoryAce::Deny)
        }
        ACCESS_ALLOWED_ACE_TYPE | ACCESS_ALLOWED_CALLBACK_ACE_TYPE => {
            let (ace, sid) = ace_allow_parts(pointer, header)?;
            Ok(UserDirectoryAce::Allow(ace, sid))
        }
        _ => rule!(AceType, Err(PairingError::StorageFailure)),
    }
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

pub(super) fn user_directory(handle: HANDLE) -> Result<()> {
    let result = user_directory_inner(handle);
    if let Err(error) = result {
        diagnostic::record(Some(Operation::SecurityValidation), error, None);
    }
    result
}
fn is_orphaned_local_account_sid(sid: PSID, machine_domain: Option<[u32; 3]>) -> bool {
    let Some(domain) = machine_domain else {
        return false;
    };
    // `ace()` already bounded and validated `sid` via `IsValidSid`.
    let authority = unsafe { (*GetSidIdentifierAuthority(sid)).Value };
    let count = unsafe { *GetSidSubAuthorityCount(sid) };
    if authority != [0, 0, 0, 0, 0, 5] || count != 5 || unsafe { *GetSidSubAuthority(sid, 0) } != 21
    {
        return false;
    }
    let sid_domain = [
        unsafe { *GetSidSubAuthority(sid, 1) },
        unsafe { *GetSidSubAuthority(sid, 2) },
        unsafe { *GetSidSubAuthority(sid, 3) },
    ];
    let rid = unsafe { *GetSidSubAuthority(sid, 4) };
    if sid_domain != domain || rid < 1000 {
        return false;
    }
    let mut name = [0u16; 256];
    let mut name_len = name.len() as u32;
    let mut ref_domain = [0u16; 256];
    let mut ref_domain_len = ref_domain.len() as u32;
    let mut sid_use = 0;
    let ok = unsafe {
        LookupAccountSidW(
            std::ptr::null(),
            sid,
            name.as_mut_ptr(),
            &mut name_len,
            ref_domain.as_mut_ptr(),
            &mut ref_domain_len,
            &mut sid_use,
        )
    };
    ok == 0 && unsafe { GetLastError() } == ERROR_NONE_MAPPED
}

fn is_trusted_user_directory_owner(owner: PSID, principals: &super::principal::Principals) -> bool {
    same(owner, &principals.user)
        || same(owner, &principals.administrators)
        || same(owner, &principals.system)
        || principals
            .trusted_installer
            .as_ref()
            .is_some_and(|sid| same(owner, sid))
        || principals
            .domain_admins
            .as_ref()
            .is_some_and(|sid| same(owner, sid))
}

fn is_allowed_user_directory_writer(
    sid: PSID,
    ace_flags: u32,
    principals: &super::principal::Principals,
) -> bool {
    same(sid, &principals.user)
        || same(sid, &principals.system)
        || same(sid, &principals.administrators)
        || same(sid, &principals.owner_rights)
        || same(sid, &principals.creator_owner)
        || principals
            .trusted_installer
            .as_ref()
            .is_some_and(|ti| same(sid, ti))
        || principals
            .domain_admins
            .as_ref()
            .is_some_and(|da| same(sid, da))
        || principals
            .msix_package
            .as_ref()
            .is_some_and(|pkg| same(sid, &pkg.app_container) || same(sid, &pkg.capability))
        || (ace_flags & INHERITED_ACE != 0
            && is_orphaned_local_account_sid(sid, principals.machine_domain))
}

fn user_directory_inner(handle: HANDLE) -> Result<()> {
    let principals = rule!(Principals, principals())?;
    let security = security(handle)?;
    if !is_trusted_user_directory_owner(security.owner, principals) {
        return rule!(UserDirectoryOwner, Err(PairingError::StorageFailure));
    }
    let mutation = DELETE
        | FILE_DELETE_CHILD
        | WRITE_DAC
        | WRITE_OWNER
        | FILE_WRITE_ATTRIBUTES
        | FILE_WRITE_EA
        | GENERIC_ALL
        | GENERIC_WRITE;
    for index in 0..unsafe { (*security.acl).AceCount } as u32 {
        let UserDirectoryAce::Allow(ace, sid) = user_directory_ace(security.acl, index)? else {
            continue;
        };
        let ace = unsafe { &*ace };
        if ace.Header.AceFlags as u32 & INHERIT_ONLY_ACE == 0
            && ace.Mask & mutation != 0
            && !is_allowed_user_directory_writer(sid, ace.Header.AceFlags as u32, principals)
        {
            #[cfg(test)]
            {
                use std::io::Write;
                let _ = writeln!(
                    std::io::stderr(),
                    "KLODA_FIXTURE_WRITER owner_match=true principal=other ace_type={} ace_size={} ace_flags={} mask={} mutation_overlap={}",
                    ace.Header.AceType,
                    ace.Header.AceSize,
                    ace.Header.AceFlags,
                    ace.Mask,
                    ace.Mask & mutation,
                );
                tests::writer_principal(sid);
            }
            return rule!(UnexpectedDirectoryWriter, Err(PairingError::StorageFailure));
        }
    }
    Ok(())
}

#[cfg(test)]
#[path = "installation_windows_security_tests.rs"]
mod tests;
