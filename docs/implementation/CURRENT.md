# CURRENT — V1 Release Execution Status (25.11.2026)

Single active status tracker. Rules & locked decisions: root [AGENTS.md](../../AGENTS.md).
Historical Faz3 manifests, evidence, and OpenCode files are archived under `.local-evidence/evidence-archive-2026-11-25/`.

## Active Phase Summary

- [x] **Faz V1-0 — Repository Cleanup, Baseline Reconciliation & Rule Simplification**
  - Integrated pending Desktop layout/shell (`App.tsx`, `global.css`) and light-theme selected control contrast fix (`4.77:1`), plus Android FTPS scheduler/job updates.
  - Archived 335 MB `docs/implementation/evidence/` and `.opencode/` to `.local-evidence/evidence-archive-2026-11-25/` and updated `.gitignore`.
  - Simplified `AGENTS.md` and `CURRENT.md` to a 1-page V1 Release contract.
- [x] **Faz V1-1 — V1 Provider Visibility & Router/NAS WebDAV (`targetPath` optional + `MKCOL`)**
  - Hidden non-V1 providers (`google-drive`, `amazon-s3`, `s3-compatible`, `box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`) in mobile Connections UI (`cloud-destinations.ts`).
  - Allowed empty/root `targetPath` in Mobile, Desktop, Android, and iOS WebDAV layers and added root-verified `MKCOL` subfolder creation when `targetPath` returns `404`, with `TR`/`EN`/`DE` hint parity.
- [x] **Faz V1-2 — `AfterFirstUnlock` Background Lock Policy (Android & iOS)**
  - Replaced app-level `KeyguardManager.isDeviceLocked` checks with `UserManager.isUserUnlocked` in Android target vaults & `KlodaPairingPlatform` (`setUnlockedDeviceRequired(false)`), keeping biometric/keyguard gate on `AndroidRecoveryVault`.
  - Migrated iOS target vaults to `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly` (upgrading existing entries seamlessly on read), switched Apple pairing identity (`identity_macos.rs`) + snapshot/journal protection to `completeUntilFirstUserAuthentication`, and removed locked-screen background aborts (keeping FaceID/passcode on `IosRecoveryVault`).
- [x] **Faz V1-3 — OneDrive & Yandex Disk Upload/Download Adapters**
  - Implemented `AndroidOneDriveTransport` + `IosOneDriveTransport` (Graph `createUploadSession` with 320 KiB chunk multiples, `conflictBehavior=fail`, SHA-256 verification, atomic vault persistence of rotated `refresh_token`).
  - Implemented `AndroidYandexTransport` + `IosYandexTransport` (`resources/upload` + `move` with `overwrite=false`, 202 async polling, SHA-256 verification).
  - Enabled `'onedrive'` and `'yandex'` in `enableableProviders` and `CloudTarget` queues (including Photos + Files restore & ADR0029 catalog).
- [x] **Faz V1-4 — PC Desktop Human-Readable File Layout (`.media` → Real Filenames)**
  - Added `backup_paths` schema migration (`user_version=5`), staged incoming transfers under `<peer>/.kloda/staging/`, stored durable objects/keeps under `<peer>/.kloda/objects/`, and atomically hardlinked readable files into `<peer>/Files/` and `<peer>/Photos/` with collision-free `name (2).ext` suffixes (keeping photo manifests hidden and preserving legacy `v4` flat backups).
- [ ] **Faz V1-5 — `1.0.0` Release Signing, R8/ProGuard, Build Flags & Desktop Installers** *(macOS & Android Tamam — Windows 11 + iOS TestFlight Kaldı)*
  - Monorepo, Android (`app` + `my-module`), iOS (`KlodaSecurePhotosSync` + `KlodaLiveActivity`) ve Desktop sürümleri `1.0.0` yapıldı.
  - Android (`gradle.properties`) ve iOS (`KlodaSyncRuntime.podspec`) varsayılan V1 native protokolleri (`SMB`, `SFTP`, `FTPS`) açıldı, `S3` kapalı tutuldu (`excludes += '**/libkloda_s3_native.so'`).
  - R8/ProGuard (`consumer-rules.pro`) için `KlodaPairingJni`, `KlodaPairingPlatform`, `SmbNative*`, `SftpNative*`, `FtpsNative*` (`connect(String,int)` dahil) ve `S3NativeEngine` `-keep` kuralları eklendi; `minifyEnabled` + `shrinkResources` Release profilinde aktif edildi.
  - Desktop (`kloda_pairing.node`), Android (4 ABI) ve iOS (Release `KlodaPairingNative.xcframework`) yeniden derlendi; `THIRD_PARTY_NOTICES.md`, `tools/build-desktop-release.mjs` ve B2 fixture-CA (`nm`/`llvm-nm`) doğrulama kapısı (`tools/verify-v1-release.mjs`) eklendi.
  - **Tamamlanan Release Paketleri:**
    - macOS Desktop `1.0.0` (`com.kloda.desktop`): `Developer ID Application` ile imzalandı, notarized (`Accepted`), stapled (`Kloda-1.0.0-macos-arm64.zip`) ve canlı QR/LAN dinleme doğrulandı.
    - Android `1.0.0`: Release upload keystore (`CN=Ayhan Bulut`) ve Entra OneDrive Release SHA-1 (`JH84/BzkL6m5I53u/GkEQuOcztU=`) ile imzalı `app-release.apk` (`161M`) ve `app-release.aab` (`121M`) üretildi ve doğrulandı.
    - iOS Simulator `1.0.0` (`Release`, `arm64`): `iPhone 17 Pro` simülatöründe derlendi ve açılış doğrulandı.
  - **Kalan Release Adımları:** Windows 11 Desktop `1.0.0` paketleme (`Kloda.exe`) ve Xcode iOS TestFlight Archive yüklemesi (`Apple Distribution` sertifikası hazır).
- [ ] **Faz V1-6 — 18-Item Physical Device Acceptance (Android, Mac, Windows 11 + iOS Simulator / TestFlight Internal Testing)**
  - **Doğrulanan Android (`SM-S921B`) ↔ macOS (`Kloda.app`) kabulü (01.12.2026):** 2.192+ fotoğraf / ~9 GB canlı aktarım, ekran kapalıyken `AfterFirstUnlock` + `AndroidFilesService` (`dataSync` FGS + `PARTIAL_WAKE_LOCK` + `WifiLock`), bekleyen `queued_source_file` baytları dahil gerçek toplam ilerleme çubuğu ve ön planda anında `resumeAutomatic` başlatması doğrulandı.
  - **Doğrulanan Aşama 1 protokol, bulut ve UI kabulleri (02.12.2026):**
    - Keenetic router WebDAV (`HTTP 412` → `404` doğrulamalı fallback, `cloud-destinations.ts` içinde `webdav` için boş kök `targetPath` desteği), SMB3 LAN şifreli aktarım, SFTP sıfır-kimlikli `"Sunucudan parmak izini getir"` (`probeFingerprint` — `packages/sftp-native` + Android/iOS), FTPS birim testi ve hata çevirileri doğrulandı.
    - Tüm V1 bulut ve protokol hedeflerinde (Android + iOS) okunabilir `Files/`, `Photos/` ve `Photos/.manifests/` dizin yapısı, ref-counted `AndroidFilesService` FGS koruması, fazladan uzaktan tam dosya geri indirmelerinin kaldırılması (final SHA-256 + çakışma kontrolü korunarak), canlı bayt ilerlemesi (`completedBytes`/`totalBytes`), Ana Ekran hedef etiketleri (`Yerel ağ` / `WebDAV` / `Bulut`) ve tüm hedefler için `Duraklat` / `Devam et` / `Şimdi yedekle` kontrolleri doğrulandı.
    - Desktop `Kloda.app` (macOS Developer ID imzalı): V1 sağlayıcı filtreleme (`ConnectionsPage.tsx`), `ProviderIcon.tsx` ve `Tray menüsü` temizliği derlendi ve doğrulandı.
  - iOS işlevsel kabul testleri önce bu Mac üzerinde **Xcode iOS Simulator** ile doğrulanır.
  - Simulator'da doğrulanamayan 4 gerçek iPhone donanım maddesi (**Secure Enclave donanım anahtarı**, **kilitli ekran `AfterFirstUnlock` + `BGProcessingTask`**, **kamera QR tarama**, **Live Activity & FaceID Kurtarma Kodu**) yerel Android/Mac/Windows testlerinden sonra uzak test kullanıcısıyla **TestFlight Internal Testing** üzerinden çalıştırılır.

- [ ] **Faz V1-7 — Remote PC Backup (WebRTC DataChannel + Cloudflare Free Worker + TURN + Cellular Toggle)**
  - **Transport & E2EE:** WebRTC DataChannel (ICE/STUN P2P-first + Cloudflare TURN 1 TB/mo free fallback) wrapping existing `packages/pairing-native` SPKI-pinned `rustls` TLS 1.3 mTLS + `axum`/`hyper` (preserving P-256 hardware identity, SQLite ACL, `cap-std`, and SHA-256 guarantees; zero-knowledge signaling/TURN; LAN QR-paired devices only).
  - **Signaling & Abuse Protection (\$0/mo Start):** Free Cloudflare Workers (\$0/mo, smart HTTP polling, 100k req/day) + accountless P-256 challenge-response + dual-party 15–30 min ephemeral TURN tickets + per-pair rate-limit + ~900 GB/mo global TURN hard cap (falls back to unlimited P2P/LAN).
  - **UX & Network Policy:** Remote PC on different Wi-Fi ON by default; Cellular (4G/5G) backup OFF by default (with data-usage warning on enable); LAN-first (2–3s probe) → WebRTC fallback → auto-return to LAN.
  - **UI Polish:** Fix `apps/mobile/src/pages/activity/ui/activity-page.tsx` bottom pause button 3-line word wrap (`"Senkronizasyonu duraklat"`) and duplicate red LAN-unavailable warning.

## Next Immediate Step

1. **Aşama 2 (Sıradaki Oturum — Aktif Hedef):** **Faz V1-7** Remote PC Yedekleme (WebRTC DataChannel + Ücretsiz Cloudflare Worker + TURN + Hücresel / Mobil Veri Toggle) geliştirme + `activity-page.tsx` UI düzeltmesi (alt duraklatma butonu ve çift LAN uyarısı).
2. **Aşama 3:** `KlodaSftpNative.xcframework` (iOS) yeniden derleme → tek final Release derlemesi (`app-release.apk`/`aab`, `Kloda.app`/`.dmg`, `Kloda.exe`, iOS TestFlight) → Windows 11 + iOS Simulator/TestFlight + Remote PC fiziksel kabulü.

## Post-V1 Queued Roadmap (V1.1 / V2)

- **V1.1 — Fast Resume (skip unchanged re-hashing):** Skip re-reading/SHA-256 hashing (`currentDigest`) for already-completed photos whose `queued_source_file.revision` (`date_modified` + `size_bytes`) has not changed, so resuming multi-GB libraries jumps to new items in seconds instead of re-hashing existing GBs.
- **V1.1 Providers & Packaging:** Google Drive (with OAuth brand verification), Amazon S3 / S3-Compatible, and Linux Desktop.
1. **Faz V2-1:** Common Native Backup Engine (`kloda-native-sync`) — collapse ~300 duplicated Kotlin/Swift protocol files into one shared Scheduler/Job/Journal/Restore engine + thin `TransportAdapter`s.
2. **Faz V2-2:** Unified Rust Cargo Workspace & single mobile native library (`libkloda_core`) + `tools/` script consolidation.
3. **Faz V2-3:** Remaining V2 providers (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`), WebDAV folder browser, LAN device discovery (`mDNS`/`Bonjour` + 6-digit PAKE verification code as an optional companion to QR pairing), and **Signaling Upgrade Note:** re-evaluate **Cloudflare Workers Paid (\$5/mo — Durable Objects WebSocket Hibernation)** once ad/revenue stream starts.
