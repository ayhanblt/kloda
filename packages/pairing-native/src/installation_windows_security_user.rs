use super::super::principal::{principals, same, Principals};
use super::{ace_allow_parts, os_check, security};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::ptr::null_mut;
use windows_sys::Win32::{
    Foundation::{GetLastError, ERROR_NONE_MAPPED, GENERIC_ALL, GENERIC_WRITE, HANDLE},
    Security::*,
    Storage::FileSystem::{
        DELETE, FILE_DELETE_CHILD, FILE_WRITE_ATTRIBUTES, FILE_WRITE_EA, WRITE_DAC, WRITE_OWNER,
    },
    System::SystemServices::{
        ACCESS_ALLOWED_ACE_TYPE, ACCESS_ALLOWED_CALLBACK_ACE_TYPE, ACCESS_DENIED_ACE_TYPE,
        ACCESS_DENIED_CALLBACK_ACE_TYPE, ACCESS_DENIED_OBJECT_ACE_TYPE,
    },
};

pub(super) enum UserDirectoryAce {
    Deny,
    Allow(*const ACCESS_ALLOWED_ACE, PSID),
}

// Shared user/MSIX ancestors (%LOCALAPPDATA%, LocalCache\Local, com.kloda.desktop) may carry
// corporate GPO / DLP / MSIX deny ACEs (which only restrict access) or conditional allow ACEs
// (ACCESS_ALLOWED_CALLBACK_ACE, which shares the exact Header/Mask/SidStart prefix).
pub(super) fn user_directory_ace(acl: *mut ACL, index: u32) -> Result<UserDirectoryAce> {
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

pub(in super::super) fn user_directory(handle: HANDLE) -> Result<()> {
    let result = user_directory_inner(handle);
    if let Err(error) = result {
        diagnostic::record(Some(Operation::SecurityValidation), error, None);
    }
    result
}

pub(super) fn is_orphaned_local_account_sid(sid: PSID, machine_domain: Option<[u32; 3]>) -> bool {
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

pub(super) fn is_trusted_user_directory_owner(owner: PSID, principals: &Principals) -> bool {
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

pub(super) fn is_allowed_user_directory_writer(
    sid: PSID,
    ace_flags: u32,
    principals: &Principals,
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
                super::tests::writer_principal(sid);
            }
            return rule!(UnexpectedDirectoryWriter, Err(PairingError::StorageFailure));
        }
    }
    Ok(())
}
