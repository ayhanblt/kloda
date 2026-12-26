# Changelog — Kloda

Desktop (`apps/desktop` — Windows + macOS) ve Mobil (`apps/mobile` — Android + iOS) iki ayrı sürüm hattında ilerler.
Aktif yol haritası: [CURRENT.md](docs/implementation/CURRENT.md) · Kritik teknik dersler: [LESSONS.md](docs/implementation/LESSONS.md).

---

## Mobil (`apps/mobile`)

### Unreleased *(2026-12-26)*
- **"Yalnızca bundan sonrakiler" (`backupSince`) Filtresi (Mobil yalnızca — Android + iOS):** `KlodaSyncRuntimeModule` üzerine `loadBackupSince()` / `saveBackupSince(epochMs | null)` (`SharedPreferences` / `UserDefaults`) eklendi; Desktop, Rust ve SQLite şemasında değişiklik yapılmadı. Filtre PC, WebDAV/bulut, SMB, SFTP, FTPS ve S3 runner'larına bağlandı; `reconcileSourceFiles(filtered = true)`, `AndroidFilesQueue` bekleyen iş atlaması ve `IosPhotosRunner`/`IosFilesRunner` korumasıyla taramadan düşen eski işler `source_changed`/`source_unavailable` yapılmıyor (`rebackup`/`review`/`copying` filtresiz çalışıyor). `FilesRunContext` hash + `stamp(...)` ve iOS `IosFilesSelection.binding()` + `IosWebDavContext.mutate` + `settingsChanged()` ile aktif koşular geçersizleştiriliyor. Android (`DATE_TAKEN` ms → `DATE_MODIFIED * 1000` → `DATE_ADDED * 1000`, SAF `<= 0` dahil) ve iOS (Swift tarafında `asset.creationDate ?? asset.modificationDate`) tarih eşikleri, `totalSourceBytes`/`estimatedAllSourceBytes` ile eşitlendi; Galeri, `PhotoAlbumsModal` ve Restore filtresiz bırakıldı. Arayüzde yazı kesilmelerini önlemek için `PillSegmented` yerine tam genişlikte dikey radio kartlı `BackupSinceCard` (`TR`/`EN`/`DE` eşliği, aktif kesim tarihi/saati, geri alınabilirlik ve çoklu hedef açıklaması, `Şimdiye güncelle`) `SourcePage` ve `SchedulePage` ekranlarına eklendi (`DirectorySourceList` ayrıştırıldı).
- **Parça C — iOS WebDAV Keep-Alive & Sınırlı Paralel Yükleme:** `IosWebDavClient` istek başına `URLSession` yerine yeniden kullanılabilir ephemeral `URLSession` (`httpMaximumConnectionsPerHost = 4`, cookie/cache/credential storage kapalı, `allowsCellularAccess` dinamik kontrolü, `SessionDelegate` retain-cycle koruması, `<= 64 KiB` mutation yanıt gövdesini `.allow` ile boşaltarak keep-alive havuzuna dönüş ve `mutationAcknowledged` ACK koruması) kullanacak şekilde yenilendi. `IosSyncJournal` `NSRecursiveLock` + `transaction` ile sertleştirildi. WebDAV/bulut yüklemelerinde ağırlıklı sınırlı paralel yürütücü (`DAV: 3`, `OAuth: 2`, `>16 MiB` / iOS `.video` öğelerde tekil dışlama, aynı dosya adlarında `conflictKey` sıralama, dispatcher thread'inde inline Fast Resume) Android ve iOS'ta devreye alındı. Android'de `AndroidWebDavClient` çoklu `Call` + ref-counted `NetworkCallback` (`networkLost` ile `cancelled` ayrılarak ağ kaybının retryable kalması), `AndroidFilesSnapshots` çoklu `CancellationSignal`/`InputStream` takibi, `webdav_photo_revision` DDL'nin `init`'e taşınması ve OAuth/klasör önbelleği kilitleri (`OneDrive` refresh-token rotation dahil) eklendi. Android gerçek cihaz (`RFCX616PKDL`) ve iOS Simulator (`iPhone 17`) canlı doğrulamasında Run #19 (8 JPEG → 953 ms), Run #22 (4 JPEG / ~8,8 MB → 561 ms, Türkçe `-düzenlendi.JPG` adları dahil) ve Run #23–#24 Fast Resume (`photo_resource: 0`, 75/75 `completed`) hatasız geçti.
- **Parça B — Büyük Videolarda Çift Disk Okuma / Staging Azaltma & WebDAV Akış Optimizasyonu (`c8675bdd`):** Android (tüm 5 yol: PC, WebDAV/bulut, SMB, SFTP, FTPS — Files & Photos) ve iOS Files (tüm 5 yol) için seekable düzenli yerel dosyalarda 0 byte staging yazımına geçildi (`openSourceForUpload` / `IosFilesSource.openDirect` + `pairing-native` `Command::Chunk` `direct: true` `O_RDONLY`+seekable koruması; sanal/pipe SAF'ta otomatik `.snapshot` fallback). iOS Photos'ta `PHAssetResourceManager` yazımı sırasında satır içi SHA-256 + tek `fsync` + `fchmod 0o400` mühürleme uygulanıp gereksiz `sealStaging`/re-hash ve `.snapshot` sızıntısı giderildi; `ftps-native` `snapshotPreverified` ile çift ön-okuma kaldırıldı. `AndroidWebDavClient` temiz `OkHttpClient.Builder()` (Expo CDP Network Inspector kaldırıldı), 256 KiB tampon, Android/iOS tight-loop 500 ms `currentNetwork()`/`check()` throttle ve `omitIfNoneMatch` işlem-içi önbellekleme eklendi.
- **Parça D — Ortak Rust Cargo Workspace + `libkloda_core` + SFTP/SMB/FTPS Hız İyileştirme (`d3913e1b`):** Kök `Cargo.toml` + tek `Cargo.lock` oluşturuldu; ayrı mobil native kütüphaneler `libkloda_core` altında birleştirildi (`arm64-v8a` ~26M→13M, `ios-arm64` 133M→30M, `ios-arm64-simulator` 133M→19M). Android ve iOS’ta SFTP/SMB/FTPS için oturum yeniden kullanımı, read/write pipelining, `mutationGeneration()` + 2s throttle’lı rota kontrolü ve güvenli pre-ACK retry-once eklendi. WebDAV `(i)` tooltip’leri ve klavye açıldığında alt tab bar gizleme / `KeyboardAvoidingView` çakışma düzeltmesi tamamlandı.
- **Parça A — Fast Resume Yaygınlaştırma & UX/Güvenlik Sadeleştirmeleri (`5e4dd1d7`, `92c639d0`):** `completed_revision_cache` iOS PC, Android PC Files, WebDAV/bulut ve SMB/SFTP/FTPS hedeflerine taşındı; `kloda-photo-v1-*.json` teknik manifest satırları UI’dan gizlendi, iOS uzak `Photos/` yapısı Android/PC ile eşitlendi, protokol formlarına placeholder + floating `(i)` tooltip eklendi ve `KLODA_REMOTE_SIGNALING_URL` derleme/release-gate koruması devreye alındı.

### `v1.0.2` — Android `versionCode 3` / iOS `1.0.2 (1)` *(2026-12-22 — 2026-12-25)*
- **Kloda İçi Dosya & Fotoğraf Gezgini:** Breadcrumb, Liste/Izgara görünümü, Ad/Tarih/Boyut sıralama, klasör içi arama, klasör/dosya bazında dahil etme/hariç tutma, Android SAF hızlı kısayolları ve 2 sütunlu kapak görselli albüm grid'i.
- **4 Adımlı SVG Onboarding Intro** (`58a3fb5c`, `bc679dd0`).
- **2 Aşamalı PC Eşleştirme & Klasör İzni Akışı** (`5fdaef0f`).
- **Desktop İndirme Rehberliği (`kloda.app`) & Offline PC Fast-Fail & `connecting`/`retry_wait` UI Ayrımı** (`5f47be37`).
- **Fast Resume (Android SHA-256 tekrar okumayı atlama):** `AndroidSyncJournal` şema `v7` `completed_revision_cache` (`df82598d`).
- **PC `revoked` Durumunda Akıllı Temizleme UX'i** (`df82598d`).
- **iOS Sınırlı Erişim (`Limited Access`) Desteği & Android PC `blocked` Öğelerde "Atla / Yeniden dene"** (`30c886e0`).
- **App Store Guideline `5.1.1(iv)` Uyumu:** Ön-izin buton metinleri nötrleştirildi (`Continue`/`Devam et`/`Weiter`), izin reddedildiğinde `Linking.openSettings()` bağlantısı ve `Info.plist` kamera/Face ID açıklamaları güncellendi (`401c78b1`).

### `v1.0.1` — Android *(Google Play Kapalı Test)*
- Mesh / çapraz alt ağ özel LAN ve Wi-Fi `httpProxy`/`generation`/`.1` rota gevşetmesi; Melih Bey Mesh (`192.168.1.149` ↔ `192.168.68.103`) uçtan uca doğrulandı (`49d5a5f`).

### `v1.0.0` — İlk Mağaza Gönderimleri
- iOS `1.0 (7)`: iOS `UIScene` yaşam döngüsü düzeltmesi ve `tools/verify-ios-release.mjs` kapısı.

---

## Desktop (`apps/desktop`)

### Unreleased *(2026-12-26)*
- **Harici Silme Uzlaştırması (`owner_deleted`) & UI Sadeleştirme (`5e4dd1d7`, `92c639d0`):** Doğrulanmış yedek kökü çevrimiçiyken Explorer/Finder’dan silinen yayınlanmış dosyalar `owner_deleted` olarak işaretlenip `.kloda/objects/` hardlink’leri temizleniyor; `kloda-photo-v1-*.json` manifest satırları gizlenip Yedekler’de gerçek fotoğraf adı (`displayName`) gösteriliyor ve `KLODA_REMOTE_SIGNALING_URL` release-gate koruması eklendi.

### `v1.0.5` — MSIX `1.0.5.0` / MAS `Kloda-1.0.5-mas-arm64.pkg` *(2026-12-20)*
- **4 Adımlı SVG Intro Onboarding Preview** (`bc7ba058`).
- **Offline PC Fast-Fail** (`5f47be37`).
- **`interrupted` Aktarım Düzeltmesi:** Eşleşmesi veya klasör izni kaldırılmış cihazlardan kalan tamamlanmamış `file_operations` kayıtları `"receiving"` / `"Aktif"` yerine `"interrupted"` (`Yarım kaldı`) olarak gösteriliyor (`e9769b48`).

### `v1.0.4` — Windows MSIX `1.0.4.0`
- TPM-kapalı cihazlarda `windows_software_ksp` + DPAPI fallback, geniş-grup üst dizin ACL, MSIX `windows.firewallRules` (`Profile="all"`), Store güncellemesinde `session-end` otomatik kapanış + `RegisterApplicationRestart`, açılış sistem gereksinimi uyarısı ve Mesh çapraz alt ağ desteği (`49d5a5f`, `d8943d9`).
- Windows MSVC `NET_LUID_LH` düzeltmesi ve Electron `window.on('session-end')` (`d8943d9`).
