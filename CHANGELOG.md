# Changelog — Kloda

Desktop (`apps/desktop` — Windows + macOS) ve Mobil (`apps/mobile` — Android + iOS) iki ayrı sürüm hattında ilerler.
Aktif yol haritası: [CURRENT.md](docs/implementation/CURRENT.md) · Kritik teknik dersler: [LESSONS.md](docs/implementation/LESSONS.md).

---

## Mobil (`apps/mobile`)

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

### `v1.0.5` — MSIX `1.0.5.0` / MAS `Kloda-1.0.5-mas-arm64.pkg` *(2026-12-20)*
- **4 Adımlı SVG Intro Onboarding Preview** (`bc7ba058`).
- **Offline PC Fast-Fail** (`5f47be37`).
- **`interrupted` Aktarım Düzeltmesi:** Eşleşmesi veya klasör izni kaldırılmış cihazlardan kalan tamamlanmamış `file_operations` kayıtları `"receiving"` / `"Aktif"` yerine `"interrupted"` (`Yarım kaldı`) olarak gösteriliyor (`e9769b48`).

### `v1.0.4` — Windows MSIX `1.0.4.0`
- TPM-kapalı cihazlarda `windows_software_ksp` + DPAPI fallback, geniş-grup üst dizin ACL, MSIX `windows.firewallRules` (`Profile="all"`), Store güncellemesinde `session-end` otomatik kapanış + `RegisterApplicationRestart`, açılış sistem gereksinimi uyarısı ve Mesh çapraz alt ağ desteği (`49d5a5f`, `d8943d9`).
- Windows MSVC `NET_LUID_LH` düzeltmesi ve Electron `window.on('session-end')` (`d8943d9`).
