# CURRENT — V1 Release Execution Status (13.12.2026)

Single active status tracker. Rules & locked decisions: root [AGENTS.md](../../AGENTS.md).
Historical Faz3 manifests, evidence, and OpenCode files are archived under `.local-evidence/evidence-archive-2026-11-25/`.

- **Tamamlanan V1 Temeli:** Faz V1-0..V1-7 (V1 sağlayıcı görünürlüğü, WebDAV kök/`MKCOL`, `AfterFirstUnlock`, OneDrive & Yandex Disk, `.media` → okunabilir dosya düzeni, macOS/Android 1.0.0 release paketleri, WebRTC/TURN Uzak PC + hücresel ayarı) ve 06.12.2026 yayın-öncesi geliştirme paketleri (güvenlik/cron sertleştirme, iOS Keychain temizliği, çökme raporlama, AGPLv3/yasal belgeler/SBOM, AdMob interstitial, Android UI düzeltmeleri, `my-module` → `native`) tamamlandı. *(Kalan dış konsol adımları: `pod install` yerel ağda, `wrangler deploy`, gerçek AdMob kimlikleri, Apple DSA onayı sonrası TestFlight Beta Review & [v1-ios-testflight-checklist.md](./v1-ios-testflight-checklist.md) donanım testi.)*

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

## iOS Testleri & Android Parite Planı (10.12.2026)

Windows (`MMHA`) ile eşleştirilmiş iOS Simulator (`iPhone 17 Pro`) üzerinden yürütülecek sıralı düzeltme ve doğrulama planı *(Not: geçici 3 simülatör dosyası — `KlodaPairingSession.swift` içindeki `#if targetEnvironment(simulator)` kaldırmaları, `identity_macos.rs`, `installation_files.rs` — testler bitene kadar commit edilmeden tutulur; test sonunda `identity_macos.rs` ve `installation_files.rs` `git checkout` ile geri alınır, `KlodaPairingSession.swift` içinde ise kalıcı `resetLocalPairing` korunarak yalnızca `#if` simülatör korumaları geri yüklenir + `node tools/build-native-ios.mjs` çalıştırılır)*:

1. [x] **iOS Photos canlı toplam bayt / öğe ilerlemesi:** *(6. maddede özel `fileSize` KVC çağrısı kaldırıldığı için Dosyalar'da resmi baytlar, Fotoğraflar'da sabit toplam üzerinden `X / N` öğe ilerlemesi `0 / 401 → 28 / 401` kullanılır.)*
2. [x] **iOS Photos deterministik sıralama:** `IosPhotosSource.assets()` içindeki `PHAsset.fetchAssets` çağrısına `PHFetchOptions` (`creationDate` sıralaması) ekleyerek karışık aktarımı gidermek. *(Not: `67d47ee4-...jpg` UUID isimleri Kloda hash'i değil, iOS Photos'taki gerçek `originalFilename` değeridir.)*
3. [x] **Aktivite ekranı tekrarlayan hata/durum sadeleştirmesi:** `activity-page.tsx` içinde `queue.run` ile `queue.automaticRun` anlamsal faz eşleştirmesiyle tek özet satırda birleştirildi, `automatic_unavailable` engelleyici hata olmaktan çıkarıldı (`home-status.ts`), `denied` taşkını (`IosPhotosRunner.swift`) engellendi.
4. [x] **iOS SMB / SFTP / FTPS canlı bayt ilerlemesi (Android `9f015ec0` paritesi):** `IosSmbQueue.swift`, `IosSftpQueue.swift` ve `IosFtpsQueue.swift` içine `IosWebDavQueue.swift` / Android'deki gibi canlı `completedBytes` / `totalBytes` raporlaması eklemek.
5. [x] **iOS ön planda anında `resumeAutomatic` paritesi (`c906ab44`):** `IosAutomaticCoordinator.resume()` çağrısının ön plandayken aktarımı beklemeden başlatmasını doğrulayıp Android ile eşitlemek.
6. [x] **Takılan / okunamayan dosya atlama, `resetLocalPairing` & iCloud/kesintisiz aktarım akışı (iOS V1):**
   - `IosPhotosSource.swift` içinden özel `fileSize` KVC çağrısı kaldırıldı; `resourceList` yalnızca orijinal medya kaynaklarını (`.photo`, `.video`, `.audio`, `.alternatePhoto`, `.pairedVideo` — Live Photo tamlığı zorunlu) alacak şekilde düzeltildi; `.limited` izni `photo_limited_access` olarak ayrıldı.
   - **Seçenek C (PC-özel, kuyruk başına onaylı, ön plan iCloud):** İlk geçiş `isNetworkAccessAllowed = false` ile yalnızca cihazdakileri yedekler; `.networkAccessRequired` öğeler donmuş onaylı kuyrukta tutulur ve hem Ana Sayfa'da (`home-icloud-banner.tsx`) hem `activity-page.tsx` içinde sakin bilgi kartı + **`[iCloud orijinallerini de yedekle]`** aksiyonu gösterilir.
   - **`continuity_lost` kurtarma + hızlı iCloud hatası:** `resetLocalPairing` (iOS + Android + `PairingModal`) eklendi; erişilemeyen iCloud'da 3 ardışık hatada `icloud_unavailable` ile hızlı durma ve `onIdle` üzerine yazma engeli eklendi.
   - **Kesinti & güvenlik korumaları:** Ön planda `isIdleTimerDisabled = true` (duraklat/bitişte `false`), `export()` öncesi aynı hedef + sürüm için doğrulanmış tüm kaynaklar tamsa erken atlama, `NWPathMonitor` Wi-Fi düşüşünde anında `cancelDataRequest`, `thermalState >= .serious` duraklatma, yazarken disk tabanı (`150 MB`) + `ENOSPC` kısmi dosya temizliği ve yalnızca geçici öğe hatalarında sonda 1 tekrar.
7. [x] **iOS Arka Plan Aktarım Testi:** Ön plandan arka plana geçiş (`uiInactive()` → `files.pause()`) ve geri dönüş (`uiActive()`) yaşam döngüsü Simulator üzerinde doğrulandı; `lldb` ile `_simulateLaunchForTaskWithIdentifier("com.kloda.app.backup.processing")` çağrıldığında Simulator `dasd` servisinin `BGProcessingTaskRequest` kaydını `.unavailable` (`automatic_unavailable`) ile reddettiği gözlendi (gerçek `BGTaskScheduler` zamanlaması fiziksel cihaz TestFlight kontrol listesinde).
8. [x] **iOS Protokol & Bulut Testleri:** Yerel sözleşme/birim testleri (`test-ios-webdav-journal.py`, `test-ios-sftp-contracts.py`, `test-ios-ftps-contracts.py`, `cloud-destinations.spec.ts`, `connections/*`, `webdav-backups`/`sftp`/`ftps`/`smb` Jest paketleri) geçti; V1 görünürlüğü, `KlodaSyncRuntime.podspec` bayrakları ve 4 protokol kuyruğunda (`WebDAV`/`SMB`/`SFTP`/`FTPS`) canlı bayt ilerlemesi doğrulandı (canlı harici OAuth/SMB/SFTP/FTPS ağ oturumları fiziksel cihaz / canlı hesap adımında).
9. [x] **iOS Live Activity Kod Doğrulaması:** `IosLiveActivityStatus.swift` (`syncing` fazının `automaticError` / `errorCode` öncesine alınması, `automatic_unavailable` engelleyici hatadan çıkarılması, çoklu `others` hedef desteği), `IosLiveActivity.swift` (`resume(foreground: true)` ve `SMB`/`SFTP`/`FTPS`/bulut hedeflerinin `observe()` içine eklenmesi) ve `with-live-activity.cjs` + `KlodaLiveActivity.strings` (`en`/`tr`/`de`) sağlayıcı anahtarları düzeltilip `xcodebuild` ile derlendi.

## Post-V1 Queued Roadmap (V1.1 / V2)

- **V1.0.1 — Mobil UI & Metin Düzeltmeleri:**
  - Ana Sayfa (`Durum`) hedef ikonlarında bulut sağlayıcıları (`Dropbox`, `OneDrive`, `Nextcloud`, `Yandex Disk`) için genel bulut ikonu yerine `ProviderIcon` bileşeni gösterilecek.
  - `transfer.errors.review_required` uyarı metni yalnızca geri yükleme değil yedekleme çakışması durumunu da kapsayacak şekilde netleştirilecek.
- **V1.1 — iOS İleri PhotoKit & Arka Plan İyileştirmeleri (13.12.2026 Kararı):**
  - iOS Sınırlı Erişim (`Limited Access`) desteği ve sayacın yanında bilgilendirme metni (`Kloda yalnızca izin verdiğiniz fotoğrafları görebiliyor`).
  - `PHCloudIdentifier` ile telefon değişikliğinde aday eşleştirme ve çapraz cihaz hash doğrulama.
  - iOS 26+ kullanıcı başlatmalı `BGContinuedProcessingTask` ile arka planda iCloud indirme desteği (ve iOS arka plan Keychain yolunun ayrıca doğrulanması).
  - Android PC hedefi için `blocked` öğelerde "Atla / Yeniden dene" ekranı; NAS/bulut ("Aktarıldı") ile PC ("Bütünlüğü doğrulandı") durum etiketi ayrımı.
  - Fiziksel iPhone kabul kriteri notları: Wi-Fi kaybında iptal isteği + yeni indirme başlatmama + kısmi staging temizliği; düşük alanda yeniden ölçüm güvenlik tabanının üstündeyse küçüklere devam; ciddi ısınma ayrı test edilir.
- **V1.1 — Fast Resume (skip unchanged re-hashing):** Skip re-reading/SHA-256 hashing (`currentDigest`) for already-completed photos whose `queued_source_file.revision` (`date_modified` + `size_bytes`) has not changed, so resuming multi-GB libraries jumps to new items in seconds instead of re-hashing existing GBs.
- **V1.1 — Offline PC Fast-Fail & Connecting/Retry UI State:** Skip the 20s TURN fallback stage in `packages/pairing-native/src/remote_phone.rs` when STUN signaling receives zero answer from an offline PC (preventing ~40s per failed attempt), and separate `connecting` / `retry_wait` (60s backoff while worker stays alive) from active `syncing` ("Yedekleniyor") in `home-status.ts` / `home-page.tsx` so an unreachable PC never looks like an active transfer.
- **V1.1 — Mobile Onboarding & Desktop Download Guidance:** Replace the first-launch `intro` visual/illustration with a cleaner design, and add Kloda Desktop (`macOS` / `Windows`, `kloda.app`) download + one-tap Share/Copy link guidance in `pairing`/`computer`/`PairingModal`, `connections` (empty PC state), `intro`/`setup` (3-step PC flow), and `settings` (`TR`/`EN`/`DE`).
- **V1.1 Providers & Packaging:** Google Drive (with OAuth brand verification), Amazon S3 / S3-Compatible, and Linux Desktop.
1. **Faz V2-1:** Common Native Backup Engine (`kloda-native-sync`) — collapse ~300 duplicated Kotlin/Swift protocol files into one shared Scheduler/Job/Journal/Restore engine + thin `TransportAdapter`s.
2. **Faz V2-2:** Unified Rust Cargo Workspace & single mobile native library (`libkloda_core`) + `tools/` script consolidation.
3. **Faz V2-3:** Remaining V2 providers (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`), WebDAV folder browser, LAN device discovery (`mDNS`/`Bonjour` + 6-digit PAKE verification code as an optional companion to QR pairing), and **Signaling Upgrade Note:** re-evaluate **Cloudflare Workers Paid (\$5/mo — Durable Objects WebSocket Hibernation)** once ad/revenue stream starts.
