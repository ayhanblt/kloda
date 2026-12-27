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
- **Dilimler:** Dilim 0 (`ADR0030`) ✓ → Dilim 1 (saf Rust çekirdek + testler, `5a70321f`) ✓ → Dilim 2 (WebDAV/bulut pilotu, `8af2e5c8`) ✓ → Dilim 3 (`SFTP → SMB → FTPS`, uç senaryo denetimi & düzeltmeler dahil, `27.12.2026`) ✓ → **Dilim 4 (PC Desktop ayrı — kalan tek dilim)**.
- **Model Efor Notu:** `ADR0030` + FFI/Step sözleşmesi + Dilim 1 tasarımında `Neon XHigh` kullanıldı; Dilim 2–3 tamamlandı, **Dilim 4 uygulama/entegrasyon turlarında** standart **Orchestrator (`Neon High/Medium` + `Helium Medium`)** yeterlidir.

### Faz V2-3 — Yeni Sağlayıcılar & Platform Genişlemesi *(eski v1.1 Öncelik 2)*
- **Google Drive** (OAuth marka doğrulamasıyla).
- **Amazon S3 / S3-Compatible.**
- **Linux Desktop.**

### Faz V2-4 — İleri UX & Ölçekleme
- LAN keşfi (`mDNS`/`Bonjour` + 6 haneli PAKE kodu), WebDAV klasör tarayıcısı, **Cloudflare Workers Paid (\$5/ay — Durable Objects WebSocket Hibernation)** değerlendirmesi ve kalan sağlayıcılar (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`).
