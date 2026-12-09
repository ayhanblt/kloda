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
  - Desktop (`kloda_pairing.node`), Android (4 ABI), ve iOS (`KlodaPairingNative.xcframework` + `KlodaSftpNative.xcframework`) Release ikilileri yeniden derlendi; `THIRD_PARTY_NOTICES.md`, `tools/build-desktop-release.mjs` ve B2 fixture-CA (`nm`/`llvm-nm`) doğrulama kapısı (`tools/verify-v1-release.mjs` → `V1_RELEASE_VERIFICATION_PASS`) doğrulandı.
  - **Tamamlanan Release Paketleri (02.12.2026 — Faz V1-7 dahil):**
    - macOS Desktop `1.0.0` (`com.kloda.desktop`): `Developer ID Application: Ayhan Bulut (<APPLE_TEAM_ID>)` ile imzalandı, Apple Notarization + `stapler` doğrulamasından geçti (`Kloda.app`, `Kloda-1.0.0-macos-arm64.dmg` `143M` ve `Kloda-1.0.0-macos-arm64.zip` `128M`, Gatekeeper `source=Notarized Developer ID`).
    - Android `1.0.0`: Ana ekran adı `Kloda` güncellenmiş, upload keystore ile imzalı `app-release.apk` (`182M`) ve `app-release.aab` (`141M`) üretildi.
    - iOS `1.0.0`: Simulator (`Release`, `arm64`, iPhone 17 Pro) doğrulandı; gerçek cihaz (`KlodaPairingSession.swift`) ve UI güncellemeleri sonrası `1.0.0 (4)` App Store Connect'e yüklendi.
  - **Kalan Release Adımları:** Aşağıdaki güvenlik/çökme/AdMob/Android UI ve yasal dokümantasyon adımları sonrası mobil/masaüstü derleme yenilemesi, Apple **DSA (Digital Services Act)** incelemesi (`In Review` → `Verified`) onaylandığında `KlodaTestExt` (`<TESTFLIGHT_JOIN_URL>`) Beta Review gönderimi, Windows 11 Desktop `1.0.0` paketleme (`Kloda.exe`) ve mağaza yüklemeleri.
- [ ] **Faz V1-6 — 18-Item Physical Device Acceptance (Android, Mac, Windows 11 + iOS Simulator / TestFlight Internal Testing)**
  - **Doğrulanan Android (`SM-S921B`) ↔ macOS (`Kloda.app`) kabulü (01.12.2026):** 2.192+ fotoğraf / ~9 GB canlı aktarım, ekran kapalıyken `AfterFirstUnlock` + `AndroidFilesService` (`dataSync` FGS + `PARTIAL_WAKE_LOCK` + `WifiLock`), bekleyen `queued_source_file` baytları dahil gerçek toplam ilerleme çubuğu ve ön planda anında `resumeAutomatic` başlatması doğrulandı.
  - **Doğrulanan Aşama 1 protokol, bulut ve UI kabulleri (02.12.2026):**
    - Keenetic router WebDAV (`HTTP 412` → `404` doğrulamalı fallback, `cloud-destinations.ts` içinde `webdav` için boş kök `targetPath` desteği), SMB3 LAN şifreli aktarım, SFTP sıfır-kimlikli `"Sunucudan parmak izini getir"` (`probeFingerprint` — `packages/sftp-native` + Android/iOS), FTPS birim testi ve hata çevirileri doğrulandı.
    - Tüm V1 bulut ve protokol hedeflerinde (Android + iOS) okunabilir `Files/`, `Photos/` ve `Photos/.manifests/` dizin yapısı, ref-counted `AndroidFilesService` FGS koruması, fazladan uzaktan tam dosya geri indirmelerinin kaldırılması (final SHA-256 + çakışma kontrolü korunarak), canlı bayt ilerlemesi (`completedBytes`/`totalBytes`), Ana Ekran hedef etiketleri (`Yerel ağ` / `WebDAV` / `Bulut`) ve tüm hedefler için `Duraklat` / `Devam et` / `Şimdi yedekle` kontrolleri doğrulandı.
    - Desktop `Kloda.app` (macOS Developer ID imzalı): V1 sağlayıcı filtreleme (`ConnectionsPage.tsx`), `ProviderIcon.tsx` ve `Tray menüsü` temizliği derlendi ve doğrulandı.
  - iOS işlevsel kabul testleri önce bu Mac üzerinde **Xcode iOS Simulator** ile doğrulanır.
  - Simulator'da doğrulanamayan 4 gerçek iPhone donanım maddesi (**Secure Enclave donanım anahtarı**, **kilitli ekran `AfterFirstUnlock` + `BGProcessingTask`**, **kamera QR tarama**, **Live Activity & FaceID Kurtarma Kodu**) yerel Android/Mac/Windows testlerinden sonra uzak test kullanıcısıyla **TestFlight Internal Testing** üzerinden çalıştırılır.

- [x] **Faz V1-7 — Remote PC Backup (WebRTC DataChannel + Cloudflare Free Worker + TURN + Cellular Toggle)**
  - **Transport & E2EE (`packages/pairing-native`):** `webrtc@0.21.2` (`crypto-ring`, zero OpenSSL/`aws-lc-rs`) DataChannel (`RemoteStream`) wrapping SPKI-pinned `rustls` TLS 1.3 mTLS (`kloda-file/1` only) + `axum`/`hyper` (`RemotePc` / `RemotePhone`), LAN-first (2.5s probe) → WebRTC fallback (`remote_p2p` / `remote_relay`) → auto-return to LAN (30s probe).
  - **Signaling & Abuse Protection (`services/remote-signaling/`):** Live at `<KLODA_REMOTE_SIGNALING_URL>` (D1 `<CLOUDFLARE_D1_DATABASE_ID>`, `0001_init.sql` applied; `CHALLENGE_HMAC_SECRET`, `TURN_KEY_ID`, `TURN_KEY_API_TOKEN` uploaded; `poll` 0 D1 write, 20-min TURN tickets, pair rate-limits, 900 GiB/mo global TURN cap).
  - **Unified Network & Cellular Policy + UI + Releases:** Single `allowCellularBackup` / `kloda.sync.allowCellularBackup` policy (`false` default with data-usage modal); fixed `activity-page.tsx` buttons & duplicate `lan_unavailable` alerts; Desktop remote indicators; rebuilt Desktop/Android/iOS native binaries, passed `verify-v1-release.mjs`, and built signed macOS `Kloda.app` + Android `app-release.apk`/`aab`.

## Next Immediate Step (Tamamlandı — 06.12.2026)

Aşağıdaki 7 yayın-öncesi geliştirme paketi uygulandı ve doğrulandı; yalnızca dış konsol/mağaza ve donanım adımları kaldı:

1. **Güvenlik, Sinyalleşme & Güvenli Depo:**
   - [x] `services/remote-signaling/`: `auth.ts` içinden `FALLBACK_DEV_SECRET` kaldırıldı (`CHALLENGE_HMAC_SECRET` < 16 karakter veya eksikse HTTP `503 service_misconfigured` fail-closed), `db.ts` + `index.ts` içine saatlik `scheduled()` cron temizliği (`cleanupExpiredRecords`) ve `wrangler.toml` içine `[triggers] crons = ["0 * * * *"]` + `[observability]` / `[observability.logs]` eklendi (`npm test` 5/5 geçti). *(Kalan: `wrangler deploy` ile canlı Worker güncellemesi.)*
   - [x] **iOS Sil–Kur Keychain Temizliği:** `apps/mobile/ios/KlodaSecurePhotosSync/AppDelegate.swift` açılışında `kloda.install.sentinel.v1` sentinel ile ilk kurulumda eski Keychain kayıtları temizleniyor.
   - [x] **Uzak PC Erişimi (Cloudflare / TURN) Ayarı:** Rust (`packages/pairing-native` `set_remote_enabled`), Android/iOS native köprüleri + `SettingsPage` ve Desktop (`electron/runtime/` + `DesktopBackground.tsx`) üzerine `TR`/`EN`/`DE` anahtarı eklendi.
2. **Çökme / Hata Raporlama Akışı (Mobil & Desktop):**
   - [x] PII içermeyen tanı temizleyicisi (`crash-report.ts`), `ErrorBoundary` + global hata dinleyicisi ve kullanıcı onaylı önizleme diyaloğu (`mailto:ayhanbulut91@gmail.com` + `https://github.com/ayhanblt/kloda/issues/new`) eklendi (`SettingsPage` → "Sorun Bildir" dahil).
3. **Açık Kaynak Lisans, Yasal Belgeler, README & SBOM:**
   - [x] `LICENSE` (`GNU AGPLv3` + Section 7 Atıf & Menşe Şartı), `NOTICE`, `TRADEMARK.md`, `PRIVACY_POLICY.md` (Cloudflare DPA + GDPR / KVKK Madde 9 + AdMob), `TERMS_OF_USE.md`, `CONTRIBUTING.md` (CLA + DCO), `SUPPORT_POLICY.md`, `README.md`, güncellenmiş `THIRD_PARTY_NOTICES.md` / `legal.ts` ve `tools/generate-sbom.mjs` → `SBOM.cdx.json` oluşturuldu.
4. **AdMob Geçiş (Interstitial) Reklam Entegrasyonu:**
   - [x] `react-native-google-mobile-ads` eklendi (yalnızca Geçiş reklamı, banner yok; Google UMP + iOS ATT rızası; ilk eşleştirme/yedekleme kapısı, 12 dk bekleme süresi, günlük 3 reklam sınırı, yasak ekran/arka plan/aktif yedekleme korumaları ve fail-safe). 3 onaylı tetikleme noktasına bağlandı (manuel yedekleme bitişi, yeni bulut hedefi kurulumu, geri yükleme bitişi). *(Kalan: Mağaza yüklemesi öncesi gerçek AdMob App/Unit ID'lerinin `app.json` + `EXPO_PUBLIC_ADMOB_*` ortam değişkenlerine girilmesi.)*
5. **Android UI Hata Düzeltmeleri:**
   - [x] `SourcePage` tam genişlikli fotoğraf/albüm butonları + albüm ikonu, `SchedulePage` klavyesiz iOS tarzı `WheelTimePicker`, `QrScanner` sol-ikon + tam genişlik hizalama + buton ikonu, `PairingModal` koyu scrim (`bg-black/75`) + `Modal` ve güvenli alan (`SafeAreaInsetsContext`) ile Android navbar üstünde tam görünürlük düzeltildi.
6. **Açık Kaynak Öncesi Dizin Temizliği (`my-module` → `native`):**
   - [x] `apps/mobile/modules/my-module` → `apps/mobile/modules/native` taşındı; 49 aktif dosya güncellendi. *(Not: `apps/mobile/ios` içinde `pod install`, sandbox proxy SSL hatası nedeniyle yerel ağda `cd apps/mobile/ios && pod install` olarak tamamlanmalıdır.)*
7. **Son V1 Yayın & Kabul Adımları (Kalan Dış Adımlar):**
   - Desktop/Android/iOS `pairing-native` ikilileri yeniden derlendi (`verify-v1-release.mjs` → `V1_RELEASE_VERIFICATION_PASS`), `lint` + Desktop Vitest (395/395) + `remote-signaling` (5/5) + Mobile Jest doğrulandı.
   - Kalanlar: `pod install` (yerel ağ), `wrangler deploy`, gerçek AdMob kimlikleri ile Android/iOS/macOS/Windows 11 (`Kloda.exe`) final paketleri, Apple **DSA** onayı sonrası `KlodaTestExt` (`<TESTFLIGHT_JOIN_URL>`) Beta Review + [v1-ios-testflight-checklist.md](./v1-ios-testflight-checklist.md) donanım testi ve mağaza gönderimleri.

## Desktop Mağaza & Dağıtım Güncellemesi (08–09.12.2026)

- **Windows QR / ACL & Kurulum Düzeltmeleri:**
  - `packages/pairing-native/src/installation_windows_security.rs`: `user_directory_inner` üst kullanıcı dizinlerinde (`%LOCALAPPDATA%` ve `com.kloda.desktop`) mevcut kullanıcıyla birlikte güvenilir OS TCB sahipleri `BUILTIN\Administrators` ve `NT AUTHORITY\SYSTEM`'ı kabul edecek şekilde düzeltildi (`is_trusted_user_directory_owner` + birim testi).
  - `apps/desktop/build/kloda-installer.iss`: `runasoriginaluser`, `CloseApplications=force` ve `PrepareToInstall` / `InitializeUninstall` içinde çalışan `Kloda.exe` tray sürecini otomatik kapatan `[Code]` bloğu eklendi.
- **Windows Microsoft Store (`MSIX`) & SignPath Foundation CI/CD:**
  - `packages/pairing-native/src/installation_windows_path.rs` (`GetCurrentPackageFamilyName`) ve `apps/desktop/electron/runtime/desktop-profile.ts` (`isMsixLocalCacheRedirect`) ile MSIX `Packages\<PFN>\LocalCache\Local` uyumluluğu eklendi.
  - `apps/desktop/build/msix/` (`AppxManifest.xml` + Store PNG asset'leri), `tools/build-windows-msix.mjs` (Doppler + GitHub Variables üzerinden kimlik yükleme) ve `.github/workflows/release-windows.yml` (Windows `.exe` + Store `.msix` derleme, SignPath imzalama kancası, `publish-release` ile otomatik GitHub Release + `SHA256SUMS.txt` güncelleme) eklendi ve canlı doğrulandı (`v1.0.0` + `kloda.app` dinamik `releases/latest` SHA-256 eşleşmesi doğrulandı).
  - **SignPath Foundation:** Açık kaynak ücretsiz kod imzalama başvurusu (`signpath.org/apply`) gönderildi (onay bekleniyor; onaylanınca `SIGNPATH_*` GitHub Secrets/Variables girilip `submit_signpath: true` ile imzalı `.exe` üretilecek).
  - **Microsoft Partner Center:** Product Identity alındı, `.msix` üretildi; mağaza listeleme dilleri (`EN`/`TR`/`DE`) tamamlanıp gönderim yapılacak.
- **macOS App Store (`MAS`):**
  - `apps/desktop/electron/runtime/security-bookmarks.ts` (+ `pairing.ts`, `runtime.ts`, `main.ts`) ile App Sandbox kalıcı Security-Scoped Bookmarks desteği eklendi (`401/401` desktop test geçti).
  - `apps/desktop/build/macos-mas*.entitlements.plist` ve `tools/build-macos-mas.mjs` eklendi; `Apple Distribution` + `3rd Party Mac Developer Installer` + `Kloda_Desktop_Mac_App_Store.provisionprofile` ile imzalı `Kloda-1.0.0-mas-arm64.pkg` (`127 MB`) üretilip doğrulandı ve Transporter üzerinden App Store Connect'e (`Kloda: Masaüstü Yedekleme`) yüklendi.
- **Yasal Belgeler & `kloda.app` Senkronu:**
  - `PRIVACY_POLICY.md`, `TERMS_OF_USE.md`, `SUPPORT_POLICY.md`, `docs/DOCUMENTATION.md` ve `docs/release/STORE_DISTRIBUTION.md` Mac App Store / Microsoft Store reklamsız masaüstü açıklamalarıyla güncellendi; `kloda.app` web sitesi de buna ve dinamik `releases/latest` API'sine geçirildi.
- **Kalan Dış Adımlar (Desktop Mağazaları):**
  - Microsoft Partner Center `EN`/`TR`/`DE` listeleme tamamlanıp `.msix` incelemeye gönderilecek.
  - App Store Connect (`Kloda: Masaüstü Yedekleme`) mağaza bilgileri tamamlanıp yüklenen `.pkg` build'i seçilerek incelemeye gönderilecek.
  - SignPath Foundation onayı gelince `SIGNPATH_*` secret/variable'ları eklenip `release-windows.yml` (`submit_signpath: true`, `publish_release: true`) çalıştırılacak.

## Post-V1 Queued Roadmap (V1.1 / V2)

- **V1.0.1 — Mobil UI & Metin Düzeltmeleri:**
  - Ana Sayfa (`Durum`) hedef ikonlarında bulut sağlayıcıları (`Dropbox`, `OneDrive`, `Nextcloud`, `Yandex Disk`) için genel bulut ikonu yerine `ProviderIcon` bileşeni gösterilecek.
  - `transfer.errors.review_required` uyarı metni yalnızca geri yükleme değil yedekleme çakışması durumunu da kapsayacak şekilde netleştirilecek.
- **V1.1 — Fast Resume (skip unchanged re-hashing):** Skip re-reading/SHA-256 hashing (`currentDigest`) for already-completed photos whose `queued_source_file.revision` (`date_modified` + `size_bytes`) has not changed, so resuming multi-GB libraries jumps to new items in seconds instead of re-hashing existing GBs.
- **V1.1 — Offline PC Fast-Fail & Connecting/Retry UI State:** Skip the 20s TURN fallback stage in `packages/pairing-native/src/remote_phone.rs` when STUN signaling receives zero answer from an offline PC (preventing ~40s per failed attempt), and separate `connecting` / `retry_wait` (60s backoff while worker stays alive) from active `syncing` ("Yedekleniyor") in `home-status.ts` / `home-page.tsx` so an unreachable PC never looks like an active transfer.
- **V1.1 — Mobile Onboarding & Desktop Download Guidance:** Replace the first-launch `intro` visual/illustration with a cleaner design, and add Kloda Desktop (`macOS` / `Windows`, `kloda.app`) download + one-tap Share/Copy link guidance in `pairing`/`computer`/`PairingModal`, `connections` (empty PC state), `intro`/`setup` (3-step PC flow), and `settings` (`TR`/`EN`/`DE`).
- **V1.1 Providers & Packaging:** Google Drive (with OAuth brand verification), Amazon S3 / S3-Compatible, and Linux Desktop.
1. **Faz V2-1:** Common Native Backup Engine (`kloda-native-sync`) — collapse ~300 duplicated Kotlin/Swift protocol files into one shared Scheduler/Job/Journal/Restore engine + thin `TransportAdapter`s.
2. **Faz V2-2:** Unified Rust Cargo Workspace & single mobile native library (`libkloda_core`) + `tools/` script consolidation.
3. **Faz V2-3:** Remaining V2 providers (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`), WebDAV folder browser, LAN device discovery (`mDNS`/`Bonjour` + 6-digit PAKE verification code as an optional companion to QR pairing), and **Signaling Upgrade Note:** re-evaluate **Cloudflare Workers Paid (\$5/mo — Durable Objects WebSocket Hibernation)** once ad/revenue stream starts.
