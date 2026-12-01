# Security Policy

## Supported Versions

| Version | Supported | Notes |
| --- | --- | --- |
| `1.0.x` | Yes | Mobile (Android, iOS) and Desktop (macOS, Windows 11) V1 releases |
| `< 1.0.0` | No | Pre-release / development builds |

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

1. Report privately via **GitHub Security Advisories** ("Report a vulnerability" in the repository's **Security** tab).
2. Include:
   - Affected platform(s) and build/commit version.
   - Clear reproduction steps or proof-of-concept.
   - Impact assessment and any involved transport/storage component (`pairing-native`, mobile native modules, desktop receiver, or cloud/NAS adapter).
3. Response targets:
   - **Acknowledgement:** within 72 hours.
   - **Initial triage & severity assessment:** within 7 days.
   - **Remediation & coordinated disclosure:** prioritized by severity; fixes are verified against release hardening gates before publication.

## Security Architecture & V1 Invariants

Kloda is a **local-first** backup system with **zero central servers** (no central JWT, KMS, or OAuth token-broker infrastructure; see [ADR0022](docs/decisions/0022-advanced-destination-transport-and-credential-custody.md)).

- **LAN Pairing & Transport:**
  - Mutual TLS (TLS 1.3 + mTLS) with QR-bootstrapped **SPKI pinning** in `packages/pairing-native`.
  - Hardware-backed key custody where supported by the OS: **AndroidKeyStore** (StrongBox / TEE), **Apple Keychain / Secure Enclave**, and **Windows TPM / CNG**.
  - Kernel socket binding and route verification enforce **LAN-only** peer connections (`route_macos.rs`, `route_android.rs`), rejecting WAN/VPN/cellular leakage.
- **Desktop File Authority ([ADR0016](docs/decisions/0016-v1-pc-local-file-authority.md), [ADR0018](docs/decisions/0018-desktop-background-receiver-lifecycle.md)):**
  - The sandboxed Electron UI never has direct backup write authority; the native Rust receiver (`packages/pairing-native`) is the sole PC-local file authority and remains active across UI close/blur.
  - Files are handled via `cap-std` capability-relative paths (preventing symlink escapes and path traversal), staged atomically in `.kloda/staging/`, protected via hardlinks in `.kloda/objects/`, published under `<Device>/Photos/` and `<Device>/Files/` without overwriting existing user files (`name (2).ext`), and verified end-to-end with SHA-256.
  - Durable SQLite state enforces retention and immutability via triggers.
- **Credential & Recovery Code Custody ([ADR0029](docs/decisions/0029-cloud-restore-catalog-and-recovery-key.md)):**
  - Destination credential vaults use OS `AfterFirstUnlock` protection (`noBackupFilesDir` CE storage on Android, `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` on iOS) so scheduled and live backups can run while the screen is locked after first post-boot unlock.
  - Viewing or copying the **Recovery Code** requires biometric or device passcode verification every time.
- **Explicit Destination Opt-In ([ADR0023](docs/decisions/0023-explicit-independent-backup-destinations.md)):**
  - Saving credentials or signing into a cloud/NAS provider (WebDAV, SMB, FTPS, SFTP, Nextcloud, Dropbox, OneDrive, Yandex Disk) never enables backups without explicit user opt-in.
- **Release & Supply-Chain Hardening:**
  - Release builds run with R8/ProGuard minification on Android and signed/notarized binaries on Desktop.
  - `tools/verify-v1-release.mjs` rejects any release binary containing test/fixture CA symbols or markers (`nm`/`llvm-nm` gate).
  - CI runs `cargo-audit --deny warnings` (with no ignores or target filters) across all 5 Rust crates (`pairing-native`, `ftps-native`, `s3-native`, `sftp-native`, `storage-native`).
  - Third-party dependency notices are maintained in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Out of Scope

The following are outside Kloda's security boundary:

- Rooted Android devices, jailbroken iOS devices, or systems with a compromised OS kernel.
- Physical access to an already-unlocked device where the attacker can bypass OS lock controls.
- Server-side compromises of third-party cloud/NAS storage providers (V1 direct cloud/NAS transfers rely on transport security and provider-side storage rather than client-side E2EE).
