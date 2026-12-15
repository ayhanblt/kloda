use super::*;
use std::ffi::OsStr;
use std::os::windows::ffi::OsStrExt;

#[link(name = "userenv")]
extern "system" {
    fn DeriveAppContainerSidFromAppContainerName(
        psz_app_container_name: *const u16,
        ppsid_app_container_sid: *mut PSID,
    ) -> i32;
}

#[test]
fn sha256_msix_sid_derivation_matches_win32_derive_app_container_sid() {
    for pfn in [
        "AyhanBulut.Kloda_5xwxzqvff59f0",
        "Other.ForeignPackage_8wekyb3d8bbwe",
    ] {
        let derived = derive_msix_package_sids(OsStr::new(pfn))
            .expect("valid PFN must derive AppContainer and capability SIDs");
        let wide: Vec<u16> = OsStr::new(pfn).encode_wide().chain([0]).collect();
        let mut win32_sid = null_mut();
        let hr =
            unsafe { DeriveAppContainerSidFromAppContainerName(wide.as_ptr(), &mut win32_sid) };
        assert_eq!(hr, 0);
        assert!(!win32_sid.is_null());
        let equal = unsafe { EqualSid(derived.app_container.pointer(), win32_sid) };
        unsafe { FreeSid(win32_sid) };
        assert_ne!(equal, 0, "derived SID must match Win32 API for {pfn}");
    }
    assert!(derive_msix_package_sids(OsStr::new("")).is_none());
}

#[test]
fn trusted_installer_and_domain_admins_sid_derivation_match_windows_format() {
    let ti = build_trusted_installer_sid().expect("TrustedInstaller SID must be valid");
    unsafe {
        assert_eq!(
            (*GetSidIdentifierAuthority(ti.pointer())).Value,
            [0, 0, 0, 0, 0, 5]
        );
        assert_eq!(*GetSidSubAuthorityCount(ti.pointer()), 6);
        assert_eq!(*GetSidSubAuthority(ti.pointer(), 0), 80);
        assert_eq!(*GetSidSubAuthority(ti.pointer(), 1), 956_008_885);
        assert_eq!(*GetSidSubAuthority(ti.pointer(), 5), 2_271_478_464);
    }

    // AD domain user (different from machine domain) derives RID 512 (Domain Admins).
    let mut ad_user = Sid::zeroed();
    let nt_auth = SID_IDENTIFIER_AUTHORITY {
        Value: [0, 0, 0, 0, 0, 5],
    };
    assert_ne!(
        unsafe { InitializeSid(ad_user.mut_pointer(), &nt_auth, 5) },
        0
    );
    unsafe {
        *GetSidSubAuthority(ad_user.mut_pointer(), 0) = 21;
        *GetSidSubAuthority(ad_user.mut_pointer(), 1) = 111;
        *GetSidSubAuthority(ad_user.mut_pointer(), 2) = 222;
        *GetSidSubAuthority(ad_user.mut_pointer(), 3) = 333;
        *GetSidSubAuthority(ad_user.mut_pointer(), 4) = 1104;
    }
    let derived = derive_user_domain_admins_sid(ad_user.pointer(), Some([1, 2, 3]))
        .expect("AD domain user must derive Domain Admins SID");
    unsafe {
        assert_eq!(*GetSidSubAuthority(derived.pointer(), 1), 111);
        assert_eq!(*GetSidSubAuthority(derived.pointer(), 2), 222);
        assert_eq!(*GetSidSubAuthority(derived.pointer(), 3), 333);
        assert_eq!(*GetSidSubAuthority(derived.pointer(), 4), 512);
    }
    // Local machine SAM user does not derive a Domain Admins SID.
    assert!(derive_user_domain_admins_sid(ad_user.pointer(), Some([111, 222, 333])).is_none());

    // Entra ID user (S-1-12-1-...) does not derive an AD Domain Admins SID.
    let mut entra_user = Sid::zeroed();
    let entra_auth = SID_IDENTIFIER_AUTHORITY {
        Value: [0, 0, 0, 0, 0, 12],
    };
    assert_ne!(
        unsafe { InitializeSid(entra_user.mut_pointer(), &entra_auth, 5) },
        0
    );
    unsafe {
        *GetSidSubAuthority(entra_user.mut_pointer(), 0) = 1;
        *GetSidSubAuthority(entra_user.mut_pointer(), 1) = 10;
        *GetSidSubAuthority(entra_user.mut_pointer(), 2) = 20;
        *GetSidSubAuthority(entra_user.mut_pointer(), 3) = 30;
        *GetSidSubAuthority(entra_user.mut_pointer(), 4) = 40;
    }
    assert!(derive_user_domain_admins_sid(entra_user.pointer(), Some([1, 2, 3])).is_none());
}
