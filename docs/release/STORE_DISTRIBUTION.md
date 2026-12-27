# Kloda Masaüstü Mağaza Dağıtım Rehberi

Bu doküman Kloda Desktop (`1.X.X`) uygulamasının **Windows (Microsoft Store MSIX)** ve **macOS (Mac App Store)** dağıtım adımlarını özetler.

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
   - Doppler'a `KLODA_MSIX_PACKAGE_NAME`, `KLODA_MSIX_PUBLISHER`, `KLODA_MSIX_PUBLISHER_DISPLAY_NAME` ve isteğe bağlı `KLODA_MSIX_DISPLAY_NAME` anahtarlarını ekleyin.
4. **Otomatik Paketleme & İndirme (Varsayılan — \$0 / Entra ID Gerekmez):**
   - `npm run release -- --targets windows --bump patch` komutu GitHub Actions (`release-windows.yml`) iş akışını tetikler, temiz Windows runner smoke testinin bitmesini bekler, `.msix` paketini yerel `dist/releases/<tarih>/` klasörüne indirir ve **aynı saniye GitHub Actions artifact'ını API ile siler**.
   - *(Opsiyonel — Entra ID mevcutsa)* `--publish-store` bayrağı ile `msstore` CLI doğrudan Partner Center'a **Taslak (`--noCommit`)** yükleme yapar ve GitHub'da artifact bırakmaz. Bunun için GitHub Actions → **Settings → Secrets and variables → Actions** altına:
     - **Secrets:** `PARTNER_CENTER_TENANT_ID`, `PARTNER_CENTER_SELLER_ID`, `PARTNER_CENTER_CLIENT_ID`, `PARTNER_CENTER_CLIENT_SECRET`
     - **Variable:** `MSSTORE_PRODUCT_ID` (Partner Center Product ID, örn. `9N...`)
5. **Paketleme Komutları:**
   - **Tek komutlu hibrit orkestratör (önerilen):**
     ```bash
     npm run release -- --targets windows --bump patch
     # veya birden fazla hedef:
     npm run release -- --targets android,ios,macos,windows --bump patch
     # Entra ID varsa doğrudan Partner Center Taslak yükleme:
     npm run release -- --targets windows --bump patch --publish-store --watch
     ```
   - **CI üzerinden manuel:** GitHub Actions → **Windows Store MSIX Release** (`release-windows.yml`) iş akışını `version_msix` (`1.X.X.0`) ile tetikleyin veya `windows-v*` etiketi (`git tag windows-v1.X.X`) gönderin.
   - **Yerel Windows 11 makinede:**
     ```powershell
     npm run build --workspace @kloda/desktop
     node tools/build-desktop-release.mjs --skip-installer
     doppler run -- npm run package:msix --workspace @kloda/desktop
     ```
6. **Teknik Not (AppContainer / VFS):** `installation_windows_path.rs` (`GetCurrentPackageFamilyName`) ve `desktop-profile.ts` (`isMsixLocalCacheRedirect`), MSIX çalışırken depolama kökünü otomatik olarak `%LOCALAPPDATA%\Packages\<PFN>\LocalCache\Local\com.kloda.desktop` altına yönlendirir.

---

## 2. macOS — Mac App Store (`MAS`)

Mac App Store **App Sandbox (`com.apple.security.app-sandbox`)** zorunlu kılar.
- `apps/desktop/electron/runtime/security-bookmarks.ts` modülü, kullanıcının seçtiği yedekleme ve hedef klasörleri için macOS **Security-Scoped Bookmarks** (`securityScopedBookmarks: true` + `startAccessingSecurityScopedResource`) kaydeder ve her açılışta geri yükler.
- `apps/desktop/build/macos-mas.entitlements.plist` ve `macos-mas-inherit.entitlements.plist` App Sandbox + yerel ağ + kullanıcı seçili dosya/bookmark yetkilerini tanımlar.

1. **Apple Developer Portal Hazırlığı:**
   - **Certificates:** `Apple Distribution` (veya `3rd Party Mac Developer Application`) + `3rd Party Mac Developer Installer` sertifikalarını Keychain'e yükleyin.
   - **Identifier & Provisioning Profile:** `com.kloda.desktop` App ID için **App Sandbox / App Groups** yetkili bir **Mac App Store Provisioning Profile** (`.provisionprofile`) indirin.
   - **App Store Connect:** macOS uygulaması olarak `com.kloda.desktop` kaydını oluşturun.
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
3. **Yükleme:** **Transporter** uygulaması veya `xcrun altool --upload-app -f apps/desktop/dist/release/mas/Kloda-1.X.X-mas-arm64.pkg -t macos ...` ile App Store Connect'e gönderin.
