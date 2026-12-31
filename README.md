<div align="center">
  <img src="docs/assets/kloda-logo.svg" alt="Kloda Logo" width="84" />
  <h1>Kloda</h1>
  <p>
    <strong>Local-first, end-to-end encrypted photo &amp; file backup for Android, iOS, macOS, and Windows.</strong><br />
    Back up directly to your own PC, NAS, or personal cloud — with zero central servers holding your files or credentials.
  </p>

  <p>
    <img src="https://img.shields.io/badge/platforms-Android%20%C2%B7%20iOS%20%C2%B7%20macOS%20%C2%B7%20Windows-1C1A18?style=flat-square&labelColor=252321" alt="Platforms" />
    <img src="https://img.shields.io/badge/stack-Rust%20%C2%B7%20TypeScript-1C1A18?style=flat-square&labelColor=252321" alt="Stack" />
    <img src="https://img.shields.io/badge/architecture-FSD%20%C2%B7%20Sans--IO%20Core-1C1A18?style=flat-square&labelColor=252321" alt="Architecture" />
    <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPL--3.0-9A6640?style=flat-square&labelColor=252321" alt="License" /></a>
  </p>

  <p>
    <a href="https://kloda.app">Website</a> ·
    <a href="#architecture">Architecture</a> ·
    <a href="#repository-map">Repository Map</a> ·
    <a href="THREAT_MODEL.md">Security Model</a> ·
    <a href="docs/DOCUMENTATION.md">Documentation</a>
  </p>

  <br />
  <img src="docs/assets/kloda-hero.svg" alt="Kloda Mobile to Desktop Local-First Backup Overview" width="100%" />
</div>

---

## Supported V1 Destinations

- **PC Desktop (LAN & Optional Remote PC Access):** Direct TLS 1.3 mTLS
  (SPKI-pinned) transfer to `Kloda.app` / `Kloda.exe` on your local network,
  with optional end-to-end encrypted WebRTC DataChannel fallback via Cloudflare
  signaling/TURN (can be disabled in Settings for strict LAN-only mode).
- **Self-Hosted & NAS Protocols:** WebDAV (with root share & `MKCOL` support),
  SMB3, SFTP (with server fingerprint probing), FTPS, and Nextcloud.
- **Cloud Storage:** Dropbox, Microsoft OneDrive, and Yandex Disk.

---

## Architecture

Kloda is structured as a **local-first polyglot monorepo** combining a shared
native Rust core with thin, platform-specific client shells:

- **Polyglot Monorepo:** `npm workspaces` (`apps/*`, `packages/sync-core`) paired
  with a unified Rust `Cargo workspace` (`packages/*`).
- **Feature-Sliced Design (FSD):** Both `apps/mobile/src` and `apps/desktop/src`
  follow `app → pages → widgets → features → entities → shared`, enforced via
  `eslint-plugin-boundaries` and a 300-line file limit across `.ts`/`.tsx` and
  `.rs` files.
- **Shared Native Rust Core (`kloda-core`) & Sans-IO Engine (`sync-engine`):**
  Protocol handling, QR pairing, and sync state-machine decisions live once in
  Rust and bridge to thin platform shells on Android (Kotlin/JNI), iOS
  (Swift/C-FFI), and Desktop (Electron).

```mermaid
flowchart TB
  subgraph Clients["Client Apps (FSD UI + Thin Platform Shells)"]
    Mobile["Mobile App<br/>Expo / React Native<br/>Kotlin/JNI · Swift/C-FFI"]
    Desktop["Desktop App<br/>Electron / React<br/>Native Receiver"]
  end

  subgraph Core["Shared Rust Workspace (kloda-core)"]
    Engine["sync-engine<br/>(Sans-IO state machine)"]
    Pairing["pairing-native<br/>(TLS 1.3 mTLS · SPKI pinning)"]
    Protocols["storage-native · sftp-native<br/>ftps-native · s3-native"]
  end

  subgraph Destinations["Direct Destinations (Zero Central File Storage)"]
    PC["PC Desktop Folder<br/>.kloda/staging → hardlinks → Photos/Files"]
    NAS["NAS / Router<br/>WebDAV · SMB3 · SFTP · FTPS"]
    Cloud["Personal Cloud<br/>Nextcloud · Dropbox · OneDrive · Yandex Disk"]
    Signal["Optional Remote Signaling<br/>Cloudflare Worker (zero file custody)"]
  end

  Mobile --> Engine
  Mobile --> Pairing
  Mobile --> Protocols
  Desktop --> Pairing
  Desktop --> Engine

  Pairing -->|"Direct LAN mTLS"| PC
  Pairing -.->|"Optional WebRTC fallback"| Signal
  Signal -.-> PC
  Protocols --> NAS
  Mobile --> Cloud
```

---

## Repository Map

| Path | Role | Stack |
| --- | --- | --- |
| `apps/mobile` | Android & iOS client (gallery, albums, folder sync, scheduling) | Expo, React Native, NativeWind, Kotlin, Swift |
| `apps/desktop` | macOS & Windows 11 receiver app (tray/menu bar, pairing, backup browser) | Electron, React, Vite, TypeScript |
| `packages/kloda-core` | Unified native library packaging Rust crates for Android JNI & iOS FFI | Rust (`cdylib`, `staticlib`) |
| `packages/sync-engine` | Sans-IO backup planning, retry policy, and run state machine | Rust |
| `packages/pairing-native` | QR pairing, TLS 1.3 mTLS, SPKI pinning, PC-local file authority (`cap-std`) | Rust |
| `packages/storage-native` | Native SMB3 client & photo manifest support (vendored `smb2`) | Rust |
| `packages/sftp-native` | Pipelined SFTP transport & server host-key verification | Rust |
| `packages/ftps-native` | Explicit/Implicit FTPS transport & certificate verification | Rust |
| `packages/s3-native` | Native S3-compatible transport crate (deferred beyond V1 UI) | Rust |
| `packages/sync-core` | Shared TypeScript contracts, destination catalog, retry & schedule helpers | TypeScript |
| `services/remote-signaling` | Optional signaling service for remote WebRTC PC access (no file storage) | Cloudflare Workers, TypeScript |
| `docs/decisions` | 30 Architecture Decision Records (ADRs) documenting design trade-offs | Markdown |
| `tools/` | Build, verification, release packaging, ELF/iOS checks, and SBOM scripts | Node.js, Python, Shell |

---

## Security & Key Engineering Decisions

- **Zero Central File/Key Servers:** All pairing keys, OAuth tokens, and
  credentials stay on your device in OS-backed secure storage (Android Keystore,
  Apple Keychain / Secure Enclave, macOS Keychain, Windows TPM/CNG).
- **Human-Readable PC Backups:** Files are atomically staged in `.kloda/staging/`,
  protected via hardlinks in `.kloda/objects/`, and published to
  `<Device>/Photos/` and `<Device>/Files/` without ever overwriting existing
  user files.
- **Verified Integrity:** End-to-end SHA-256 verification and durable recovery
  catalogs.

Selected ADRs (see all 30 in [`docs/decisions/`](docs/decisions/)):

| ADR | Decision |
| --- | --- |
| [ADR-0016](docs/decisions/0016-v1-pc-local-file-authority.md) | Native Rust (`cap-std` + pinned mTLS) as the sole PC-local file authority |
| [ADR-0022](docs/decisions/0022-advanced-destination-transport-and-credential-custody.md) | Direct destination transport with zero central JWT/KMS/OAuth brokers |
| [ADR-0023](docs/decisions/0023-explicit-independent-backup-destinations.md) | Saving credentials never enables a destination without explicit user opt-in |
| [ADR-0029](docs/decisions/0029-cloud-restore-catalog-and-recovery-key.md) | Durable cloud restore catalogs protected by a user-held recovery key |
| [ADR-0030](docs/decisions/0030-common-native-backup-engine.md) | Shared Sans-IO Rust backup engine across Android, iOS, and Desktop |

---

## Building from Source

```bash
npm install
npm run build
npm test
node tools/verify-v1-release.mjs
node tools/generate-sbom.mjs
```

## Environment & Doppler Configuration

Personal infrastructure IDs (Cloudflare D1 `database_id`, signaling URL, AdMob
IDs, Apple Team ID) are kept out of version control. See
[.env.example](.env.example) and
[services/remote-signaling/wrangler.toml.example](services/remote-signaling/wrangler.toml.example).

When setting up a new machine with [Doppler](https://www.doppler.com/):

```bash
doppler login
doppler setup
doppler run -- node tools/render-doppler-configs.mjs

# Run native & release builds with Doppler-injected environment variables
doppler run -- node tools/build-native-android.mjs
doppler run -- node tools/build-native-ios.mjs
doppler run -- npm run build --workspace @kloda/desktop
```

> Binary signing assets (Android `.jks` keystore, Apple Developer `.p12` /
> provisioning profiles) are not stored in Git or Doppler and should be backed up
> separately in an encrypted vault.

---

## License & Governance

Kloda is free and open-source software licensed under **GNU AGPLv3** with
**Section 7 Additional Terms** (attribution & origin preservation). See
[LICENSE](LICENSE), [NOTICE](NOTICE), and [TRADEMARK.md](TRADEMARK.md).

- Official mobile store releases (Google Play & Apple App Store) are free and
  include **Google AdMob interstitial ads** (no banner ads, strict cooldown and
  daily caps) to fund ongoing development and signaling infrastructure.
- Legal & Governance Documents:
  - [Documentation (User & Setup Guide)](docs/DOCUMENTATION.md)
  - [Threat Model](THREAT_MODEL.md)
  - [Privacy Policy](PRIVACY_POLICY.md)
  - [Terms of Use](TERMS_OF_USE.md)
  - [Security Policy](SECURITY.md)
  - [Support Policy](SUPPORT_POLICY.md)
  - [Contributing & CLA](CONTRIBUTING.md)
  - [Third-Party Notices](THIRD_PARTY_NOTICES.md)
  - [Software Bill of Materials (SBOM)](SBOM.cdx.json)
