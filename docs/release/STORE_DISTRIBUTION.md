# Kloda Mağaza Dağıtım Rehberi

Bu doküman Kloda uygulamasının 4 mağaza platformu (**Windows Microsoft Store**, **macOS Mac App Store**, **Android Google Play**, **iOS App Store Connect**) için açık kaynak uyumlu paketleme ve dağıtım adımlarını özetler. Tüm kişisel sertifika, anahtar ve ortam değerleri repo dışında (Keychain / Doppler) tutulur.

---

## 1. Windows — Microsoft Store (`MSIX`)

Microsoft Store'a yüklenen `.msix` paketi **imzasız** yüklenir; Microsoft Store sertifikasyonu sırasında paketi kendi sertifikasıyla ücretsiz imzalar.

1. **Partner Center Hesabı:** [partner.microsoft.com](https://partner.microsoft.com) üzerinden bireysel geliştirici hesabı açın ve uygulama adını (`Kloda: Secure Photos & Sync`) rezerve edin.
2. **GitHub Repository Variables (Partner Center → Product Identity değerleri):**
   - `MSIX_PACKAGE_NAME` (örn. `AyhanBulut.Kloda`)
   - `MSIX_PUBLISHER` (`CN=...`)
   - `MSIX_PUBLISHER_DISPLAY_NAME` (örn. `Ayhan Bulut`)
   - `MSIX_DISPLAY_NAME` (isteğe bağlı, varsayılan: `Kloda`)
3. **Doppler (Yerel Windows 11 Derlemesi İçin):**
   - `KLODA_MSIX_PACKAGE_NAME`, `KLODA_MSIX_PUBLISHER`, `KLODA_MSIX_PUBLISHER_DISPLAY_NAME`, `KLODA_MSIX_DISPLAY_NAME` ve `KLODA_REMOTE_SIGNALING_URL` anahtarlarını ekleyin.
4. **Otomatik Paketleme & İndirme (Varsayılan — \$0 / Entra ID Gerekmez):**
   - `npm run release -- --targets windows --bump patch --push` komutu sürümü artırıp `origin`'e gönderdikten sonra `.github/workflows/release-windows.yml` iş akışını tetikler, temiz Windows runner smoke testinin bitmesini bekler, `.msix` paketini yerel `dist/releases/<tarih>/` klasörüne indirir ve **aynı saniye GitHub Actions artifact'ını API ile siler**.
   - *(Opsiyonel — Entra ID mevcutsa)* `--publish-store` bayrağı ile `msstore` CLI doğrudan Partner Center'a **Taslak (`--noCommit`)** yükleme yapar ve GitHub'da artifact bırakmaz (`PARTNER_CENTER_TENANT_ID`, `PARTNER_CENTER_SELLER_ID`, `PARTNER_CENTER_CLIENT_ID`, `PARTNER_CENTER_CLIENT_SECRET` secret'ları + `MSSTORE_PRODUCT_ID` değişkeni).
5. **Yerel Windows 11 Makinede Derleme:**
   ```powershell
   npm run build --workspace @kloda/desktop
   node tools/build-desktop-release.mjs --skip-installer
   doppler run -- npm run package:msix --workspace @kloda/desktop
   ```
6. **Teknik Not (AppContainer / VFS):** `installation_windows_path.rs` (`GetCurrentPackageFamilyName`) ve `desktop-profile.ts` (`isMsixLocalCacheRedirect`), MSIX çalışırken depolama kökünü otomatik olarak `%LOCALAPPDATA%\Packages\<PFN>\LocalCache\Local\com.kloda.desktop` altına yönlendirir.

---

## 2. macOS — Mac App Store (`MAS`)

Mac App Store **App Sandbox (`com.apple.security.app-sandbox`)** zorunlu kılar.
- `apps/desktop/electron/runtime/security-bookmarks.ts`, kullanıcının seçtiği klasörler için macOS **Security-Scoped Bookmarks** kaydeder ve her açılışta geri yükler.
- `apps/desktop/build/macos-mas.entitlements.plist` ve `macos-mas-inherit.entitlements.plist` App Sandbox + yerel ağ + kullanıcı seçili dosya/bookmark yetkilerini tanımlar.

1. **Apple Developer Portal Hazırlığı:**
   - **Certificates:** `Apple Distribution` + `3rd Party Mac Developer Installer` sertifikalarını Keychain'e yükleyin.
   - **Provisioning Profile:** `com.kloda.desktop` App ID için **Mac App Store Provisioning Profile** (`.provisionprofile`) indirin.
2. **İmzalı `.pkg` Üretimi:**
   ```bash
   npm run build --workspace @kloda/desktop
   export KLODA_MAS_TEAM_ID="<APPLE_TEAM_ID>"
   export KLODA_MAS_PROFILE="/path/to/kloda-mas.provisionprofile"
   export KLODA_MAS_APP_SIGN_IDENTITY="Apple Distribution: Ayhan Bulut (<APPLE_TEAM_ID>)"
   export KLODA_MAS_INSTALLER_SIGN_IDENTITY="3rd Party Mac Developer Installer: Ayhan Bulut (<APPLE_TEAM_ID>)"
   npm run package:mas --workspace @kloda/desktop
   ```
   - Çıktı: `apps/desktop/dist/release/mas/Kloda-1.X.X-mas-arm64.pkg`
   - Yükleme: **Transporter** veya `xcrun altool --upload-app -f <pkg_path> -t macos ...`
   - *(Önerilen)* Yerel git-dışı `release.local.json` yapılandırması ile bu değişkenleri tanımlayıp `npm run release -- --targets macos --bump patch` çalıştırabilirsiniz. İsteğe bağlı olarak Developer ID imzalı ve notarize edilmiş `.dmg` çıktısı da eklemek için sonuna `--with-dmg` bayrağını ekleyin (`KLODA_MAC_*` + `KLODA_NOTARY_PROFILE`).

---

## 3. Android — Google Play (`.aab`)

Android sürümü `apps/mobile` (`com.kloda.app`) üzerinden derlenir ve masaüstünden bağımsız sürüm hattını takip eder (`apps/mobile/app.json`, `apps/mobile/package.json`, `versionCode` / `versionName`).

1. **Doppler Anahtarları (repo dışında tutulur):**
   - İmzalama: `KLODA_ANDROID_KEYSTORE`, `KLODA_ANDROID_STORE_PASSWORD`, `KLODA_ANDROID_KEY_ALIAS`, `KLODA_ANDROID_KEY_PASSWORD`
   - Ağ & Reklam: `KLODA_REMOTE_SIGNALING_URL`, `ADMOB_ANDROID_APP_ID`, `EXPO_PUBLIC_ADMOB_ANDROID_INTERSTITIAL_ID`
2. **Kontroller & Paketleme:**
   - Orkestratör (önerilen):
     ```bash
     npm run release -- --targets android --bump patch
     # İsteğe bağlı doğrudan test .apk çıktısı ile:
     npm run release -- --targets android --bump patch --with-apk
     ```
   - Yapılan otomatik kontroller: `tools/render-doppler-configs.mjs`, `tools/build-native-android.mjs`, `:native:testDebugUnitTest`, **16 KB ELF hizalama** (`python3 tools/check-android-elf-alignment.py`), imzalı `bundleRelease` (ve opsiyonel `assembleRelease` + `tools/check-android-apk.py`).
3. **Google Play Notu:** Kapalı Test'te (Closed Testing) `versionCode +1` ile yeni `.aab` yüklemek 14 günlük test sayacını sıfırlamaz.

---

## 4. iOS — App Store Connect (`.xcarchive`)

iOS sürümü Android ile ortak mobil sürüm numarasını (`1.X.X`) kullanır; `CURRENT_PROJECT_VERSION` (build number) her yüklemede `+1` artar.

1. **Doppler Anahtarları (repo dışında tutulur):**
   - `APPLE_TEAM_ID`, `KLODA_REMOTE_SIGNALING_URL`, `ADMOB_IOS_APP_ID`, `EXPO_PUBLIC_ADMOB_IOS_INTERSTITIAL_ID`
2. **Kontroller & Arşivleme:**
   - Orkestratör (önerilen):
     ```bash
     npm run release -- --targets ios --bump patch
     ```
   - Yapılan otomatik kontroller: `tools/render-doppler-configs.mjs`, `tools/build-native-ios.mjs`, arşiv öncesi ve sonrası `node tools/verify-ios-release.mjs` (`UIScene`, gömülü signaling URL, test CA temizliği).
   - Çıktı: `/tmp/Kloda-iOS.xcarchive` — **Xcode Organizer** veya **Transporter** ile App Store Connect'e gönderilir.

---

## 5. Tek Komutlu Hibrit Sürüm Orkestratörü (`npm run release`)

Günlük commit'lerde sürüm artırılmaz; sürüm yalnızca mağaza paketi çıkarırken güncellenir:

```bash
# Planı değiştirmeden önizle:
npm run release -- --targets all --bump patch --dry-run

# Android (yerel) + Windows MSIX (CI, sürüm dosyalarını commit+push edip derle ve artifact'ı anında sil):
npm run release -- --targets android,windows --bump patch --push

# Yalnızca JS/UI değiştiyse native Rust derlemesini atla:
npm run release -- --targets android --bump none --skip-native

# macOS MAS (.pkg) yanına Developer ID imzalı + notarize edilmiş .dmg de üret:
npm run release -- --targets macos --bump none --with-dmg
```

- `--push` verilmeden `windows` hedefi çalıştırılırsa `tools/release.mjs`, `apps/desktop/package.json` üzerinde commit/push edilmemiş değişiklik olup olmadığını kontrol eder ve eski sürümden MSIX basılmasını otomatik engeller.
