# Privacy Policy

**Effective Date:** December 2026  
**Controller / Developer:** Ayhan Bulut (`ayhanbulut91@gmail.com`)  
**Repository:** https://github.com/ayhanblt/kloda

Kloda is built on a **local-first, zero-central-server** architecture. We do not
operate central user accounts, cloud storage servers, or analytics databases
that collect your personal photos, files, or backup credentials.

## 1. Local & Direct Storage Transfers

- Your photos, videos, and files are transferred **directly** between your
  mobile device and your chosen destination (your own PC Desktop, WebDAV, SMB,
  SFTP, FTPS, Nextcloud, Dropbox, OneDrive, or Yandex Disk).
- Credentials, OAuth tokens, and pairing keys are stored **only on your
  device** using OS-protected secure storage (Android Keystore / `noBackupFilesDir`,
  Apple Keychain / Secure Enclave, Windows TPM/CNG, macOS Keychain).
- Kloda never receives, proxies, or stores your backed-up files or destination
  credentials on developer servers.

## 2. Optional Remote PC Access (Cloudflare Workers & TURN)

When you back up to your paired PC while away from your local Wi-Fi network
(and **Remote PC Access** is enabled in Settings):

- **Signaling & Relay:** Kloda uses a Cloudflare Worker
  (`kloda-remote-signaling`) and Cloudflare STUN/TURN infrastructure to exchange
  ephemeral WebRTC session descriptors (encrypted with your paired peer key)
  and, when direct P2P traversal fails, relay **end-to-end encrypted**
  (`rustls` TLS 1.3 mTLS) traffic.
- **Data Processed:** Ephemeral session/pair tags, public key fingerprints
  (SPKI), encrypted SDP payloads (TTL 90 seconds, purged hourly), and
  temporary IP-based rate-limit counters.
- **Cross-Border Transfer (GDPR & KVKK Madde 9):** Cloudflare's edge network
  processes signaling/relay traffic globally under Cloudflare's Data Processing
  Addendum (DPA) and Standard Contractual Clauses.
- **Your Choice (LAN-Only Mode):** You can disable **Remote PC Access
  (Cloudflare / TURN)** at any time in **Settings** on Mobile and Desktop. When
  disabled, zero signaling or relay requests are sent to Cloudflare and
  PC-to-mobile connections operate strictly on your local network (LAN).

## 3. Advertising in Official Store Builds (Google AdMob)

Official Google Play and Apple App Store releases of Kloda Mobile are free and
supported by **Google AdMob interstitial ads** (no banner ads).

- **Consent:** Where required (EEA/UK GDPR via Google UMP, iOS App Tracking
  Transparency via ATT), Kloda requests your consent before loading
  personalized ads. You can choose non-personalized ads or manage consent
  settings at any time.
- **Triggers:** Ads are only shown in the foreground after specific user
  actions complete (manual backup, new destination setup, or restore), subject
  to strict frequency caps.
- **Self-Built / Source Distributions:** Open-source builds compiled from
  source without store AdMob IDs do not serve live ads.
- **Kloda Desktop (macOS & Windows):** Official Mac App Store, Microsoft
  Store, and direct desktop installers contain no advertising SDKs, analytics,
  or third-party tracking.

## 4. Crash & Error Reporting (Opt-In Only)

Kloda never silently uploads crash logs or telemetry. If a critical error
occurs, Kloda shows a preview of a **PII-free** diagnostic summary (user home
paths, IP addresses, emails, tokens, and URL query strings are automatically
redacted). Sending the report via email (`ayhanbulut91@gmail.com`) or GitHub
Issues is strictly manual and requires your explicit action.

## 5. Your Rights & Contact

Depending on your jurisdiction (including GDPR and Turkish KVKK), you have the
right to access, delete, or restrict processing of any personal data. Because
Kloda stores your data locally on your devices, uninstalling the app or
removing destinations deletes local data immediately. For questions, contact
`ayhanbulut91@gmail.com`.
