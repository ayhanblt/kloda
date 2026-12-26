# LESSONS — V1 Saha Dersleri & V2 Regresyon Koruma Listesi

V2 refactor'larında (`libkloda_core`, `kloda-native-sync`, performans çalışmaları) **geri bozulmaması gereken** somut teknik tuzaklar.

## 1. Windows Desktop
- **TPM 2.0 kapalı / sanal cihazlar:** `windows_software_ksp` + DPAPI fallback korunmalı; yalnızca donanım TPM'e bağımlı kod yazılmamalı.
- **Geniş-grup üst dizin ACL & MSIX Firewall:** Kullanıcı üst dizin ACL kontrolü ve MSIX `windows.firewallRules` (`Profile="all"`) kaldırılmamalı.
- **Store güncellemesinde kapanış:** Electron `window.on('session-end')` + `RegisterApplicationRestart` davranışı korunmalı.
- **MSVC derleme kontrolü:** `#[cfg(target_os = "windows")]` Rust kodunda her `windows-sys` import'u ve feature (`NET_LUID_LH` vb.) `Cargo.toml` ve mevcut modüllerle doğrulanmalı; macOS runner bu blokları typecheck etmez.
- **SignPath Foundation:** İlk başvuru yaygınlık yetersizliği nedeniyle reddedildi; doğrudan `.exe`/`.dmg` dağıtımı ertelendi (Microsoft Store & Mac App Store öncelikli).

## 2. iOS Mobile
- **`PhotosUI` framework podspec linki:** `PHPhotoLibrary.shared().presentLimitedLibraryPicker` Objective-C kategorisi olduğu için `KlodaSyncRuntime.podspec` içinde `Photos` ve `PhotosUI` mutlaka listelenmeli; aksi hâlde çalışma anında `doesNotRecognizeSelector:` ile çöker.
- **`UIScene` yaşam döngüsü:** iOS 26+ / 27 uyumluluğu için her Release archive öncesi/sonrası `node tools/verify-ios-release.mjs` geçilmeli.
- **App Store Guideline `5.1.1(iv)`:** Sistem izin diyaloğu öncesi özel ekranlarda `"Allow access"` / `"Allow camera"` gibi yönlendirici buton etiketleri reddedilir; nötr `"Continue"` / `"Devam et"` / `"Weiter"` kullanılmalı, izin reddedildiğinde `Linking.openSettings()` sunulmalı ve `Info.plist` açıklamaları açıklayıcı olmalı.

## 3. Android Mobile
- **16 KB ELF hizalama:** Google Play gereksinimi için tüm 4 ABI (`arm64-v8a`, `armeabi-v7a`, `x86_64`, `x86`) `python3 tools/check-android-elf-alignment.py` kontrolünden geçmeli.
- **`files_job` SQLite trigger'ları:** `retain_files_job` satır silmeyi, `immutable_files_job` ise `completed -> non-completed` geçişini engeller. Kullanıcı tarafından atlanan `blocked` öğeler silinmez veya `completed` yapılmaz; `state = 'skipped'` kullanılır.
- **Zaman damgası tuzakları (`backupSince` vb.):**
  - Android `MediaStore` `DATE_TAKEN` **ms**'dir ama ekran görüntüsü/WhatsApp öğelerinde sıkça `NULL`/`0` gelir; `DATE_MODIFIED` ve `DATE_ADDED` **saniye**dir (`* 1000` gerekir).
  - SAF `COLUMN_LAST_MODIFIED` **ms**'dir; `<= 0` dönen sağlayıcılarda dosya sessizce atlanmamalıdır.
  - iOS'ta `PHFetchOptions.predicate` `nil` tarihli öğeleri düşürür; filtre Swift tarafında `asset.creationDate ?? asset.modificationDate` ile yapılmalıdır.
- **Google Play 14 günlük kapalı test:** İlk tur *"More testing required"* ile dönebilir. Yeni 12 testçi aramak yerine aynı kanalda güncelleme (`versionCode +1`), düzenli açılış ve Play Store özel geri bildirimi toplanmalıdır.

## 4. Ağ & Desktop Receiver
- **Mesh / çapraz alt ağ LAN:** Wi-Fi `httpProxy`, `generation` ve `.1` gateway gevşetmeleri korunmalı (`192.168.1.x` ↔ `192.168.68.x` saha doğrulaması).
- **Offline PC fast-fail:** STUN/sinyalleşme yanıtı yoksa 20 sn TURN fallback beklenmemeli; UI'da `connecting` ve `retry_wait` durumları aktif `syncing` durumundan ayrı gösterilmeli.
- **`revoked` / eski kapsam işlemleri:** `receiver_activity.rs` içinde `file_operations` sorgusu `backup_scopes` ile `LEFT JOIN` edilmeli; eşleşmesi veya klasör izni iptal edilmiş cihazların tamamlanmamış kayıtları `"receiving"` / `"Aktif"` değil `"interrupted"` (`Yarım kaldı`) dönmelidir.
- **`KLODA_REMOTE_SIGNALING_URL` derleme zamanı gömülmesi:** `packages/pairing-native/src/remote_config.rs` signaling adresini `option_env!("KLODA_REMOTE_SIGNALING_URL")` ile derleme zamanında alır; boş kalırsa telefon hücresel/uzak erişimde sessizce `lan_unavailable` döner ve Desktop signaling'e bağlanmaz. Tüm native derlemeler (Android/iOS/macOS yerel: `doppler run --project kloda --config dev_personal -- ...`; Windows CI: `vars.KLODA_REMOTE_SIGNALING_URL`) bu değişkenle yapılmalı ve release gate'ler (`verify-macos-release.mjs`, `verify-ios-release.mjs`, `check-android-apk.py`) gömülü URL doğrulamasından geçmelidir.

## 5. Çapraz Platform Köprü & Kod Standartları
- **Expo `AsyncFunction` argüman eşliği:** JS, Kotlin ve Swift arasında argüman sayıları birebir aynı tutulmalı.
- **Dosya boyutu sınırları:** `.ts`/`.tsx` için ESLint 300 effective line, `.rs` için `node tools/check-rust-size.mjs` 300 nonblank line sınırı korunmalı.
- **NativeWind v4:** `expo-image` gibi üçüncü taraf bileşenlerde boyutlandırma `className` yerine açık `style` ile verilmeli.
