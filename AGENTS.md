# Kloda — Project Instructions (V1 Release Mode)

Read order: (1) `AGENTS.md`, (2) `docs/implementation/CURRENT.md`, (3) only the specific ADR (`docs/decisions/`) relevant to the files being modified. Historical evidence and retired harnesses live outside active context in `.local-evidence/evidence-archive-2026-11-25/` and `docs/implementation/archive/` — never load them unless explicitly requested.

## 1. Orchestration & Model Routing (User Decision — 2026-12-19)

- **Default Workflow (Single Context):** Antigravity **Orchestrator (`Neon Medium` planning + `Helium Medium` execution)** in a single context. Claude quota is limited and is not the default/required route.
- **`/swarm` Rule:** Do **not** use `/swarm` for tightly coupled single features (especially when Android Kotlin, iOS Swift, and React Native UI share a new bridge contract). Reserve `/swarm` strictly for independent, multi-file parallel work.
- **Pre-Commit Live Verification:** Never rely on Jest mocks alone for native bridges or UI screens. Before committing, provide the Android and iOS test commands/steps to the user and commit/push only after real device/simulator verification.
- **Visual Verification Before Reporting Done (UI/Layout/Animation):** Before writing new React Native or Electron animations/layouts, inspect existing proven repo primitives (`logo.tsx`, `status-hero.tsx`, etc.) first. Never declare UI/layout/animation changes complete from Jest/Vitest alone: verify via real screenshot on the open environment (macOS Electron, open iOS Simulator — booting it if closed for substantial mobile UI changes — and connected Android device via `adb`; if Android is not attached, ask the user to connect `adb` rather than guessing). Only perform full native rebuilds when native code or dependencies changed.

## 2. Locked V1 Product & Architecture Decisions (2026-11-25)

- **V1 Enabled Destinations:** PC Desktop (LAN), WebDAV, SMB, FTPS, SFTP, Nextcloud, Dropbox, **OneDrive**, and **Yandex Disk**.
- **V1 Hidden Destinations (`hiddenProviders`):** `google-drive`, `amazon-s3`, `s3-compatible` (deferred to V1.1); `box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now` (deferred to V2).
- **Target Platforms:** Mobile (`1.0.0` on Google Play + Apple App Store via paid Apple Developer Team) and Desktop (`1.0.0` `com.kloda.desktop` installers for macOS Developer ID/Notarized and Windows 11 TPM/CNG). Linux Desktop is deferred to V1.1/V2.
- **Background Lock Policy (`AfterFirstUnlock`):** Target credential vaults on Android (`noBackupFilesDir` CE storage, without `KeyguardManager.isDeviceLocked` block) and iOS (`kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`) allow automatic 12h/24h and live backups while the screen is locked after first post-boot unlock (AFU). Recovery Code display/copy continues to require biometric / device passcode verification every time.
- **PC Desktop Backup Layout:** Retire opaque `{id}.media` filenames. Stage uploads atomically in `.kloda/staging/`, keep zero-extra-space hardlink protection in `.kloda/objects/`, and publish human-readable files under `<Device>/Photos/<name.ext>` and `<Device>/Files/<relative_path>` with no-overwrite numbered conflict suffixes (`name (2).ext`).
- **WebDAV Folder Policy:** `targetPath` is optional (supports router/modem root shares directly); when a non-empty `targetPath` returns `404` after root verification, create missing collection segments via `MKCOL`.
- **Post-V1 Order:** Ship V1 first via automated suites + Release builds + 18-item Physical Device Acceptance. Immediately after V1 (and any urgent V1.0.1 hotfixes), execute the **Common Native Backup Engine + Unified Rust Cargo Workspace** refactor before adding V2 features.

## 3. Preserved Engineering & Security Standards

- **UI & Code:** Follow [Lovable design](docs/ui/lovable-design-reference.md), maintain `TR`/`EN`/`DE` translation key parity for all static user-facing strings, use Tailwind/NativeWind with shared global CSS (no new inline/page styles), Lucide icons, FSD boundaries (`eslint-plugin-boundaries`), and the 300-effective-line ESLint limit on `.ts`/`.tsx`.
- **Mobile NativeWind & Bridge Rules:** In NativeWind v4, third-party components such as `expo-image` require explicit `style` (or `cssInterop`) instead of `className` sizing. Keep Expo `AsyncFunction` argument counts strictly identical across JS, Kotlin, and Swift; log caught native errors under `__DEV__` (`console.warn`) instead of swallowing them silently.
- **Rust CI Gates (`packages/pairing-native`):** Always run `node tools/check-rust-size.mjs` (300-nonblank-line limit on `.rs` files), `cargo fmt --manifest-path packages/pairing-native/Cargo.toml -- --check`, `cargo clippy --manifest-path packages/pairing-native/Cargo.toml --locked --no-default-features --all-targets --features desktop-node -- -D warnings`, and `cargo test --manifest-path packages/pairing-native/Cargo.toml --lib` before committing or pushing any Rust change. When touching `#[cfg(target_os = "windows")]` Rust code, verify every `windows-sys` import path/module against `Cargo.toml` features and existing Windows modules (macOS runners do not typecheck `cfg(target_os = "windows")` blocks).
- **Desktop CI Gates (`apps/desktop`):** Always run `npm run typecheck --workspace @kloda/desktop` (covers both `tsconfig.json` and `tsconfig.main.json`), `npm run lint --workspace @kloda/desktop`, `npm run test --workspace @kloda/desktop`, and `npm run build --workspace @kloda/desktop` before committing or pushing any `apps/desktop/` or `packages/pairing-native/` change.
- **Security Invariants:**
  - Native Rust (`packages/pairing-native`, `cap-std` capability-relative paths, pinned mTLS/SPKI) is the sole PC-local file authority ([ADR0016](docs/decisions/0016-v1-pc-local-file-authority.md)). Never introduce central JWT/KMS/OAuth brokers for LAN or cloud public clients ([ADR0022](docs/decisions/0022-advanced-destination-transport-and-credential-custody.md)).
  - Retain authorized Desktop native receiver across UI close/blur ([ADR0018](docs/decisions/0018-desktop-background-receiver-lifecycle.md)).
  - Saving/signing in never enables a destination without explicit opt-in ([ADR0023](docs/decisions/0023-explicit-independent-backup-destinations.md)). Never overwrite existing user files; verify SHA-256 and preserve ADR0029 recovery catalog invariants.
  - Release builds must exclude all test/fixture CA markers and include third-party license notices.
  - Do not push, reset, or run destructive Git/device operations without explicit user confirmation.
