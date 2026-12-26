# CURRENT — Kloda Active Status & Roadmap (26.12.2026)

Tek aktif durum takip dosyası. Kurallar ve kilitli kararlar: kök [AGENTS.md](../../AGENTS.md).
Tamamlanan sürüm geçmişi: [CHANGELOG.md](../../CHANGELOG.md) · Kritik saha dersleri & regresyon koruma listesi: [LESSONS.md](LESSONS.md).

## 1. Sürüm Hattı Politikası (İki Ayrı Hat)

- **Desktop (`apps/desktop` — Windows + macOS ortak):** Güncel sürüm **`1.0.5`** (MSIX: **`1.0.5.0`**; macOS `1.0.5` ile eşitlendi).
- **Mobil (`apps/mobile` — Android + iOS ortak):** Desktop'tan bağımsız ama **Android ve iOS birlikte** ilerler (güncel ortak sürüm: **`1.0.2`**; Android `versionCode 3`, iOS `CURRENT_PROJECT_VERSION 1`).

## 2. Güncel Mağaza & Sürüm Durumu (26.12.2026)

- **Windows Microsoft Store (`MSIX`):** Yayında (`ms-windows-store://pdp/?productid=9N1RXDCJBXWW`). **`v1.0.4.0`** yayında; **`v1.0.5.0`** (`Kloda-1.0.5.0-windows-x64-store.msix`) oluşturuldu ve Microsoft Store'a gönderildi (26.12.2026).
- **Android (Google Play):** 1. 14 günlük kapalı test sonrası *"More testing required"* geri bildirimi alındı (**25.12.2026**); mevcut 12 testçiyle 2. 14 günlük kapalı test sürüyor. **`1.0.2`** (`versionCode 3`) Google Play Kapalı Test'e gönderildi (26.12.2026); ardından kapalı deneme içinde `backupSince` geliştirmesiyle **`versionCode 4`**. *(AdMob mağaza çıkışı sonrası eklenecek.)*
- **iOS (App Store):** **`1.0.2 (1)`** (Guideline `5.1.1(iv)` uyumlu + Limited Access) App Store Connect'e gönderildi, incelemede.
- **macOS App Store (`MAS`) & DMG:** `1.0.0` incelemede; **`1.0.5`** MAS `.pkg` (`Kloda-1.0.5-mas-arm64.pkg`) App Store Connect'te ve Developer ID **`Kloda-1.0.5-macos-arm64.dmg`** oluşturuldu, notarize/staple edildi (`MACOS_RELEASE_GATE_OK`).
- **SignPath Foundation (Windows `.exe`):** Reddedildi; doğrudan `.exe`/`.dmg` dağıtımı ertelendi (`kloda.app` mağazalara yönlendirilecek).
- **Yerel İmzalama Skill'leri (depo dışında hazır):** `kloda-macos-signing`, `kloda-windows-signing`, `kloda-android-signing`, `kloda-ios-signing` (Doppler `kloda` / `dev_personal`).

## 3. Aktif & Bekleyen İşler (V2 Öncesi)

1. [ ] **Mağaza Onayları Takibi:**
   - Windows **`v1.0.5.0`** MSIX (gönderildi).
   - Android **`1.0.2`** (`versionCode 3`, 2. 14 günlük kapalı teste gönderildi).
   - macOS **`1.0.5`** MAS `.pkg` (App Store Connect'te) + notarized `Kloda-1.0.5-macos-arm64.dmg` hazır.
   - iOS **`1.0.2 (1)`** (incelemede).
2. [ ] **Kapalı Deneme İçerisinde Geliştirilecek — "Yalnızca bundan sonrakiler" (`backupSince`) Filtresi *(Planlandı — 25.12.2026)*:**
   - **Kapsam (Mobil yalnızca, Desktop/Rust/SQLite şema değişikliği yok):** `KlodaSyncRuntimeModule` üzerinde `loadBackupSince()` / `saveBackupSince(epochMs | null)` (`SharedPreferences` / `UserDefaults`) + **Yedekleme kuralları** / **Kaynaklar** ekranında `"Tüm öğeler"` ↔ `"Yalnızca bundan sonrakiler"` (aktif kesim tarih/saati görünür; geri alınabilir, `TR`/`EN`/`DE`).
   - **Teknik Dikkat Noktaları:**
     1. **Yarım kalan işleri yanlışlıkla `blocked`/`paused` yapmama:** `AndroidSyncJournal.reconcileSourceFiles` ve `IosPhotosRunner` taramadan düşen eski işleri `source_changed` / `source_unavailable` yapmamalı.
     2. **Koşu bağlamı geçersizleştirme (`settings_changed`):** Android `FilesRunContext.stamp(...)` + kanonik hash'e `backupSince` ekleme; iOS `IosWebDavContext.mutate` + `IosAutomaticCoordinator.shared.settingsChanged()`.
     3. **Zaman damgası birimleri ve `NULL`/`0` tuzakları:** Eşik epoch ms; Android `DATE_TAKEN` ms (`NULL`/`0` olabilir), `DATE_MODIFIED`/`DATE_ADDED` saniye (`* 1000`); SAF `COLUMN_LAST_MODIFIED <= 0` ise güvenli tarafta dahil et; iOS'ta `PHFetchOptions.predicate` yerine Swift tarafında `asset.creationDate ?? asset.modificationDate`.
     4. **Toplam boyut / ilerleme tutarlılığı:** `FilesRunContext.totalSourceBytes` ve `IosPhotosSource.estimatedAllSourceBytes` aynı eşiği kullanmalı.
     5. **Galeri ve Geri Yükleme etkilenmemeli:** `IosGallery`/`AndroidGallery`, `PhotoAlbumsModal` ve `OwnBackups`/Restore asla filtrelenmemeli.
     6. **Çoklu hedef ve geri dönüş netliği:** Aktif kesim tarih/saati görünür olmalı, tüm etkin hedefleri kapsadığı belirtilmeli ve `"Tüm öğeler"`e dönmek veri kaybına yol açmamalı.
3. [ ] **`v1.1.0` — Yayın Sonrası Fiziksel Cihaz Testleri (iOS):** `PHCloudIdentifier` (telefon değişikliğinde aday eşleştirme + çapraz cihaz hash doğrulama), iOS 26+ `BGContinuedProcessingTask` ile arka planda iCloud indirme + arka plan Keychain doğrulaması, fiziksel iPhone kabul kriterleri (Wi-Fi kaybı/staging temizliği, düşük alan yeniden ölçüm, ciddi ısınma).

## 4. V2 Mimarisi & Parçalı Uygulama Sırası

> **Uygulama ilkesi:** `Faz V2-1` tek seferde değil, her parçası ayrı derlenip test edilen **4 bağımsız adım** hâlinde uygulanacak.

### Faz V2-1 — Gerçek Performans & Uygulama Boyutu *(Öncelik 1)*
1. [x] **Parça A — Fast Resume Yaygınlaştırma *(Tamamlandı — 26.12.2026; iOS Simulator + Android gerçek cihaz canlı doğrulandı)*:** Android PC'de doğrulanan `completed_revision_cache` yaklaşımı **iOS PC** (`IosFilesJournal` / `IosFilesRunner` / `IosPhotosRunner`), **Android PC Files** (`AndroidFilesQueue` + `isReliableRevision` koruması), **WebDAV / Nextcloud / Dropbox / OneDrive / Yandex Disk** (`webdav_completed_revision_cache`) ve **SMB / SFTP / FTPS** (`{smb,sftp,ftps}_completed_revision_cache`) hedeflerine taşındı; iOS Simulator ve Android gerçek cihazda PC, WebDAV, SMB, SFTP ve hücresel Uzak PC yedeklemesi canlı doğrulandı. Aynı gün UX/güvenlik sadeleştirmeleri de tamamlandı: `kloda-photo-v1-*.json` teknik manifest satırları Android/iOS/Desktop UI'dan gizlendi (Desktop Yedekler gerçek fotoğraf adını `displayName` ile gösterir), Gezgin/Finder'dan silinen yayınlanmış PC dosyaları kök klasör çevrimiçiyken `owner_deleted` olarak işlenip `.kloda/objects/` hardlink'leri temizleniyor, kurtarma kodu numaralı 2 sütunlu grid ve klavye uyumlu doğrulamaya geçti, Bağlantılar sayfası sadeleştirildi, SMB/SFTP/FTPS/WebDAV/Bulut/S3 formlarına generic placeholder ve floating `(i)` tooltip'ler eklendi, iOS uzak `Photos/` yapısı (`resource-1`/`resource-2` kaldırıldı) Android/PC ile eşitlendi, WebDAV inceleme yolu (`Files/...`) ve aktif SMB/SFTP/FTPS yüklemesindeki yanlış `review_required` düzeltildi ve 4 platformda `KLODA_REMOTE_SIGNALING_URL` build/release-gate koruması eklendi.
2. [x] **Parça D — Unified Rust Cargo Workspace + `libkloda_core` *(Tamamlandı — 26.12.2026; iOS Simulator + Android gerçek cihaz canlı doğrulandı)*:** Ortak kök `Cargo.toml` + tek `Cargo.lock` oluşturuldu (5 eski `packages/*/Cargo.lock` silindi), mobil native kütüphaneler `libkloda_core` altında birleştirildi (`arm64-v8a` ~26M→13M, `ios-arm64` 133M→30M, `ios-arm64-simulator` 133M→19M; `IOS_RELEASE_GATE_OK`, 16 KB ELF hizalama, gömülü `KLODA_REMOTE_SIGNALING_URL`). Android ve iOS için **SFTP, SMB ve FTPS** aktarım yollarına oturum yeniden kullanımı (`openSession`/`publishSession`/`closeSession` + iOS `kloda_ios_lan_lease_*`), read/write pipelining, `mutationGeneration()` + 2s throttle’lı rota kontrolü ve güvenli pre-ACK retry-once eklendi. Ayrıca WebDAV `(i)` tooltip’leri ve Android/iOS klavye çakışma/alt tab bar gizleme düzeltmesi tamamlandı.
3. [x] **Parça B — Büyük Videolarda Çift Disk Okuma / Staging Azaltma *(Tamamlandı — 26.12.2026; Android gerçek cihaz + iOS Simulator canlı doğrulandı)*:** Android (tüm 5 yol: PC, WebDAV/bulut, SMB, SFTP, FTPS — Files & Photos) ve iOS Files (tüm 5 yol) için seekable düzenli yerel dosyalarda **0 byte staging yazımı** (`openSourceForUpload` / `IosFilesSource.openDirect` + `pairing-native` `Command::Chunk` `direct: true` `O_RDONLY`+seekable koruması; sanal/pipe SAF'ta otomatik `.snapshot` fallback) devreye alındı. iOS Photos'ta `PHAssetResourceManager` yazımı sırasında **satır içi (inline) SHA-256** + tek `fsync` + `fchmod 0o400` mühürleme uygulanıp gereksiz `sealStaging`/re-hash ve hata durumunda `.snapshot` sızıntısı giderildi; `ftps-native` `snapshotPreverified` ile çift ön-okuma kaldırıldı. `SourceFileStat` / `verifySourceUnchanged` ile nanosaniye veya ≥3 sn kaba stat eşleşmesinde 0 byte doğrulama (taze kaba/uyuşmazlıkta `currentDigest` fallback) sağlandı. Saha doğrulamasında yakalanan WebDAV darboğazı da çözüldü: `AndroidWebDavClient` temiz `OkHttpClient.Builder()` (Expo CDP Network Inspector kaldırma), 256 KiB tampon, tight-loop 500 ms `currentNetwork()`/`check()` throttle (40.000+ Keystore decrypt engelleme) ve `omitIfNoneMatch` işlem-içi önbellekleme.
4. [ ] **Parça C *(Faz V2-2 Common Engine ile birleşik)* — Sınırlı Paralel Yükleme & WebDAV Keep-Alive:** Küçük fotoğraf/dosyalarda `2–3` eşzamanlı akış *(çift işçiliği önlemek için ortak motor içine alınır veya önce tek hedefte izole denenir)*; ayrıca iOS WebDAV/bulut istemcisinde (`IosWebDavClient`) `URLSession` oturum yeniden kullanımı / HTTP keep-alive ile her istekte sıfırdan TLS el sıkışmasını kaldırma.

### Faz V2-2 — Common Native Backup Engine (`kloda-native-sync`)
- Yinelenen Kotlin/Swift Scheduler/Job/Journal/Restore kodunu tek ortak motora + ince `TransportAdapter` katmanına indirmek.

### Faz V2-3 — Yeni Sağlayıcılar & Platform Genişlemesi *(eski v1.1 Öncelik 2)*
- **Google Drive** (OAuth marka doğrulamasıyla).
- **Amazon S3 / S3-Compatible.**
- **Linux Desktop.**

### Faz V2-4 — İleri UX & Ölçekleme
- LAN keşfi (`mDNS`/`Bonjour` + 6 haneli PAKE kodu), WebDAV klasör tarayıcısı, **Cloudflare Workers Paid (\$5/ay — Durable Objects WebSocket Hibernation)** değerlendirmesi ve kalan sağlayıcılar (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`).
