# ADR0015 — Desktop platform scope and signing isolation

- Date: 2026-10-08.
- Owner: Ayhan.
- Status: accepted scope/policy; platform runtime evidence remains gated.

## Decision

Kloda Desktop targets macOS, Windows and Linux. A macOS signing/hardware failure must not block independent Windows/Linux source development or CI. Ayhan has a physical Windows11 machine; no Linux physical machine is available. Windows physical interaction and Android/USB/ADB/manual tests still require user intervention. Linux verification is planned through CI/VM and must not be labeled physical hardware custody.

Only a free Apple Personal Team is currently available. Operations requiring paid Apple Developer membership, authorized Mac provisioning/signing and actual Secure Enclave adoption remain explicit production gates. Do not weaken entitlement validation, use a self-asserted ad-hoc Keychain group, switch to legacy Keychain or fall back to a software device key. Apple account/enrollment/payment is not authorized by this decision.

Development bundle ID is **com.kloda.desktop.dev**; production bundle ID is **com.kloda.desktop**. Build identity, signing configuration, entitlements, provisioning and Keychain/local authority namespaces must remain separate. Product display name remains **Kloda: Secure Photos & Sync**. A production identity must be an explicit built-package choice, not an accidental environment toggle.

## Transition policy

Default transition is a new production installation identity and **fresh QR re-pairing**, not automatic key/pin/database adoption. Do not copy/export development hardware private keys, certificates, pairing DB, installation epoch or consumed/pending/deny records into production; do not claim that a public-key match alone proves continuity. Existing development data is preserved in its own namespace and is not deleted or silently reopened by production.

After production trust, file authorization remains separate: [ADR0016](0016-v1-pc-local-file-authority.md) requires explicit PC scope/native local ACL for V1 LAN, not account JWT/step-up/central capability. Final remote authorization and recovery/central revoke versus offline local grants remain OPEN. A future migration alternative requires an explicit security decision and authenticated continuity/revocation design; none is approved now. Ordinary user Files/Photos are not pairing state and are not deleted by this transition.

## Platform evidence boundaries

### Free Personal Team local validation — 2026-10-26

Ayhan explicitly authorized this Mac's secure-key/receiver validation with the free
Personal Team and created an Apple Development certificate in Xcode. The missing
Apple WWDR G3 public intermediate was verified against the existing Apple root and
installed without a trust override. Xcode registered this Mac and issued the
development `com.kloda.desktop.dev` profile. Paid membership is not a prerequisite
for the now-observed scoped local tests. This refines the historical signing-blocked
evidence below; it does not change custody, production isolation or release gates.

Actual Secure Enclave certificate signing, native owner create/reopen and signed
Electron-host/NAPI create/reopen passed in new isolated test authorities. A real
reopen bug was fixed: CanSign metadata returned as CFNumber was falsely rejected by
CFBoolean equality. Validation now checks support for the exact native ECDSA signing
operation; private/Enclave/P-256/256-bit and actual signing-failure fences remain.
No software fallback, legacy Keychain, ad-hoc access group or library-validation
bypass was added. The free profile is time-limited and development-debug capable;
release signing/notarization/distribution remain separate. Normal application
startup/UI/tray/QR/grant and Android-Mac TLS/file acceptance are still open.
[Exact source, checks and limits](../implementation/macos-personal-team-validation-2026-10-26.md).

### Approved Windows D2 contract and D3 design scope — 2026-10-22

2026-10-23 user-selected certificate boundary: initial absent DER uses no-replace
publication; persisted validated DER is reused under the existing lifetime rule.
When Windows renewal is required, fail visibly before signing/writing rather than
falling back to legacy replacement. Certificate replacement remains unsupported.
User also selected designing atomic active-generation selection changes, rather
than first-activation-only behavior. [Immutable activation/intent chain proposal](../implementation/windows-d3-atomic-generation-selection.md)
is design only; its exact layout/schema, role-wide admission, SQLite bindings and
restart/coexistence/rollback gates are not silently approved implementations.

2026-10-23 clarification: Ayhan accepts explicit composition of official contracts,
without requiring a single document listing every call. The narrowed new-parent
NTFS persistence question is supported by MS-FSA2.1.5.7/AppendixA80 combined with
local file-flush/IRP semantics. Narrow no-replace write_new source integration and
automated pure verification proceed under the existing NTFS/ACL/pinning guards;
not a physical acceptance or full initialization/recovery approval. Original owner
ownership must remain retained for unconfirmed native publication. Certificate
replacement, SQLite binding and D3 restart/selector/old-binary/rollback gates remain
open. [Evidence and exact limits](../implementation/windows-d2-ntfs-parent-durability.md).

Ayhan approved: Windows authority publication must not report success before both
correct content and final name are persistent. Existing D1 observations are not a
durability witness. Bounded test-only outcome work and relevant pure automated
checks may proceed; production integration is conditional on an evidenced matching
API/protocol contract and separate security review, not on lowering the guarantee.

For D3, preserve old state and prioritize fresh trust, fresh QR and separate local
file grant. Ayhan selected detailing native-owned generations with no automatic
fallback and initially no automatic new remote access to preserved old backups.
This is design scope only: no new namespace/key, reset/adoption/migration/cleanup,
old authority mutation, provider fallback or physical-pause lift. Selector layout,
durable activation/replacement, old-binary coexistence, rollback witness and verified
old-backup access remain integration gates. [Design and acceptance checkpoint](../implementation/windows-d2-d3-contract-and-fresh-trust.md).

Mac current native key creation fails with missing entitlement -34018. Windows TPM non-exportable P-256 remains the accepted hardware direction; actual CNG/route/private-storage source and physical Rust/rustls proof remain separate. Unsupported hardware/platforms fail visibly before unprotected authority-state creation. Linux custody/provider/fallback policy remains unselected; CI test-only software identities are not a product fallback.

See [ADR0014](0014-shared-rust-qr-pairing-core.md), [frozen V1](../security/qr-pairing-v1-protocol.md) and [implementation roadmap](../implementation/qr-pairing-implementation-roadmap.md).

## Subsequent Windows SDK binding approval

Ayhan explicitly selected **windows-sys0.61.2**, target-Windows-only, instead of hand-maintained FFI. Enable only required CNG, IP Helper/NDIS/WinSock, security/ACL/file and KnownFolder APIs. Microsoft Platform Crypto Provider/TPM remains the sole Windows device-key provider; no Microsoft Software KSP or preferred-VBS software fallback. Native signers remain certificate-TBS/TLS-only and opaque to JS.

Windows authority state belongs in the actual current-user **LocalAppData**, not Electron's default roaming AppData. JS environment path selection is not authority: native KnownFolder, owner ACL, local volume and ancestor/file reparse checks must validate it. Retained owner/ancestor handles bind the directory lifetime; no automatic migration from roaming/development/legacy data.

Sources: [Microsoft NCryptCreatePersistedKey](https://learn.microsoft.com/en-us/windows/win32/api/ncrypt/nf-ncrypt-ncryptcreatepersistedkey) and [pinned generated provider binding](https://docs.rs/windows-sys/0.61.2/windows_sys/Win32/Security/Cryptography/fn.NCryptOpenStorageProvider.html). SDK selection is not Windows compile/hardware/physical proof.

## Approved Windows diagnostic/transfer slice — 2026-10-20

Ayhan approved fixed-stage/operation/numeric-error startup diagnostics without changing existing closed error codes or security behavior. Windows failures may emit one sanitized stderr line; no new persistent log, renderer API, secrets/paths/identity payloads, cleanup or adoption. The existing Windows test checkout may receive a source-only dirty/untracked overlay and be built after source conflict review; a fresh Windows account is not required for this build-only step. No application/owner startup, physical-pause lift or new probe is implied. Existing authority/TPM data and `epoch.pending` remain untouched. Current source/host evidence and exact limits are in [Windows startup diagnostics](../implementation/windows-native-startup-diagnostics.md); transfer is documented [separately](../implementation/windows-source-transfer.md). Windows publication/certificate/SQLite-object/continuity-witness decisions remain open.

### Approved diagnostic label refinement — 2026-10-20

After the one authorized Windows startup reported `Storage/operation=None/win32=None`, Ayhan approved preparation of fixed path-selection and leaf-name refusal labels. This refines diagnosis only: the existing allowlist, exact KnownFolder selection, fail-closed behavior and all authority data are preserved. It neither permits adoption/removal of `epoch.pending` nor renews the consumed one-shot Windows runtime authorization. Source-only delta transfer/build and automated disposable host verification remain separate from another physical run and the unresolved Windows storage/continuity decisions.

### Approved D1 test-only publication candidate — 2026-10-21

Ayhan approved preparing the first source/test slice of the [publication/recovery design](../implementation/windows-authority-publication-recovery-design.md): isolated absent-target same-source-handle `NtSetInformationFile(FileRenameInformation)`, SDK structure with NULL RootDirectory and no replacement. Use existing pinned windows-sys0.61.2 with Wdk_Storage_FileSystem/Win32_System_IO only as target-Windows dev-dependency features. Candidate, fixture accessors and shared host contract are cfg(test)-only; no production call, path override, hand-written FFI or new crate/version. Preserve existing owner/ancestor/ACL/reparse/NTFS/single-link and real-status checks. No Windows execution, new probe/owner start, state adoption/deletion/reset, namespace change, fallback or broader physical approval is included. Metadata-durable production integration, certificate replacement, SQLite object binding, independent continuity and historical pending recovery remain separate unapproved gates. [Current implementation evidence](../implementation/windows-authority-publication-recovery-design.md#d1-source-and-host-verification--2026-10-21).

### Approved test-only fixture diagnostics and one retry — 2026-10-21

After the first collision case failed inside Fixture::new with StorageFailure, Ayhan approved fixed fixture-step diagnostics using the existing first-error recorder and one further attempt of only that exact case. New step labels/tests are cfg(test); no production API, provider, publication policy, file access/share/ACL/CREATE_NEW, namespace or assertion changes. Numeric codes are preserved only when actually observed; paths/SIDs/payloads are excluded. This does not authorize retrying the absent-target PASS, the other three cases, production owner/probes, cleanup or broader platform acceptance. [Scoped handoff and evidence](../implementation/windows-fixture-diagnostic-handoff.md).

### Approved evidence-driven disposable Windows investigation — 2026-10-21

Following the BaseSecurity failure, Ayhan authorized comprehensive evidence-driven disposable diagnosis/tests and minimal fixes within existing decisions without per-small-attempt confirmation, and explicitly permitted Astra consultation. New test-only SecurityRule labels refine the existing recorder; production expressions, acceptance policy and error values remain unchanged. Root-cause claims require runtime evidence. No blind retries, guard/ACL/owner weakening, sandbox reconfiguration/escape, real authority/archive mutation or new recovery/continuity policy is authorized. [Current bounded workflow](../implementation/windows-d1-investigation-workflow.md) supersedes previous per-attempt stop procedures for this group only; D2/D3 and physical product gates stay open.

### Approved separate standard-account D1 environment — 2026-10-21

Ayhan approved a new, empty **standard local Windows account**, created interactively by the user, to run only the disposable D1 fixtures without changing the current profile's ACL, owner, archive or authority state. Only verified public test binary/material crosses accounts; no AppData, keys, pins, certificates, epochs, DBs or Codex configuration. No account cleanup or password handling by agents is authorized. Tests run in a normal unelevated terminal, not through the Codex sandbox. The existing account may compile/list/package only.

A cfg(test)-only process-token precondition checks non-AppContainer, unfiltered, unelevated/no-linked-token fields before every fixture. It neither certifies account identity nor authorizes package-SID trust or relaxed private two-ACE ACLs. User/UI account verification and unchanged native storage guards remain required. This is an environment choice, not AppContainer support, a fallback provider, production storage recovery or a lift of physical product acceptance. Fresh-account D1 success would not establish current-profile operation. [Exact handoff and limits](../implementation/windows-d1-native-user-handoff.md).

### D3 existing legacy lock exclusion — 2026-10-23

Ayhan approved a source path that retains an existing validated legacy owner.lock exclusively without modifying its contents. Missing lock refuses this transition; no legacy lock creation or automatic admission. Exact native KnownFolder/NTFS/path/ACL guards remain mandatory. This decision does not authorize real legacy handles, namespace/key creation or physical acceptance in this task. Staged helper is compile-checked and independently reviewed; full role-owner lifetime and compiled-role binding remain integration gates.

## Windows 10 No-TPM Software KSP & Broad-Group Ancestor ACL Addendum — 2026-12-16

Ayhan approved two targeted V1.0.3 Windows reliability updates after physical-device diagnostics on Windows 10 Pro (`NTE_DEVICE_NOT_READY` `0x80090030` with TPM disabled/absent) and multi-user/corporate Windows systems (`SecurityRule(UnexpectedDirectoryWriter)`):

1. **Controlled `windows_software_ksp` fallback (no silent downgrade):** During fresh Generation #1 bootstrap (`create = true`), `identity_windows` still attempts `MS_PLATFORM_CRYPTO_PROVIDER` (`windows_tpm`) first. Only when TPM is absent, disabled, or not ready (`NTE_NOT_SUPPORTED`, `NTE_BAD_ALGID`, `NTE_DEVICE_NOT_FOUND`, `NTE_DEVICE_NOT_READY`, `TBS_E_TPM_NOT_FOUND`, `TBS_E_SERVICE_NOT_RUNNING`, `TPM_20_E_*`), it creates a current-user non-exportable DPAPI-protected P-256 key in `MS_KEY_STORAGE_PROVIDER` (`windows_software_ksp`) and records a protected `identity-provider` marker in the generation directory. Existing `windows_tpm` generations never silently downgrade to Software KSP on reopen (`create = false`). All `NCrypt*` failures now record exact `Operation` and `win32` (`SECURITY_STATUS`) diagnostics.
2. **Broad-group denylist on shared OS ancestors:** `security::protected()` (`SE_DACL_PROTECTED`, current user + `SYSTEM` only) remains strictly unchanged on all Kloda authority directories and files (`pairing`, `pairing-generations`, `generation-*`, `pairing.sqlite3`, `certificate.der`). On shared OS-managed ancestors (`%LOCALAPPDATA%` / `LocalCache\Local` and `com.kloda.desktop`), `user_directory()` rejects broad/anonymous groups (`World`, `Anonymous`, `Authenticated Users`, `Interactive`, `BUILTIN\Users`, `BUILTIN\Guests`, and foreign/generic `S-1-15-*` AppPackage SIDs) instead of maintaining a brittle allowlist of named local/domain accounts and OS/EDR services.

### D3 compiled role and SQLite admission — 2026-10-23

Ayhan selected a separate SQLite opened-object architecture slice before positive D3 owner integration, then approved NEW Windows generations using one serialized connection, EXCLUSIVE WAL established and verified before first WAL access, and a narrow private validating VFS. Real DB/WAL handles must be checked before data I/O; unexpected SHM/files or invalid bindings refuse. No NORMAL fallback. This does not change legacy stores or other platform policies. Native namespace is compiled: development by default, production only with explicit Cargo desktop-production feature, never debug/release or environment inference. Existing data and physical/Git boundaries remain. Reopen-only integration is not fresh generation bootstrap or a runtime/platform acceptance claim.
