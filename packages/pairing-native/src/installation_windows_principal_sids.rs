use super::Sid;
use std::ffi::OsStr;
use windows_sys::Win32::Security::*;

#[derive(Clone)]
pub(in super::super) struct MsixPackageSids {
    pub(in super::super) app_container: Sid,
    pub(in super::super) capability: Sid,
}

fn build_app_package_sid(base_rid: u32, hash: &[u8]) -> Option<Sid> {
    if hash.len() < 28 {
        return None;
    }
    let mut sid = Sid::zeroed();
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
pub(in super::super) fn derive_msix_package_sids(name: &OsStr) -> Option<MsixPackageSids> {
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

// Well-known OS service SID for NT SERVICE\TrustedInstaller:
// S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464.
pub(in super::super) fn build_trusted_installer_sid() -> Option<Sid> {
    let mut sid = Sid::zeroed();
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
pub(in super::super) fn derive_user_domain_admins_sid(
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
    let mut sid = Sid::zeroed();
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
