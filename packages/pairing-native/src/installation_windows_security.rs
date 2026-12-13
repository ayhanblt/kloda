use super::principal::{principals, same};
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::{self as diagnostic, Operation};
use std::{ffi::c_void, ptr::null_mut};
use windows_sys::Win32::{
    Foundation::{ERROR_NONE_MAPPED, GetLastError, LocalFree, GENERIC_ALL, GENERIC_WRITE, HANDLE},
    Security::{
        Authorization::{GetSecurityInfo, SE_FILE_OBJECT},
        *,
    },
    Storage::FileSystem::{
        DELETE, FILE_ALL_ACCESS, FILE_DELETE_CHILD, FILE_WRITE_ATTRIBUTES, FILE_WRITE_EA,
        WRITE_DAC, WRITE_OWNER,
    },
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

fn ace(acl: *mut ACL, index: u32) -> Result<(*const ACCESS_ALLOWED_ACE, PSID)> {
    let mut pointer = null_mut();
    os_check(
        unsafe { GetAce(acl, index, &mut pointer) },
        Operation::GetAce,
    )?;
    let header = unsafe { &*pointer.cast::<ACE_HEADER>() };
    let sid_offset = std::mem::offset_of!(ACCESS_ALLOWED_ACE, SidStart);
    if header.AceType as u32 != ACCESS_ALLOWED_ACE_TYPE {
        return rule!(AceType, Err(PairingError::StorageFailure));
    }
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
    if !same(security.owner, &principals.user)
        || (!inherited_sqlite && security.control & SE_DACL_PROTECTED == 0)
    {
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
    if authority != [0, 0, 0, 0, 0, 5]
        || count != 5
        || unsafe { *GetSidSubAuthority(sid, 0) } != 21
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

fn is_trusted_user_directory_owner(
    owner: PSID,
    principals: &super::principal::Principals,
) -> bool {
    same(owner, &principals.user)
        || same(owner, &principals.administrators)
        || same(owner, &principals.system)
}

fn is_allowed_user_directory_writer(
    sid: PSID,
    ace_flags: u32,
    principals: &super::principal::Principals,
) -> bool {
    same(sid, &principals.user)
        || same(sid, &principals.system)
        || same(sid, &principals.administrators)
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
        let (ace, sid) = ace(security.acl, index)?;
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
                writer_principal(sid);
            }
            return rule!(UnexpectedDirectoryWriter, Err(PairingError::StorageFailure));
        }
    }
    Ok(())
}

#[cfg(test)]
fn writer_principal(sid: PSID) {
    use std::io::Write;
    let mut matched = false;
    for (kind, role) in [
        (WinLocalSystemSid, "system"),
        (WinBuiltinAdministratorsSid, "builtin_administrators"),
        (WinAccountAdministratorSid, "account_administrator_relative"),
        (WinAccountDomainAdminsSid, "account_domain_admins_relative"),
        (WinWorldSid, "world"),
        (WinAuthenticatedUserSid, "authenticated_users"),
        (WinBuiltinUsersSid, "builtin_users"),
        (WinCreatorOwnerSid, "creator_owner"),
        (WinCreatorOwnerRightsSid, "owner_rights"),
    ] {
        if unsafe { IsWellKnownSid(sid, kind) } != 0 {
            matched = true;
            let _ = writeln!(std::io::stderr(), "KLODA_FIXTURE_PRINCIPAL role={role}");
        }
    }
    // ace() already bounded and validated this SID; its descriptor is still alive.
    let count = unsafe { *GetSidSubAuthorityCount(sid) };
    let authority = unsafe { (*GetSidIdentifierAuthority(sid)).Value };
    let account_shape = count == 5
        && authority == [0, 0, 0, 0, 0, 5]
        && unsafe { *GetSidSubAuthority(sid, 0) } == 21;
    let _ = writeln!(
        std::io::stderr(),
        "KLODA_FIXTURE_PRINCIPAL role_check_complete=true named_match={matched} account_sid_shape={account_shape}"
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_nt_account_sid(domain: [u32; 3], rid: u32) -> [u8; 28] {
        let mut sid = [0u8; 28];
        sid[0] = 1; // SID_REVISION
        sid[1] = 5; // SubAuthorityCount
        sid[7] = 5; // SECURITY_NT_AUTHORITY
        sid[8..12].copy_from_slice(&21u32.to_le_bytes());
        sid[12..16].copy_from_slice(&domain[0].to_le_bytes());
        sid[16..20].copy_from_slice(&domain[1].to_le_bytes());
        sid[20..24].copy_from_slice(&domain[2].to_le_bytes());
        sid[24..28].copy_from_slice(&rid.to_le_bytes());
        sid
    }

    #[test]
    fn orphaned_local_account_check_rejects_live_builtin_and_foreign_sids() {
        let principals = principals().unwrap();
        let domain = principals
            .machine_domain
            .expect("local machine domain SID must resolve on Windows");

        // Built-in Administrator RID (500) is always rejected even if disabled.
        let mut builtin_admin = build_nt_account_sid(domain, 500);
        assert!(!is_orphaned_local_account_sid(
            builtin_admin.as_mut_ptr().cast(),
            Some(domain)
        ));

        // Reserved RIDs (< 1000) are always rejected.
        let mut low_rid = build_nt_account_sid(domain, 999);
        assert!(!is_orphaned_local_account_sid(
            low_rid.as_mut_ptr().cast(),
            Some(domain)
        ));

        // Foreign / AD domain SID is rejected even when unmapped.
        let foreign_domain = [domain[0].wrapping_add(1), domain[1], domain[2]];
        let mut foreign = build_nt_account_sid(foreign_domain, 999_999_999);
        assert!(!is_orphaned_local_account_sid(
            foreign.as_mut_ptr().cast(),
            Some(domain)
        ));

        // Missing machine domain fails closed.
        let mut orphaned = build_nt_account_sid(domain, 999_999_999);
        assert!(!is_orphaned_local_account_sid(
            orphaned.as_mut_ptr().cast(),
            None
        ));

        // Unmapped local SAM RID >= 1000 is recognized as orphaned.
        assert!(is_orphaned_local_account_sid(
            orphaned.as_mut_ptr().cast(),
            Some(domain)
        ));
    }

    #[test]
    fn trusted_user_directory_owner_accepts_user_admins_system_and_rejects_others() {
        let principals = principals().unwrap();
        let domain = principals
            .machine_domain
            .expect("local machine domain SID must resolve on Windows");

        let well_known = |kind: WELL_KNOWN_SID_TYPE| -> [u32; SECURITY_MAX_SID_SIZE as usize / 4] {
            let mut buf = [0u32; SECURITY_MAX_SID_SIZE as usize / 4];
            let mut size = SECURITY_MAX_SID_SIZE;
            assert_ne!(
                unsafe { CreateWellKnownSid(kind, null_mut(), buf.as_mut_ptr().cast(), &mut size) },
                0
            );
            buf
        };

        let mut admins = well_known(WinBuiltinAdministratorsSid);
        assert!(is_trusted_user_directory_owner(
            admins.as_mut_ptr().cast(),
            principals
        ));

        let mut system = well_known(WinLocalSystemSid);
        assert!(is_trusted_user_directory_owner(
            system.as_mut_ptr().cast(),
            principals
        ));

        let mut world = well_known(WinWorldSid);
        assert!(!is_trusted_user_directory_owner(
            world.as_mut_ptr().cast(),
            principals
        ));

        let mut other = build_nt_account_sid(domain, 999_999_999);
        assert!(!is_trusted_user_directory_owner(
            other.as_mut_ptr().cast(),
            principals
        ));
    }

    #[test]
    fn msix_writer_policy_accepts_only_verified_package_sids() {
        use super::super::principal::{derive_msix_package_sids, Principals};
        use std::ffi::OsStr;

        let base = principals().unwrap();
        let own = derive_msix_package_sids(OsStr::new("AyhanBulut.Kloda_5xwxzqvff59f0"))
            .expect("valid PFN must derive AppContainer and capability SIDs");
        let foreign = derive_msix_package_sids(OsStr::new("Other.ForeignPackage_8wekyb3d8bbwe"))
            .expect("foreign PFN must derive distinct SIDs");

        // Verify exact S-1-15-2 vs S-1-15-3 relationship on the 7 package hash subauthorities.
        unsafe {
            assert_eq!(*GetSidSubAuthority(own.app_container.pointer(), 0), 2);
            assert_eq!(*GetSidSubAuthority(own.capability.pointer(), 0), 3);
            for i in 1..8 {
                assert_eq!(
                    *GetSidSubAuthority(own.app_container.pointer(), i),
                    *GetSidSubAuthority(own.capability.pointer(), i)
                );
            }
        }

        let msix_principals = Principals {
            user: base.user.clone(),
            system: base.system.clone(),
            administrators: base.administrators.clone(),
            machine_domain: base.machine_domain,
            msix_package: Some(own.clone()),
        };

        // Accepts own package's AppContainer SID (S-1-15-2-...) and capability SID (S-1-15-3-...).
        assert!(is_allowed_user_directory_writer(
            own.app_container.pointer(),
            INHERITED_ACE,
            &msix_principals
        ));
        assert!(is_allowed_user_directory_writer(
            own.capability.pointer(),
            INHERITED_ACE,
            &msix_principals
        ));
        assert!(is_allowed_user_directory_writer(
            own.capability.pointer(),
            0,
            &msix_principals
        ));

        // Rejects foreign package SIDs, generic ALL APPLICATION PACKAGES, World, Authenticated Users.
        assert!(!is_allowed_user_directory_writer(
            foreign.app_container.pointer(),
            INHERITED_ACE,
            &msix_principals
        ));
        assert!(!is_allowed_user_directory_writer(
            foreign.capability.pointer(),
            INHERITED_ACE,
            &msix_principals
        ));

        let well_known = |kind: WELL_KNOWN_SID_TYPE| -> [u32; SECURITY_MAX_SID_SIZE as usize / 4] {
            let mut buf = [0u32; SECURITY_MAX_SID_SIZE as usize / 4];
            let mut size = SECURITY_MAX_SID_SIZE;
            assert_ne!(
                unsafe { CreateWellKnownSid(kind, null_mut(), buf.as_mut_ptr().cast(), &mut size) },
                0
            );
            buf
        };
        for kind in [
            WinBuiltinAnyPackageSid,
            WinWorldSid,
            WinAuthenticatedUserSid,
            WinBuiltinUsersSid,
        ] {
            let mut sid = well_known(kind);
            assert!(!is_allowed_user_directory_writer(
                sid.as_mut_ptr().cast(),
                INHERITED_ACE,
                &msix_principals
            ));
        }

        // Non-MSIX context rejects even the package's own SIDs.
        let non_msix_principals = Principals {
            user: base.user.clone(),
            system: base.system.clone(),
            administrators: base.administrators.clone(),
            machine_domain: base.machine_domain,
            msix_package: None,
        };
        assert!(!is_allowed_user_directory_writer(
            own.app_container.pointer(),
            INHERITED_ACE,
            &non_msix_principals
        ));
        assert!(!is_allowed_user_directory_writer(
            own.capability.pointer(),
            INHERITED_ACE,
            &non_msix_principals
        ));
    }
}
