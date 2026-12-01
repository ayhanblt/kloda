# Kloda V1 Threat Model

This document captures the security scope, trust boundaries, protected assets, threat scenarios, and accepted trade-offs for Kloda V1 (`1.0.x`).

## 1. Scope & Trust Boundaries

Kloda V1 operates across four primary trust boundaries:

1. **Mobile App ↔ Desktop Native Receiver (LAN):**
   - Untrusted local Wi-Fi / LAN network carrying encrypted backup streams and control messages between Android/iOS and macOS/Windows Desktop.
2. **Desktop UI (Electron Renderer) ↔ Desktop Native Rust Receiver (`packages/pairing-native`):**
   - Sandboxed renderer process communicating with the native Rust pairing/file receiver over local IPC; the native Rust module is the sole local file authority ([ADR0016](docs/decisions/0016-v1-pc-local-file-authority.md), [ADR0018](docs/decisions/0018-desktop-background-receiver-lifecycle.md)).
3. **Mobile App ↔ Direct Cloud / NAS Destinations:**
   - Direct client connections (no Kloda relay, JWT, KMS, or OAuth token broker; [ADR0022](docs/decisions/0022-advanced-destination-transport-and-credential-custody.md)) to V1 enabled targets: WebDAV, SMB, FTPS, SFTP, Nextcloud, Dropbox, OneDrive, and Yandex Disk.
4. **Local Device Storage & Key Custody:**
   - OS hardware keystores (AndroidKeyStore StrongBox/TEE, Apple Keychain / Secure Enclave, Windows TPM/CNG), `AfterFirstUnlock` credential vaults, biometric/passcode-gated Recovery Code storage, and durable SQLite sync/catalog journals.

## 2. Protected Assets

- **User Media & Files:** Photos and documents read from user-approved folders/albums and published on Desktop or remote destinations.
- **Device Identity & Peer Trust:** mTLS private keys and QR-bootstrapped peer SPKI fingerprints.
- **Destination Credentials:** SMB/SFTP/FTPS/WebDAV secrets and rotated OAuth refresh tokens (Dropbox, OneDrive, Yandex Disk, Nextcloud).
- **Recovery Code:** User recovery secret governing ADR0029 cloud restore catalog recovery.
- **Sync & Retention Integrity:** SQLite journals (`files_job`, `publication`, `file_operations`, `backup_paths`) and staging/object stores.

## 3. Threat Actors & Mitigations

| Threat | Attack Vector | Mitigation & Anchor | Residual Risk |
| --- | --- | --- | --- |
| **Active LAN MITM / Rogue Peer** | ARP/DNS spoofing or rogue listener on shared Wi-Fi attempting to intercept backups or impersonate Desktop/Mobile. | TLS 1.3 + mutual TLS (mTLS) with QR-bootstrapped SPKI pinning; hardware-backed identity keys (`packages/pairing-native`). | Compromise requires physical access to scan/replace QR during initial pairing or stealing an unlocked paired device's hardware keystore usage. |
| **WAN / VPN / Cellular Route Leakage** | Misrouted socket traffic sending LAN backup data over VPN tunnels, cellular interfaces, or public networks. | Kernel interface/socket binding and LAN-only route verification (`route_macos.rs`, `route_android.rs`). | OS routing table manipulation by root/kernel-level malware is out of scope. |
| **Path Traversal / Symlink Escape on Desktop** | Malicious filename (`../`), crafted relative path, or symlink inside target backup directory escaping destination root. | `cap-std` capability-relative directory handles in `packages/pairing-native`; atomic staging in `.kloda/staging/`; non-overwriting publish (`name (2).ext`) under `<Device>/Photos/` and `<Device>/Files/` ([ADR0016](docs/decisions/0016-v1-pc-local-file-authority.md)). | Local filesystem tampering by another process running under the same OS user account. |
| **Desktop Renderer / UI Compromise** | XSS or compromised UI state attempting arbitrary filesystem writes or stopping background protection silently. | Sandboxed Electron renderer; native Rust is the sole local file authority and retains receiver lifecycle across UI close/blur ([ADR0016](docs/decisions/0016-v1-pc-local-file-authority.md), [ADR0018](docs/decisions/0018-desktop-background-receiver-lifecycle.md)). | Compromised UI could still display misleading status or trigger user-authorized UI actions until closed. |
| **Silent Data Corruption or Overwrite** | Partial network drops, crash mid-transfer, or conflicting filenames overwriting existing user backups. | Atomic `.part` staging, end-to-end SHA-256 verification before commit, `overwrite=false` / `conflictBehavior=fail` on cloud targets, hardlink object store (`.kloda/objects/`), and SQLite `BEFORE DELETE` / immutability triggers ([ADR0029](docs/decisions/0029-cloud-restore-catalog-and-recovery-key.md)). | Hardware bit-rot on destination disk outside transfer verification window. |
| **Unintended Backup After Sign-In** | Signing into a cloud account or saving NAS credentials automatically uploading private photos/files without consent. | Strict explicit opt-in invariant per destination ([ADR0023](docs/decisions/0023-explicit-independent-backup-destinations.md)); native queues verify explicit destination enablement before running. | None within normal app flow; requires explicit user toggle. |
| **Stolen Locked Device (BFU vs. AFU)** | Attacker steals phone while powered off (BFU) or locked after first unlock (AFU) to extract credentials or Recovery Code. | **BFU:** protected by OS File-Based Encryption / Keychain until first unlock. **AFU:** background target credentials use `AfterFirstUnlock` so automatic 12h/24h/live backups continue, while Recovery Code viewing/copying strictly requires biometric or device passcode verification every time. | While unlocked in AFU state, an attacker with physical OS/debugger bypass on a compromised device could abuse AFU-accessible target tokens; mitigated by requiring lock-screen/biometric auth for Recovery Code and relying on OS sandbox isolation. |
| **Vulnerable Native Dependency / Test CA Leak** | Known CVE in Rust dependency or accidental inclusion of development/fixture CA in release builds. | Locked `cargo-audit --deny warnings` (zero ignores) across all 5 Rust crates in [quality.yml](.github/workflows/quality.yml); `tools/verify-v1-release.mjs` (`nm`/`llvm-nm`) symbol check forbidding fixture-CA markers; R8/ProGuard release minification. | Zero-day vulnerabilities prior to RustSec advisory publication. |

## 4. Explicit Non-Goals & Accepted Trade-Offs (V1)

- **`AfterFirstUnlock` (AFU) vs. BFU-only credentials:** Kloda intentionally uses AFU custody (`noBackupFilesDir` CE storage on Android without `KeyguardManager.isDeviceLocked` blocking; `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` on iOS) for destination credentials so scheduled and live backups succeed while the screen is locked. Recovery Code access remains gated by biometric/device passcode on every access.
- **Direct Cloud / NAS Storage Model:** V1 sends files directly to user-chosen NAS/cloud providers (WebDAV, SMB, FTPS, SFTP, Nextcloud, Dropbox, OneDrive, Yandex Disk) over encrypted transport rather than applying client-side E2EE envelopes; users trust their chosen provider's at-rest storage.
- **Deferred Providers & Platforms:** `google-drive`, `amazon-s3`, `s3-compatible`, Linux Desktop, and V2 providers (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`) are disabled/deferred in V1 and excluded from active V1 attack surface.
- **Compromised OS / Rooted Devices:** Kernel compromise, rooted/jailbroken devices, and hardware physical extraction attacks bypassing OS secure elements are outside the V1 threat model.
