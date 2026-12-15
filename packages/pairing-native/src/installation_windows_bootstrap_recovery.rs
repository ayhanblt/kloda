//! Pure classification for provably unactivated Generation #1 bootstrap leftovers.
//! Never classifies any activated, multi-generation, legacy, or tampered state as cleanable.

use crate::installation_generation_record::{self as record, Kind, NamespaceRole, Record};

/// Expected files that `bootstrap_if_fresh` may create inside a Generation #1 directory
/// before writing the `Activation` record. Notably excludes `listener-port` (post-activation).
pub(crate) const BOOTSTRAP_GEN_FILES: &[&str] = &[
    "owner.lock",
    "epoch",
    "certificate.der",
    "pairing.sqlite3",
    "pairing.sqlite3-wal",
    "pairing.sqlite3-shm",
    "pairing.sqlite3-journal",
    "initialized",
];

pub(crate) fn is_allowed_bootstrap_gen_file(name: &str) -> bool {
    BOOTSTRAP_GEN_FILES.contains(&name)
}

pub(crate) fn generation_leaf(id: &[u8; 16]) -> String {
    let mut name = String::from("generation-");
    for byte in id {
        use std::fmt::Write;
        write!(name, "{byte:02x}").expect("String formatting");
    }
    name
}

pub(crate) fn is_generation_name(name: &str) -> bool {
    name.strip_prefix("generation-").is_some_and(|id| {
        id.len() == 32
            && id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    })
}

/// Fast pre-filter on directory entry names before acquiring locks or reading files.
/// Returns `false` immediately for any activated installation (any `activation-*` entry)
/// or any legacy installation (any entry in `pairing/` other than `owner.lock`).
pub(crate) fn looks_like_unactivated_gen1_names(
    legacy_entries: Option<&[String]>,
    role_entries: Option<&[String]>,
) -> bool {
    if let Some(entries) = legacy_entries {
        if entries.iter().any(|name| name != "owner.lock") {
            return false;
        }
    }
    let Some(role_entries) = role_entries else {
        return legacy_entries.is_some();
    };
    let mut seen_intent = false;
    let mut seen_gen = false;
    for name in role_entries {
        if name == "owner.lock" {
            continue;
        }
        if name == "intent-0000000000000001" {
            if seen_intent {
                return false;
            }
            seen_intent = true;
            continue;
        }
        if is_generation_name(name) {
            if seen_gen {
                return false;
            }
            seen_gen = true;
            continue;
        }
        return false;
    }
    if seen_gen && !seen_intent {
        return false;
    }
    true
}

/// Full cryptographic & structural verification of an unactivated Generation #1 bootstrap.
/// Callers must verify directory/file ACLs and hold exclusive `owner.lock` handles first.
pub(crate) struct ObservedBootstrap<'a> {
    pub(crate) role: NamespaceRole,
    pub(crate) legacy_entries: Option<&'a [String]>,
    pub(crate) role_entries: Option<&'a [String]>,
    pub(crate) intent_bytes: Option<&'a [u8]>,
    pub(crate) gen_dir_name: Option<&'a str>,
    pub(crate) gen_entries: Option<&'a [String]>,
}

pub(crate) fn is_unactivated_gen1(obs: &ObservedBootstrap<'_>) -> bool {
    if !looks_like_unactivated_gen1_names(obs.legacy_entries, obs.role_entries) {
        return false;
    }
    match (obs.intent_bytes, obs.gen_dir_name, obs.gen_entries) {
        (None, None, None) => !obs
            .role_entries
            .is_some_and(|e| e.iter().any(|n| n == "intent-0000000000000001")),
        (Some(bytes), gen_name, gen_entries) => {
            let Ok(intent) = Record::decode(bytes) else {
                return false;
            };
            if intent.kind() != Kind::Intent
                || intent.role() != obs.role
                || intent.revision() != 1
                || intent.predecessor_digest() != record::genesis(obs.role)
            {
                return false;
            }
            match (gen_name, gen_entries) {
                (None, None) => true,
                (Some(name), Some(entries)) => {
                    if name != generation_leaf(&intent.generation()) {
                        return false;
                    }
                    entries
                        .iter()
                        .all(|entry| is_allowed_bootstrap_gen_file(entry))
                }
                _ => false,
            }
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::installation_generation_record::Bindings;

    fn strings(items: &[&str]) -> Vec<String> {
        items.iter().map(|s| (*s).to_string()).collect()
    }

    fn valid_intent(role: NamespaceRole, generation: [u8; 16]) -> [u8; record::LEN] {
        Record::new(
            Kind::Intent,
            role,
            1,
            Bindings {
                generation,
                epoch_commitment: [0x22; 32],
                predecessor_digest: record::genesis(role),
            },
            [0; 32],
            [0; 32],
        )
        .unwrap()
        .encode()
    }

    #[test]
    fn failed_bootstrap_after_identity_or_sqlite_is_classified_as_unactivated_gen1() {
        let gen_id = [0xab; 16];
        let gen_name = generation_leaf(&gen_id);
        let intent = valid_intent(NamespaceRole::Production, gen_id);
        let legacy = strings(&["owner.lock"]);
        let role = strings(&["owner.lock", "intent-0000000000000001", &gen_name]);

        // Failed at identity::open (only owner.lock + epoch in gen_dir)
        let gen_identity_fail = strings(&["owner.lock", "epoch"]);
        assert!(is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&role),
            intent_bytes: Some(&intent),
            gen_dir_name: Some(&gen_name),
            gen_entries: Some(&gen_identity_fail),
        }));

        // Failed mid-SQLite seed or just before activation write
        let gen_sqlite_fail = strings(&[
            "owner.lock",
            "epoch",
            "certificate.der",
            "pairing.sqlite3",
            "pairing.sqlite3-wal",
            "pairing.sqlite3-shm",
            "initialized",
        ]);
        assert!(is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&role),
            intent_bytes: Some(&intent),
            gen_dir_name: Some(&gen_name),
            gen_entries: Some(&gen_sqlite_fail),
        }));
    }

    #[test]
    fn early_bootstrap_failures_before_gen_dir_are_classified_as_unactivated_gen1() {
        let legacy = strings(&["owner.lock"]);
        // Only pairing/ created
        assert!(is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: None,
            intent_bytes: None,
            gen_dir_name: None,
            gen_entries: None,
        }));

        // pairing/ and pairing-generations/ created, before intent written
        let role_only_lock = strings(&["owner.lock"]);
        assert!(is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&role_only_lock),
            intent_bytes: None,
            gen_dir_name: None,
            gen_entries: None,
        }));

        // intent written, before gen_dir created
        let gen_id = [0x11; 16];
        let intent = valid_intent(NamespaceRole::Production, gen_id);
        let role_with_intent = strings(&["owner.lock", "intent-0000000000000001"]);
        assert!(is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&role_with_intent),
            intent_bytes: Some(&intent),
            gen_dir_name: None,
            gen_entries: None,
        }));
    }

    #[test]
    fn activated_legacy_tampered_and_runtime_states_are_never_cleaned() {
        let gen_id = [0xab; 16];
        let gen_name = generation_leaf(&gen_id);
        let intent = valid_intent(NamespaceRole::Production, gen_id);
        let legacy = strings(&["owner.lock"]);

        // 1. Activated installation (activation-0000000000000001 exists)
        let activated_role = strings(&[
            "owner.lock",
            "intent-0000000000000001",
            "activation-0000000000000001",
            &gen_name,
        ]);
        assert!(!looks_like_unactivated_gen1_names(
            Some(&legacy),
            Some(&activated_role)
        ));

        // 2. Legacy installation (real files in pairing/)
        let legacy_real = strings(&["owner.lock", "epoch", "pairing.sqlite3"]);
        assert!(!looks_like_unactivated_gen1_names(Some(&legacy_real), None));

        // 3. Post-activation runtime marker (listener-port in gen_dir)
        let role = strings(&["owner.lock", "intent-0000000000000001", &gen_name]);
        let gen_with_listener = strings(&["owner.lock", "epoch", "listener-port"]);
        assert!(!is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&role),
            intent_bytes: Some(&intent),
            gen_dir_name: Some(&gen_name),
            gen_entries: Some(&gen_with_listener),
        }));

        // 4. Wrong role in intent record (Dev intent in Prod namespace)
        let dev_intent = valid_intent(NamespaceRole::Development, gen_id);
        let gen_basic = strings(&["owner.lock", "epoch"]);
        assert!(!is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&role),
            intent_bytes: Some(&dev_intent),
            gen_dir_name: Some(&gen_name),
            gen_entries: Some(&gen_basic),
        }));

        // 5. Mismatched generation directory name
        let other_gen = generation_leaf(&[0xcd; 16]);
        let mismatched_role = strings(&["owner.lock", "intent-0000000000000001", &other_gen]);
        assert!(!is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&mismatched_role),
            intent_bytes: Some(&intent),
            gen_dir_name: Some(&other_gen),
            gen_entries: Some(&gen_basic),
        }));

        // 6. Corrupt intent bytes
        let mut corrupt = intent;
        corrupt[0] ^= 0xff;
        assert!(!is_unactivated_gen1(&ObservedBootstrap {
            role: NamespaceRole::Production,
            legacy_entries: Some(&legacy),
            role_entries: Some(&role),
            intent_bytes: Some(&corrupt),
            gen_dir_name: Some(&gen_name),
            gen_entries: Some(&gen_basic),
        }));

        // 7. Revision 2 intent
        let rev2_role = strings(&["owner.lock", "intent-0000000000000002"]);
        assert!(!looks_like_unactivated_gen1_names(
            Some(&legacy),
            Some(&rev2_role)
        ));

        // 8. Generation directory without intent
        let orphan_gen_role = strings(&["owner.lock", &gen_name]);
        assert!(!looks_like_unactivated_gen1_names(
            Some(&legacy),
            Some(&orphan_gen_role)
        ));
    }

    #[test]
    fn turkish_unicode_and_space_path_converts_cleanly_for_sqlite_utf8() {
        let path = std::path::PathBuf::from(
            r"C:\Users\MELİH BEY\AppData\Local\Packages\AyhanBulut.Kloda_5xwxzqvff59f0\LocalCache\Local\com.kloda.desktop\pairing-generations\generation-0123456789abcdef0123456789abcdef\pairing.sqlite3",
        );
        let utf8 = path.to_str().expect("valid UTF-8 path");
        let cstr = std::ffi::CString::new(utf8).expect("valid CString without interior NUL");
        assert!(cstr.to_str().unwrap().contains("MELİH BEY"));
        assert!(cstr.as_bytes_with_nul().len() < 512);
    }
}
