use super::security::os_check;
use crate::error::{PairingError, Result};
use crate::startup_diagnostics::Operation;
use std::{
    ffi::{c_void, OsStr},
    fs::File,
    mem::{size_of, size_of_val},
    os::windows::io::{AsRawHandle, FromRawHandle},
    ptr::{self, null_mut},
    sync::LazyLock,
};
use windows_sys::Win32::{
    Security::*,
    Storage::FileSystem::FILE_ALL_ACCESS,
    System::{
        SystemServices::SECURITY_DESCRIPTOR_REVISION,
        Threading::{GetCurrentProcess, OpenProcessToken},
    },
};

#[derive(Clone)]
pub(super) struct Sid([u32; SECURITY_MAX_SID_SIZE as usize / 4]);
impl Sid {
    pub(super) fn pointer(&self) -> PSID {
        self.0.as_ptr().cast_mut().cast()
    }
    fn mut_pointer(&mut self) -> PSID {
        self.0.as_mut_ptr().cast()
    }
    fn well_known(kind: WELL_KNOWN_SID_TYPE) -> Result<Self> {
        let mut sid = Self([0; SECURITY_MAX_SID_SIZE as usize / 4]);
        let mut size = SECURITY_MAX_SID_SIZE;
        os_check(
            unsafe { CreateWellKnownSid(kind, null_mut(), sid.0.as_mut_ptr().cast(), &mut size) },
            Operation::WellKnownSid,
        )?;
        Ok(sid)
    }
}

#[derive(Clone)]
pub(super) struct MsixPackageSids {
    pub(super) app_container: Sid,
    pub(super) capability: Sid,
}

fn build_app_package_sid(base_rid: u32, hash: &[u8]) -> Option<Sid> {
    if hash.len() < 28 {
        return None;
    }
    let mut sid = Sid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
    let authority = SID_IDENTIFIER_AUTHORITY {
        Value: [0, 0, 0, 0, 0, 15],
    };
    if unsafe { InitializeSid(sid.mut_pointer(), &authority, 8) } == 0 {
        return None;
    }
    unsafe {
        *GetSidSubAuthority(sid.mut_pointer(), 0) = base_rid;
        for index in 0..7 {
            let start = index * 4;
            let value = u32::from_le_bytes(hash[start..start + 4].try_into().ok()?);
            *GetSidSubAuthority(sid.mut_pointer(), (index + 1) as u32) = value;
        }
    }
    (unsafe { IsValidSid(sid.pointer()) } != 0).then_some(sid)
}

// Windows computes AppContainer SIDs as S-1-15-2-<7 LE u32s of SHA-256(UTF-16LE(lowercase(PFN)))>
// and grants LocalCache/LocalState/TempState access to the matching S-1-15-3-... package capability SID.
// DeriveAppContainerSidFromAppContainerName returns S_OK + NULL inside packaged MSIX processes, so derive directly.
pub(super) fn derive_msix_package_sids(name: &OsStr) -> Option<MsixPackageSids> {
    let text = name.to_str()?;
    if text.is_empty() || text.contains('\0') {
        return None;
    }
    let lower = text.to_lowercase();
    let mut utf16le = Vec::with_capacity(lower.len() * 2);
    for unit in lower.encode_utf16() {
        utf16le.extend_from_slice(&unit.to_le_bytes());
    }
    let digest = ring::digest::digest(&ring::digest::SHA256, &utf16le);
    let hash = digest.as_ref();
    Some(MsixPackageSids {
        app_container: build_app_package_sid(2, hash)?,
        capability: build_app_package_sid(3, hash)?,
    })
}

pub(super) struct Principals {
    pub(super) user: Sid,
    pub(super) system: Sid,
    pub(super) administrators: Sid,
    pub(super) owner_rights: Sid,
    pub(super) creator_owner: Sid,
    pub(super) trusted_installer: Option<Sid>,
    pub(super) domain_admins: Option<Sid>,
    pub(super) machine_domain: Option<[u32; 3]>,
    pub(super) msix_package: Option<MsixPackageSids>,
}

// Well-known OS service SID for NT SERVICE\TrustedInstaller:
// S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464.
pub(super) fn build_trusted_installer_sid() -> Option<Sid> {
    let mut sid = Sid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
    let authority = SID_IDENTIFIER_AUTHORITY {
        Value: [0, 0, 0, 0, 0, 5],
    };
    if unsafe { InitializeSid(sid.mut_pointer(), &authority, 6) } == 0 {
        return None;
    }
    let sub_authorities = [
        80u32,
        956_008_885,
        3_418_522_649,
        1_831_038_044,
        1_853_292_631,
        2_271_478_464,
    ];
    unsafe {
        for (index, value) in sub_authorities.into_iter().enumerate() {
            *GetSidSubAuthority(sid.mut_pointer(), index as u32) = value;
        }
    }
    (unsafe { IsValidSid(sid.pointer()) } != 0).then_some(sid)
}

// For AD domain accounts (S-1-5-21-<d1>-<d2>-<d3>-<rid> where domain != local SAM),
// derive DOMAIN\Domain Admins (RID 512) of the user's own domain, which is a member of
// BUILTIN\Administrators on domain-joined machines and may be stamped on profile folders by GPO.
pub(super) fn derive_user_domain_admins_sid(
    user_sid: PSID,
    machine_domain: Option<[u32; 3]>,
) -> Option<Sid> {
    if unsafe { IsValidSid(user_sid) } == 0 {
        return None;
    }
    let authority = unsafe { (*GetSidIdentifierAuthority(user_sid)).Value };
    let count = unsafe { *GetSidSubAuthorityCount(user_sid) };
    if authority != [0, 0, 0, 0, 0, 5]
        || count != 5
        || unsafe { *GetSidSubAuthority(user_sid, 0) } != 21
    {
        return None;
    }
    let user_domain = [
        unsafe { *GetSidSubAuthority(user_sid, 1) },
        unsafe { *GetSidSubAuthority(user_sid, 2) },
        unsafe { *GetSidSubAuthority(user_sid, 3) },
    ];
    if machine_domain == Some(user_domain) {
        return None;
    }
    let mut sid = Sid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
    let nt_authority = SID_IDENTIFIER_AUTHORITY {
        Value: [0, 0, 0, 0, 0, 5],
    };
    if unsafe { InitializeSid(sid.mut_pointer(), &nt_authority, 5) } == 0 {
        return None;
    }
    unsafe {
        *GetSidSubAuthority(sid.mut_pointer(), 0) = 21;
        *GetSidSubAuthority(sid.mut_pointer(), 1) = user_domain[0];
        *GetSidSubAuthority(sid.mut_pointer(), 2) = user_domain[1];
        *GetSidSubAuthority(sid.mut_pointer(), 3) = user_domain[2];
        *GetSidSubAuthority(sid.mut_pointer(), 4) = 512;
    }
    (unsafe { IsValidSid(sid.pointer()) } != 0).then_some(sid)
}
fn local_machine_domain() -> Option<[u32; 3]> {
    use windows_sys::Win32::System::SystemInformation::{ComputerNameNetBIOS, GetComputerNameExW};
    let mut name = [0u16; 64];
    let mut name_len = name.len() as u32;
    if unsafe { GetComputerNameExW(ComputerNameNetBIOS, name.as_mut_ptr(), &mut name_len) } == 0
        || name_len == 0
    {
        return None;
    }
    let mut sid = [0u32; SECURITY_MAX_SID_SIZE as usize / 4];
    let mut sid_size = SECURITY_MAX_SID_SIZE;
    let mut domain = [0u16; 64];
    let mut domain_len = domain.len() as u32;
    let mut sid_use = 0;
    if unsafe {
        LookupAccountNameW(
            ptr::null(),
            name.as_ptr(),
            sid.as_mut_ptr().cast(),
            &mut sid_size,
            domain.as_mut_ptr(),
            &mut domain_len,
            &mut sid_use,
        )
    } == 0
        || sid_use != SidTypeDomain
    {
        return None;
    }
    let pointer = sid.as_mut_ptr().cast::<c_void>();
    if unsafe { IsValidSid(pointer) } == 0 {
        return None;
    }
    let authority = unsafe { (*GetSidIdentifierAuthority(pointer)).Value };
    let count = unsafe { *GetSidSubAuthorityCount(pointer) };
    if authority != [0, 0, 0, 0, 0, 5]
        || count != 4
        || unsafe { *GetSidSubAuthority(pointer, 0) } != 21
    {
        return None;
    }
    Some([
        unsafe { *GetSidSubAuthority(pointer, 1) },
        unsafe { *GetSidSubAuthority(pointer, 2) },
        unsafe { *GetSidSubAuthority(pointer, 3) },
    ])
}
static PRINCIPALS: LazyLock<Result<Principals>> = LazyLock::new(|| {
    let mut token = null_mut();
    os_check(
        unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) },
        Operation::OpenProcessToken,
    )?;
    // File owns the token HANDLE too; CloseHandle is the required token destructor.
    let token = unsafe { File::from_raw_handle(token) };
    let mut buffer = [0usize; 32];
    let mut length = 0;
    os_check(
        unsafe {
            GetTokenInformation(
                token.as_raw_handle(),
                TokenUser,
                buffer.as_mut_ptr().cast(),
                size_of_val(&buffer) as u32,
                &mut length,
            )
        },
        Operation::TokenInformation,
    )?;
    if length < size_of::<TOKEN_USER>() as u32 || length > size_of_val(&buffer) as u32 {
        return Err(PairingError::StorageFailure);
    }
    let user = unsafe { &*buffer.as_ptr().cast::<TOKEN_USER>() };
    let mut sid = Sid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
    os_check(
        unsafe {
            CopySid(
                SECURITY_MAX_SID_SIZE,
                sid.0.as_mut_ptr().cast(),
                user.User.Sid,
            )
        },
        Operation::CopySid,
    )?;
    let machine_domain = local_machine_domain();
    let domain_admins = derive_user_domain_admins_sid(sid.pointer(), machine_domain);
    Ok(Principals {
        user: sid,
        system: Sid::well_known(WinLocalSystemSid)?,
        administrators: Sid::well_known(WinBuiltinAdministratorsSid)?,
        owner_rights: Sid::well_known(WinCreatorOwnerRightsSid)?,
        creator_owner: Sid::well_known(WinCreatorOwnerSid)?,
        trusted_installer: build_trusted_installer_sid(),
        domain_admins,
        machine_domain,
        msix_package: super::path::msix_package_family_name()
            .as_deref()
            .and_then(derive_msix_package_sids),
    })
});
pub(super) fn principals() -> Result<&'static Principals> {
    PRINCIPALS.as_ref().map_err(|error| *error)
}
pub(super) fn same(left: PSID, right: &Sid) -> bool {
    unsafe { EqualSid(left, right.pointer()) != 0 }
}

pub(super) fn with_attributes<T>(
    inherit: bool,
    operation: impl FnOnce(&SECURITY_ATTRIBUTES) -> Result<T>,
) -> Result<T> {
    let principals = principals()?;
    // DWORD-aligned ACL: header + two maximum-sized ACCESS_ALLOWED_ACE records.
    let mut acl_storage = [0u32; 42];
    let acl = acl_storage.as_mut_ptr().cast::<ACL>();
    let flags = if inherit {
        OBJECT_INHERIT_ACE | CONTAINER_INHERIT_ACE
    } else {
        0
    };
    os_check(
        unsafe { InitializeAcl(acl, size_of_val(&acl_storage) as u32, ACL_REVISION) },
        Operation::InitializeAcl,
    )?;
    for sid in [&principals.user, &principals.system] {
        os_check(
            unsafe {
                AddAccessAllowedAceEx(acl, ACL_REVISION, flags, FILE_ALL_ACCESS, sid.pointer())
            },
            Operation::AddAce,
        )?;
    }
    let mut descriptor = SECURITY_DESCRIPTOR::default();
    let descriptor = ptr::from_mut(&mut descriptor).cast::<c_void>();
    os_check(
        unsafe { InitializeSecurityDescriptor(descriptor, SECURITY_DESCRIPTOR_REVISION) },
        Operation::InitializeDescriptor,
    )?;
    os_check(
        unsafe { SetSecurityDescriptorOwner(descriptor, principals.user.pointer(), 0) },
        Operation::SetOwner,
    )?;
    os_check(
        unsafe { SetSecurityDescriptorDacl(descriptor, 1, acl, 0) },
        Operation::SetDacl,
    )?;
    os_check(
        unsafe { SetSecurityDescriptorControl(descriptor, SE_DACL_PROTECTED, SE_DACL_PROTECTED) },
        Operation::SetControl,
    )?;
    operation(&SECURITY_ATTRIBUTES {
        nLength: size_of::<SECURITY_ATTRIBUTES>() as u32,
        lpSecurityDescriptor: descriptor,
        bInheritHandle: 0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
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
            assert_eq!((*GetSidIdentifierAuthority(ti.pointer())).Value, [0, 0, 0, 0, 0, 5]);
            assert_eq!(*GetSidSubAuthorityCount(ti.pointer()), 6);
            assert_eq!(*GetSidSubAuthority(ti.pointer(), 0), 80);
            assert_eq!(*GetSidSubAuthority(ti.pointer(), 1), 956_008_885);
            assert_eq!(*GetSidSubAuthority(ti.pointer(), 5), 2_271_478_464);
        }

        // AD domain user (different from machine domain) derives RID 512 (Domain Admins).
        let mut ad_user = Sid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
        let nt_auth = SID_IDENTIFIER_AUTHORITY { Value: [0, 0, 0, 0, 0, 5] };
        assert_ne!(unsafe { InitializeSid(ad_user.mut_pointer(), &nt_auth, 5) }, 0);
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
        let mut entra_user = Sid([0; SECURITY_MAX_SID_SIZE as usize / 4]);
        let entra_auth = SID_IDENTIFIER_AUTHORITY { Value: [0, 0, 0, 0, 0, 12] };
        assert_ne!(unsafe { InitializeSid(entra_user.mut_pointer(), &entra_auth, 5) }, 0);
        unsafe {
            *GetSidSubAuthority(entra_user.mut_pointer(), 0) = 1;
            *GetSidSubAuthority(entra_user.mut_pointer(), 1) = 10;
            *GetSidSubAuthority(entra_user.mut_pointer(), 2) = 20;
            *GetSidSubAuthority(entra_user.mut_pointer(), 3) = 30;
            *GetSidSubAuthority(entra_user.mut_pointer(), 4) = 40;
        }
        assert!(derive_user_domain_admins_sid(entra_user.pointer(), Some([1, 2, 3])).is_none());
    }
}
