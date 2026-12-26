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
- **Simulator açma & Keychain entitlement kuralı (Xcode 27+):** Simulator arayüzü `/Applications/Xcode.app/Contents/Applications/DeviceHub.app` üzerindendir (`open -a Simulator` çalışmaz). Simulator derlemelerinde **asla `CODE_SIGNING_ALLOWED=NO` geçilmemelidir**; aksi hâlde `linker-signed` ad-hoc çıktı Keychain entitlement'larını kaybeder ve `SecItemCopyMatching` `-34018` (`webdav_storage`) hatası üretir. Her zaman `-destination 'id=<BOOTED_UDID>' ARCHS=arm64 ONLY_ACTIVE_ARCH=YES` ile derlenip `xcrun simctl install booted ... && xcrun simctl launch booted com.kloda.app` ile doğrudan ajan tarafından kurulup açılmalıdır.
- **Simülatör yerel PC eşleştirme / manuel QR (`.local-dev/sim-pair.sh`):** Git dışı tutulan (`.git/info/exclude`) `.local-dev/sim-pair.sh on|off|status` betiği yalnızca yerel geliştirme sırasında `KLODA_LOCAL_SIM_PAIR_DEV_ONLY` yamasını uygular ve yalnızca `ios-arm64-simulator` `libkloda_core.a` dilimini yeniden derler (gerçek cihaz `ios-arm64` dilimine dokunmaz). Her commit, push veya Release derlemesi öncesinde mutlaka `.local-dev/sim-pair.sh off` çalıştırılarak yamanın kapatıldığı (`status` → tümü `OFF`) doğrulanmalıdır.
- **XCFramework / DerivedData önbelleği & `ARCHS=arm64`:** `KlodaCore.xcframework` yeniden üretildiğinde `DerivedData/.../XCFrameworkIntermediates/KlodaSyncRuntime` temizlenmezse Xcode eski `.a` dosyasını bağlar. Ayrıca `generic/platform=iOS Simulator` hedeflerinde `ARCHS=arm64 ONLY_ACTIVE_ARCH=YES` verilmezse CocoaPods `select_slice` `arm64`-only `ios-arm64-simulator` dilimini atlar.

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
- **Mobil form ipuçları & klavye standardı:** Uzun alan açıklamaları input altına paragraf olarak değil `FieldLabel` `(i)` tooltip'ine (`info` prop + `accessibilityHint`) konmalıdır. Klavye açıldığında `MobileShell` yüzen alt tab bar'ı gizlemeli; `MobileSurface` Android'de `adjustResize` ile çakışmaması için `KeyboardAvoidingView`'ı devre dışı bırakmalı (`enabled={Platform.OS === 'ios'}`), iOS'ta ise `automaticallyAdjustKeyboardInsets` olmadan `behavior="padding"` + `keyboardVerticalOffset={insets?.top ?? 0}` kullanmalıdır.
- **Ortak Cargo Workspace & `rustup` kuralı:** Bu makinede Homebrew `cargo` `libllhttp.9.4.dylib` hatası verebildiğinden tüm Cargo komutları kök `Cargo.toml` üzerinden `rustup run 1.99.0 cargo ...` ile çalıştırılmalı; kök `/target/` `.gitignore`'da tutulmalıdır.
- **Oturum yeniden kullanımı & Pre-ACK retry kuralları (SFTP/SMB/FTPS):** Her dosya öncesi `snapshot` FD'si `dup()` edilip Rust tarafında `seek(0)`/`rewind()` yapılmalı; yalnızca wire ACK hiç gelmeden dönen transport hatasında tek seferlik retry (`alreadyInserted`, `allowPreAckRetry`) uygulanmalı ve `markIssue` SQL'i `COALESCE(issue, ?)` ile iç hata kodunu korumalıdır.
