# Kloda Masaüstü Mağaza ve İmzalı Dağıtım Rehberi

Bu doküman Kloda Desktop (`1.0.0`) uygulamasının **Windows (Microsoft Store MSIX + SignPath Foundation `.exe`)** ve **macOS (Mac App Store)** dağıtım adımlarını özetler.

---

## 1. Windows — SignPath Foundation (Ücretsiz Açık Kaynak `.exe` İmzalama)

`kloda.app` ve GitHub Releases üzerinden doğrudan indirilen `Kloda-1.0.0-windows-x64-setup.exe` dosyasının SmartScreen engeline takılmaması için kullanılır.

1. **Başvuru:** [signpath.org/open-source](https://signpath.org/open-source) üzerinden Kloda GitHub deposu (`GNU AGPLv3`) için açık kaynak başvurusu yapın.
2. **GitHub Repository Secrets & Variables:**
   - **Secret:** `SIGNPATH_API_TOKEN`
   - **Variables:**
     - `SIGNPATH_ORGANIZATION_ID`
     - `SIGNPATH_PROJECT_SLUG` (varsayılan: `kloda`)
     - `SIGNPATH_SIGNING_POLICY_SLUG` (varsayılan: `release-signing`)
     - `SIGNPATH_ARTIFACT_CONFIGURATION_SLUG` (varsayılan: `default`)
3. **Çalıştırma:** GitHub Actions → **Windows Release (Setup EXE + Store MSIX)** (`release-windows.yml`) iş akışını `submit_signpath: true` ile manuel tetikleyin veya `windows-v*` etiketi (`git tag windows-v1.0.0`) gönderin.
   - Çıktı: `windows-setup-signed` artefaktı içinde imzalı `Kloda-1.0.0-windows-x64-setup.exe`.

---

## 2. Windows — Microsoft Store (`MSIX`)

Microsoft Store'a yüklenen `.msix` paketi **imzasız** yüklenir; Microsoft Store sertifikasyonu sırasında paketi kendi sertifikasıyla ücretsiz imzalar.

1. **Partner Center Hesabı:** [partner.microsoft.com](https://partner.microsoft.com) üzerinden bireysel geliştirici hesabı açın (tek seferlik ~\$19) ve uygulama adını (`Kloda: Secure Photos & Sync`) rezerve edin.
2. **GitHub Repository Variables (Partner Center → Product Identity değerleri):**
   - `MSIX_PACKAGE_NAME` (örn. `AyhanBulut.Kloda`)
   - `MSIX_PUBLISHER` (`CN=...`)
   - `MSIX_PUBLISHER_DISPLAY_NAME` (örn. `Ayhan Bulut`)
   - `MSIX_DISPLAY_NAME` (isteğe bağlı, varsayılan: `Kloda`)
3. **Doppler (Yerel Windows 11 Derlemesi İçin):**
   - Doppler'a `KLODA_MSIX_PACKAGE_NAME`, `KLODA_MSIX_PUBLISHER`, `KLODA_MSIX_PUBLISHER_DISPLAY_NAME` ve isteğe bağlı `KLODA_MSIX_DISPLAY_NAME` anahtarlarını ekleyin.
4. **Paketleme:**
   - CI üzerinden: `release-windows.yml` iş akışı `windows-store-msix` artefaktı olarak `Kloda-1.0.0.0-windows-x64-store.msix` üretir.
   - Yerel Windows 11 makinede:
     ```powershell
     npm run build --workspace @kloda/desktop
     node tools/build-desktop-release.mjs --skip-installer
     doppler run -- npm run package:msix --workspace @kloda/desktop
     ```
4. **Teknik Not (AppContainer / VFS):** `installation_windows_path.rs` (`GetCurrentPackageFamilyName`) ve `desktop-profile.ts` (`isMsixLocalCacheRedirect`), MSIX çalışırken depolama kökünü otomatik olarak `%LOCALAPPDATA%\Packages\<PFN>\LocalCache\Local\com.kloda.desktop` altına yönlendirir.

---

## 3. macOS — Mac App Store (`MAS`)

Mac App Store, Developer ID DMG'den farklı olarak **App Sandbox (`com.apple.security.app-sandbox`)** zorunlu kılar.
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
   - Çıktı: `apps/desktop/dist/release/mas/Kloda-1.0.0-mas-arm64.pkg`
3. **Yükleme:** **Transporter** uygulaması veya `xcrun altool --upload-app -f apps/desktop/dist/release/mas/Kloda-1.0.0-mas-arm64.pkg -t macos ...` ile App Store Connect'e gönderin.
