//! Pure classification for provably unactivated Generation #1 bootstrap leftovers.
//! Never classifies any activated, multi-generation, legacy, or tampered state as cleanable.

use crate::installation_generation_record::{self as record, Kind, NamespaceRole, Record};

/// Expected files that `bootstrap_if_fresh` may create inside a Generation #1 directory
/// before writing the `Activation` record. Notably excludes `listener-port` (post-activation).
pub(crate) const BOOTSTRAP_GEN_FILES: &[&str] = &[
    "owner.lock",
    "epoch",
    "identity-provider",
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
#[path = "installation_windows_bootstrap_recovery_tests.rs"]
mod tests;
