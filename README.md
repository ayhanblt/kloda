# Kloda — Local-First, End-to-End Encrypted Photo & File Backup

**Kloda** is a free, open-source, local-first backup solution for **Android**,
**iOS**, **macOS**, and **Windows 11**. Back up your photos, albums, and folders
directly to your own PC or personal storage — with **zero central servers**
holding your files or credentials.

## Supported V1 Destinations

- **PC Desktop (LAN & Optional Remote PC Access):** Direct TLS 1.3 mTLS
  (SPKI-pinned) transfer to `Kloda.app` / `Kloda.exe` on your local network,
  with optional end-to-end encrypted WebRTC DataChannel fallback via Cloudflare
  signaling/TURN (can be disabled in Settings for strict LAN-only mode).
- **Self-Hosted & NAS Protocols:** WebDAV (with root share & `MKCOL` support),
  SMB3, SFTP (with server fingerprint probing), FTPS, and Nextcloud.
- **Cloud Storage:** Dropbox, Microsoft OneDrive, and Yandex Disk.

## Security & Architecture Highlights

- **Zero Central File/Key Servers:** All pairing keys, OAuth tokens, and
  credentials stay on your device in OS-backed secure storage (Android Keystore,
  Apple Keychain / Secure Enclave, macOS Keychain, Windows TPM/CNG).
- **Human-Readable PC Backups:** Files are atomically staged in `.kloda/staging/`,
  protected via hardlinks in `.kloda/objects/`, and published to
  `<Device>/Photos/` and `<Device>/Files/` without ever overwriting existing
  user files.
- **Verified Integrity:** End-to-end SHA-256 verification and durable recovery
  catalogs.

## License & Open-Source Commitment

Kloda is free and open-source software licensed under **GNU AGPLv3** with
**Section 7 Additional Terms** (attribution & origin preservation). See
[LICENSE](LICENSE), [NOTICE](NOTICE), and [TRADEMARK.md](TRADEMARK.md).

- Official mobile store releases (Google Play & Apple App Store) are free and
  include **Google AdMob interstitial ads** (no banner ads, strict cooldown and
  daily caps) to fund ongoing development and signaling infrastructure.
- Legal & Governance Documents:
  - [Documentation (User & Setup Guide)](docs/DOCUMENTATION.md)
  - [Privacy Policy](PRIVACY_POLICY.md)
  - [Terms of Use](TERMS_OF_USE.md)
  - [Security Policy](SECURITY.md)
  - [Support Policy](SUPPORT_POLICY.md)
  - [Contributing & CLA](CONTRIBUTING.md)
  - [Third-Party Notices](THIRD_PARTY_NOTICES.md)
  - [Software Bill of Materials (SBOM)](SBOM.cdx.json)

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
