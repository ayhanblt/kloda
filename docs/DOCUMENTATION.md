# Kloda Documentation

**Kloda** is a local-first, end-to-end encrypted photo and file backup platform for **Android**, **iOS**, **macOS**, and **Windows 11**. Your media and documents transfer directly between your devices and your own storage destinations — with zero central servers storing your files, credentials, or keys.

---

## 1. Architecture & Security Model

- **Zero Central Storage:** Kloda has no central file server, user database, or OAuth token broker.
- **Direct PC Pairing (LAN + Optional Remote PC Access):**
  - Mobile and Desktop establish trust via QR code pairing and **SPKI-pinned TLS 1.3 mTLS** (`packages/pairing-native`).
  - **LAN-first:** When on the same Wi-Fi/network, transfers run directly over your local network.
  - **Optional Remote PC Access:** When away from home, Kloda can fall back to an end-to-end encrypted WebRTC DataChannel via Cloudflare signaling/TURN. You can disable this anytime in **Settings → Remote PC Access** for strict LAN-only operation.
- **Human-Readable Desktop Backups:**
  - Incoming transfers stage atomically in `<BackupRoot>/<Device>/.kloda/staging/`.
  - Durable objects are deduplicated/protected via hardlinks in `.kloda/objects/`.
  - Files are published cleanly under `<Device>/Photos/` and `<Device>/Files/` without ever overwriting existing files (`name (2).ext` conflict numbering).
- **OS-Backed Key Custody:** Credentials and keys stay on your device using Android Keystore (`noBackupFilesDir`), Apple Keychain / Secure Enclave, macOS Keychain, and Windows TPM/CNG.

---

## 2. Installation

### macOS (Mac App Store or `Kloda-1.0.0-macos-arm64.dmg`)
1. Install **Kloda** from the **Mac App Store**, or open the downloaded `.dmg` file and drag **Kloda.app** onto **Applications**.
2. Launch **Kloda** from Applications.
3. *(Optional)* Enable **Start Kloda at login** in Settings so your Mac stays ready to receive backups in the background (closing the window keeps the receiver active in the menu bar tray).

### Windows 11 (Microsoft Store or `Kloda-1.0.0-windows-x64-setup.exe`)
1. Install **Kloda** from the **Microsoft Store**, or run the downloaded installer and accept the **Terms of Use & License**.
2. Launch **Kloda** from the Start Menu or Desktop shortcut.

### Mobile (Android & iOS)
- Install **Kloda** from Google Play or the Apple App Store.
- Official free store releases include non-intrusive **Google AdMob interstitial ads** (no banner ads, strict cooldown and daily caps) after completed actions.

---

## 3. Quick Start

1. **Select Sources (Mobile):** Open **Sources** and choose your Photo Library, specific Photo Albums, and/or device folders.
2. **Choose Schedule:** Pick **Live** (automatic background sync when eligible) or **Scheduled** (every 12h or 24h at your chosen local start time).
3. **Add a Destination:**
   - **PC Desktop:** Open Kloda on your Mac/Windows PC, go to **Pairing**, and scan the QR code from Mobile. Approve the backup folder on Desktop.
   - **NAS / Router / Cloud:** Go to **Connections → Add** and configure any V1 destination.
4. **Save Your Recovery Code:** Open **Settings → Recovery Code** (protected by biometrics/passcode) and store it safely offline.

---

## 4. Supported V1 Destinations

| Destination | Notes |
| --- | --- |
| **PC Desktop (LAN / Remote)** | Direct TLS 1.3 mTLS; optional WebRTC remote fallback |
| **WebDAV** | Supports root shares (empty path) and automatic `MKCOL` folder creation (router/NAS friendly) |
| **SMB (SMB3)** | Encrypted local network share backup & restore |
| **SFTP** | SSH key/password auth with server host-key fingerprint probing |
| **FTPS** | Explicit/Implicit TLS with certificate pinning/verification |
| **Nextcloud** | Native Nextcloud WebDAV integration |
| **Dropbox** | OAuth 2.0 PKCE public client; app-folder/user backup & restore |
| **Microsoft OneDrive** | OAuth 2.0 PKCE; chunked upload sessions with SHA-256 verification |
| **Yandex Disk** | OAuth 2.0 PKCE; non-overwriting uploads & async polling |

---

## 5. Privacy, Network & Background Behavior

- **Cellular Data Policy:** Mobile data backups are **disabled by default** (Wi-Fi only). You can opt in under **Settings → Cellular backup**.
- **Screen-Locked Backups (`AfterFirstUnlock`):** After your device has been unlocked once following a reboot, automatic 12h/24h and Live backups can run while the screen is locked. Viewing your **Recovery Code** always requires biometric/passcode verification.
- **PII-Free Error Reporting:** Kloda never uploads telemetry silently. If an error occurs, you can preview a sanitized diagnostic report (personal paths, IPs, emails, and tokens redacted) and choose whether to email it or open a GitHub issue.

---

## 6. Troubleshooting & FAQ

- **PC shows offline when away from home:** Ensure **Remote PC Access (Cloudflare / TURN)** is enabled in Settings on both Mobile and Desktop, and that Kloda Desktop is running in the tray/menu bar.
- **Router WebDAV returns 404 or 412:** Leave the target path empty to back up to the share root, or ensure the router user has `MKCOL` write permissions.
- **Need to move to a fresh install on iOS:** Reinstalling Kloda automatically clears stale Keychain entries on first launch for a clean pairing state.

---

## 7. License & Support

- **License:** [GNU AGPLv3 + Section 7 Attribution Terms](../LICENSE) (see also [NOTICE](../NOTICE) and [TRADEMARK.md](../TRADEMARK.md))
- **Privacy Policy:** [PRIVACY_POLICY.md](../PRIVACY_POLICY.md)
- **Terms of Use:** [TERMS_OF_USE.md](../TERMS_OF_USE.md)
- **Security Policy:** [SECURITY.md](../SECURITY.md)
- **Support & Issues:** [https://github.com/ayhanblt/kloda/issues](https://github.com/ayhanblt/kloda/issues) · `ayhanbulut91@gmail.com`
