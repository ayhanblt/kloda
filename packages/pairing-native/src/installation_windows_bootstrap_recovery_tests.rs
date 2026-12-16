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
        "identity-provider",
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
