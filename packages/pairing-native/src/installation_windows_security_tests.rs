use super::*;

pub(super) fn writer_principal(sid: PSID) {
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
        owner_rights: base.owner_rights.clone(),
        creator_owner: base.creator_owner.clone(),
        trusted_installer: base.trusted_installer.clone(),
        domain_admins: base.domain_admins.clone(),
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
        owner_rights: base.owner_rights.clone(),
        creator_owner: base.creator_owner.clone(),
        trusted_installer: base.trusted_installer.clone(),
        domain_admins: base.domain_admins.clone(),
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

#[test]
fn corporate_trusted_principals_are_accepted_and_untrusted_rejected() {
    use super::super::principal::{
        build_trusted_installer_sid, derive_user_domain_admins_sid, Principals,
    };

    let base = principals().unwrap();
    let ad_domain = [101u32, 202, 303];
    let mut ad_user_raw = build_nt_account_sid(ad_domain, 1500);
    let ad_domain_admins =
        derive_user_domain_admins_sid(ad_user_raw.as_mut_ptr().cast(), base.machine_domain)
            .expect("AD domain user must derive Domain Admins SID");
    let ti = build_trusted_installer_sid().expect("TrustedInstaller SID must build");

    let corporate_principals = Principals {
        user: base.user.clone(),
        system: base.system.clone(),
        administrators: base.administrators.clone(),
        owner_rights: base.owner_rights.clone(),
        creator_owner: base.creator_owner.clone(),
        trusted_installer: Some(ti.clone()),
        domain_admins: Some(ad_domain_admins.clone()),
        machine_domain: base.machine_domain,
        msix_package: None,
    };

    // Trusted corporate/OS owners and writers are accepted.
    assert!(is_trusted_user_directory_owner(ti.pointer(), &corporate_principals));
    assert!(is_trusted_user_directory_owner(
        ad_domain_admins.pointer(),
        &corporate_principals
    ));
    assert!(is_allowed_user_directory_writer(
        ti.pointer(),
        INHERITED_ACE,
        &corporate_principals
    ));
    assert!(is_allowed_user_directory_writer(
        ad_domain_admins.pointer(),
        INHERITED_ACE,
        &corporate_principals
    ));
    assert!(is_allowed_user_directory_writer(
        corporate_principals.owner_rights.pointer(),
        0,
        &corporate_principals
    ));
    assert!(is_allowed_user_directory_writer(
        corporate_principals.creator_owner.pointer(),
        0,
        &corporate_principals
    ));

    // Foreign Domain Admins and regular AD users remain strictly rejected.
    let mut foreign_da = build_nt_account_sid([999, 888, 777], 512);
    let mut other_ad_user = build_nt_account_sid(ad_domain, 1501);
    assert!(!is_trusted_user_directory_owner(
        foreign_da.as_mut_ptr().cast(),
        &corporate_principals
    ));
    assert!(!is_allowed_user_directory_writer(
        foreign_da.as_mut_ptr().cast(),
        INHERITED_ACE,
        &corporate_principals
    ));
    assert!(!is_allowed_user_directory_writer(
        other_ad_user.as_mut_ptr().cast(),
        INHERITED_ACE,
        &corporate_principals
    ));
}

#[test]
fn user_directory_ace_handles_deny_and_callback_aces_safely() {
    let base = principals().unwrap();
    let mut acl_buf = [0u32; 64];
    let acl = acl_buf.as_mut_ptr().cast::<ACL>();
    assert_ne!(
        unsafe { InitializeAcl(acl, std::mem::size_of_val(&acl_buf) as u32, ACL_REVISION) },
        0
    );
    assert_ne!(
        unsafe {
            AddAccessDeniedAceEx(
                acl,
                ACL_REVISION,
                0,
                DELETE,
                base.user.pointer(),
            )
        },
        0
    );
    assert_ne!(
        unsafe {
            AddAccessAllowedAceEx(
                acl,
                ACL_REVISION,
                0,
                FILE_ALL_ACCESS,
                base.user.pointer(),
            )
        },
        0
    );
    // Deny ACE is classified as Deny (never grants write access).
    assert!(matches!(
        user_directory_ace(acl, 0),
        Ok(UserDirectoryAce::Deny)
    ));
    // Allow ACE is classified as Allow with the user SID.
    let Ok(UserDirectoryAce::Allow(_, sid)) = user_directory_ace(acl, 1) else {
        panic!("expected Allow ACE at index 1");
    };
    assert!(same(sid, &base.user));
    // Mutating the Allow ACE's AceType to ACCESS_ALLOWED_CALLBACK_ACE_TYPE is still parsed cleanly.
    let mut ace_ptr = null_mut();
    assert_ne!(unsafe { GetAce(acl, 1, &mut ace_ptr) }, 0);
    unsafe {
        (*ace_ptr.cast::<ACE_HEADER>()).AceType = ACCESS_ALLOWED_CALLBACK_ACE_TYPE as u8;
    }
    let Ok(UserDirectoryAce::Allow(_, cb_sid)) = user_directory_ace(acl, 1) else {
        panic!("expected Allow for callback ACE");
    };
    assert!(same(cb_sid, &base.user));
    // Strict ace() for protected_inner still rejects callback/deny ACEs.
    assert_eq!(ace(acl, 0).err(), Some(PairingError::StorageFailure));
    assert_eq!(ace(acl, 1).err(), Some(PairingError::StorageFailure));
}
