use super::super::super::principal::{
    build_trusted_installer_sid, derive_user_domain_admins_sid, Principals,
};
use super::super::*;
use super::build_nt_account_sid;
use windows_sys::Win32::{
    Storage::FileSystem::{DELETE, FILE_ALL_ACCESS},
    System::SystemServices::ACCESS_ALLOWED_CALLBACK_ACE_TYPE,
};

#[test]
fn corporate_trusted_principals_are_accepted_and_untrusted_rejected() {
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
    assert!(is_trusted_user_directory_owner(
        ti.pointer(),
        &corporate_principals
    ));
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
        unsafe { AddAccessDeniedAceEx(acl, ACL_REVISION, 0, DELETE, base.user.pointer()) },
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
