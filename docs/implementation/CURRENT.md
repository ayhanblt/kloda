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
2. [x] **Kapalı Deneme İçerisinde Geliştirilecek — "Yalnızca bundan sonrakiler" (`backupSince`) Filtresi *(Tamamlandı — 26.12.2026)*:**
   - **Özet:** Mobil yalnızca (`apps/mobile`; Desktop/Rust/SQLite şema değişikliği yok). Android + iOS `loadBackupSince()` / `saveBackupSince(epochMs | null)` köprüsü, tüm hedef runner'ları, 6 teknik dikkat noktası ve kesilmeyen dikey radio kartlı `BackupSinceCard` (`TR`/`EN`/`DE`) tamamlandı; ayrıntılar [CHANGELOG.md](../../CHANGELOG.md), regresyon kuralları [LESSONS.md](LESSONS.md) altında. *(Sıradaki adım: `versionCode 4` dağıtımı öncesinde isteğe bağlı son mağaza paketlemesi.)*
3. [ ] **`v1.1.0` — Yayın Sonrası Fiziksel Cihaz Testleri (iOS):** `PHCloudIdentifier` (telefon değişikliğinde aday eşleştirme + çapraz cihaz hash doğrulama), iOS 26+ `BGContinuedProcessingTask` ile arka planda iCloud indirme + arka plan Keychain doğrulaması, fiziksel iPhone kabul kriterleri (Wi-Fi kaybı/staging temizliği, düşük alan yeniden ölçüm, ciddi ısınma).

## 4. V2 Mimarisi & Parçalı Uygulama Sırası

> **Uygulama ilkesi:** `Faz V2-1` tek seferde değil, her parçası ayrı derlenip test edilen **4 bağımsız adım** hâlinde uygulanacak.

### Faz V2-1 — Gerçek Performans & Uygulama Boyutu *(Tamamlandı — 26.12.2026)*
- `Parça A`, `Parça D`, `Parça B` ve `Parça C` tamamlandı; ayrıntılı sürüm kayıtları [CHANGELOG.md](../../CHANGELOG.md) altında, regresyon koruma kuralları [LESSONS.md](LESSONS.md) altında tutuldu.

### Faz V2-2 — Common Native Backup Engine (`kloda-native-sync`) *(Aktif V2 Fazı — `feat/v2-2-common-sync-engine`)*
- **Sıra & Branch Stratejisi (Kullanıcı Kararı — 26.12.2026):** `backupSince` `main`'de tamamlandı; **Faz V2-2** ayrı branch'te (`feat/v2-2-common-sync-engine`) geliştirilip doğrulama sonrası `main`'e PR ile alınacak.
- **Kilitli Mimari:** `packages/sync-engine` (`libkloda_core` içinde) **Sans-IO (`Step/Command`)** deseninde saf Rust durum makinesi (`engine_next_action` → platform I/O → `engine_report_outcome`); callback yok, SQLite şimdilik platform adaptöründe kalacak (sıfır kırıcı migration).
- **Dilimler:** Dilim 0 (`ADR0030`) ✓ → Dilim 1 (saf Rust çekirdek + testler, `5a70321f`) ✓ → Dilim 2 (WebDAV/bulut pilotu, `8af2e5c8`) ✓ → Dilim 3 (`SFTP → SMB → FTPS`, uç senaryo denetimi & düzeltmeler dahil, `a99a49b5`) ✓ → **Dilim 4 (PC Desktop mobil politika uyumu, uç senaryo denetimi & düzeltmeler dahil, `27.12.2026`)** ✓.
- **Model Efor Notu:** `ADR0030` + FFI/Step sözleşmesi + Dilim 1 tasarımında `Neon XHigh` kullanıldı; Dilim 2–4 tamamlandı. PR öncesi tam regresyon testleri ve `main`'e merge bekliyor.

#### PR Öncesi Tam Regresyon Planı (Dilim 4 Sonrası — `main`'e Merge Öncesi)
- **Ortam & Yürütme Modeli (Kullanıcı Kararı — 27.12.2026):**
  - **Otonom ajan kontrolü:** Android (`adb`), iOS Simulator (`xcrun simctl` + `DeviceHub.app`) ve macOS Desktop (yerel hedef/dosya sistemi doğrulaması).
  - **Ortak test veri seti:** Android ve iOS'ta ajanın doğrudan okuyup doğrulayabileceği dosya + fotoğraf/video seti hazırlanır (küçük metin/PDF, Türkçe/Unicode ve 255 byte sınırına yakın adlar, `>16 MiB` ağır video, aynı adlı çakışma dosyaları, `backupSince` için eski/yeni tarihli öğeler).
  - **Windows Desktop etkileşimli kontrol:** Ajan Windows'a doğrudan erişemediğinden Windows hedefli aktarımlarda kullanıcıya hedefli doğrulama soruları sorar (*"Şu an ... dosyası görünüyor mu / boyutu eşleşiyor mu?"*, *"Explorer'dan sildikten sonra durum güncellendi mi?"*).
- **Test Kapsamı & Uç Senaryolar:**
  - **Otomatik kapılar & hijyen:** Rust (`node tools/check-rust-size.mjs`, `cargo fmt --check`, `cargo clippy -D warnings`, `cargo test -p kloda_sync_engine`), Android (`:native:testDebugUnitTest`, `:native:compileDebugAndroidTestKotlin`, 16 KB ELF hizalama, `check-android-apk.py`), iOS (tüm aktif host kontrat testleri, `KlodaCore.xcframework`, Simulator `xcodebuild` `CODE_SIGNING_ALLOWED=NO` olmadan, `verify-ios-release.mjs`), yerel simülatör yaması kapalı (`sim-pair.sh status` → tümü `OFF`), `git diff main..HEAD --stat` ile SQLite şema/trigger + `packages/pairing-native` + `apps/desktop` dokunulmazlık teyidi.
  - **Upgrade / mevcut veri uyumluluğu:** `main` kurulumunun mevcut SQLite + Keychain/Keystore kayıtları silinmeden yeni derleme kurulup profil/kaynak/geçmiş bütünlüğü doğrulanır.
  - **Bulut (WebDAV/Nextcloud/Dropbox/OneDrive/Yandex):** Çoklu dosya + `>16 MiB` video ilk aktarım, 2. koşuda Fast Resume (`0` yeniden yükleme), aktarım ortasında Wi-Fi kapat/aç (`connection_unavailable` retryable → otomatik devam), duraklat/devam et (`user_pause`), arka plan/ekran kilidi (`AfterFirstUnlock`), çakışma (`Keep Both` no-overwrite, `Skip` terminal, `Recheck` SHA-256), `ADR0029` katalog tetikleme kuralı.
  - **LAN (SFTP, SMB, FTPS):** Ardışık dosyalarda oturum yeniden kullanımı + `dup()`/rewind bütünlüğü, sunucu kapalıyken başlatma (soğuk oturum fail-fast; sahte `review_required` oluşmamalı), aktarım ortasında ağ kesintisi (pre-ACK tek retry-once vs post-ACK retry yok + `COALESCE` ilk hata koruması), uzak dosya değişimi (`native_7` mismatch) ve Restore SHA-256 doğrulaması.
  - **PC Desktop (macOS otonom + Windows kullanıcı teyitli):** İnsan-okunur `<Device>/Photos/` & `<Device>/Files/` + `(2)` çakışma soneki + `kloda-photo-v1-*.json` gizliliği, aktarım ortasında durdur/devam et + Wi-Fi kes/aç + arka plan geçişi, Explorer/Finder silme → `owner_deleted` + açık `rebackup`, çevrimdışı PC fast-fail (`connecting`/`retry_wait`).
  - **Çapraz uç senaryolar:** `backupSince` açık/kapalı (`<= 0`/`nil` tarihli dosya düşmemeli, eski işler `source_changed`/`source_unavailable` olmamalı, `rebackup`/`review` filtresiz), çoklu hedef bağımsızlığı (`ADR0023` — bir hedef kapalı/hatalıyken diğerleri etkilenmemeli), aktarım sırasında kaynak değiştirme/silme (`source_changed`) ve profil/ayar değişimi (`settings_changed`/`context_changed`), uzun/Unicode dosya adları (UTF-8 255 byte sınırı), saat değişimi/yeniden başlatma (`clockChanged` + boot-clock monotonic re-arm).

### Faz V2-3 — Yeni Sağlayıcılar & Platform Genişlemesi *(eski v1.1 Öncelik 2)*
- **Google Drive** (OAuth marka doğrulamasıyla).
- **Amazon S3 / S3-Compatible.**
- **Linux Desktop.**

### Faz V2-4 — İleri UX & Ölçekleme
- LAN keşfi (`mDNS`/`Bonjour` + 6 haneli PAKE kodu), WebDAV klasör tarayıcısı, **Cloudflare Workers Paid (\$5/ay — Durable Objects WebSocket Hibernation)** değerlendirmesi ve kalan sağlayıcılar (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`).
