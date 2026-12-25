# CURRENT — Kloda Active Status & Roadmap (19.12.2026)

Tek aktif durum takip dosyası. Kurallar ve kilitli kararlar: kök [AGENTS.md](../../AGENTS.md).
Tamamlanan eski faz/hotfix ayrıntıları Git geçmişinde ve `.local-evidence/evidence-archive-2026-11-25/` altındadır.

## 1. Sürüm Hattı Politikası (İki Ayrı Hat)

- **Desktop (`apps/desktop` — Windows + macOS ortak):** `apps/desktop/package.json` & `kloda-installer.iss` üzerinden ortak sürüm (güncel: **`1.0.5`**, MSIX: **`1.0.5.0`**; macOS `1.0.5` ile eşitlendi). macOS `1.0.0` onayından sonraki güncelleme doğrudan güncel Desktop sürümüyle (`1.0.5`) çıkılır.
- **Mobil (`apps/mobile` — Android + iOS ortak):** Desktop'tan bağımsız ama **Android ve iOS birlikte** ilerler (güncel ortak sürüm: **`1.0.2`**; Android `versionCode 3`, iOS `CURRENT_PROJECT_VERSION 1`). **Kilitli kural (19.12.2026):** Android `1.0.1` ve iOS `1.0.0` ayrışması **`1.0.2`** sürümünde eşitlendi; bundan sonra Android ve iOS aynı pazarlama sürümüyle (`1.0.2`, `1.0.3`, …) ortak ilerleyecek, mağaza derleme sayaçları (`versionCode` / `CURRENT_PROJECT_VERSION`) her yüklemede bağımsız +1 artırılacak.

## 2. Güncel Mağaza & Sürüm Durumu (19.12.2026)

- **Windows Microsoft Store (`MSIX`):** Yayında (`ms-windows-store://pdp/?productid=9N1RXDCJBXWW`). **`v1.0.4.0`** gönderildi; TPM-kapalı (`windows_software_ksp` + DPAPI), geniş-grup üst dizin ACL, MSIX `windows.firewallRules` (`Profile="all"`), Store güncellemesinde `session-end` otomatik kapanış + `RegisterApplicationRestart`, açılış sistem gereksinimi uyarısı ve Mesh çapraz alt ağ desteği canlı doğrulandı. Sonraki paket **`v1.0.5.0`** (4 adımlı Kloda Intro Onboarding Preview, macOS ile eşitlenmiş sürüm).
- **Android (Google Play):** 1. 14 günlük kapalı test sonrası *"More testing required"* geri bildirimi alındı (**25.12.2026**); mevcut 12 testçiyle 2. 14 günlük kapalı test sürecine devam ediliyor (Play Store güncellemesi + özel geri bildirim + düzenli açılış hedefi). Önce **`1.0.2`** (`versionCode 3`), ardından kapalı deneme içinde `backupSince` geliştirmesiyle **`versionCode 4`** çıkılması planlandı. *(AdMob mağaza çıkışı sonrası eklenecek.)*
- **iOS (App Store):** `1.0 (7)` Guideline `5.1.1(iv)` (`"Allow access"` buton metni) geri bildirimi sonrası ön-izin metinleri (`Continue`/`Devam et`/`Weiter`), izin reddedildiğinde `Linking.openSettings()` bağlantısı ve `Info.plist` kamera/Face ID açıklamaları güncellendi; **`1.0.2 (1)`** Release archive (`IOS_RELEASE_GATE_OK`) App Store Connect'e yeniden gönderildi (22.12.2026).
- **macOS App Store (`MAS`):** `1.0.0` incelemede.
- **SignPath Foundation (Windows `.exe`):** Başvuru henüz uygulama yeterince yaygın olmadığı için reddedildi. Doğrudan `.exe`/`.dmg` indirme ve `SHA256SUMS.txt` şimdilik ertelendi; mağaza onayları tamamlandığında `kloda.app` indirme butonları doğrudan Microsoft Store ve Mac App Store'a yönlendirilecek.
- **Tamamlanan `main` Commit'leri:** `49d5a5f` (V1.0.4 Desktop + çok platformlu LAN/Mesh rota gevşetmesi + macOS `NSLocalNetworkUsageDescription`) ve `d8943d9` (Windows MSVC `NET_LUID_LH`, Electron `window.on('session-end')`, `typecheck` & `AGENTS.md` CI kapıları).
- **Yerel İmzalama Skill'leri (depo dışında hazır):** `kloda-macos-signing`, `kloda-windows-signing`, `kloda-android-signing`, `kloda-ios-signing` (Doppler `kloda` / `dev_personal`).

## 3. Sıradaki Aktif İş — Mobil `v1.0.2` (Kloda İçi Dosya & Fotoğraf Gezgini)

> **Karar (19.12.2026):** `@react-native-documents/picker` **eklenmeyecek** (Android SAF sistem görünümünü düzeltmez). Mevcut native izin/bookmark mimarisi korunarak aşağıdaki yapı uygulanacak:

1. [x] **Android SAF Seçimini Yumuşatma:**
   - Sık kullanılan klasörler için hızlı kısayollar (**Belgeler**, **WhatsApp**, **DCIM / Kamera**, **Başka Klasör...**) ve tıklandığında `EXTRA_INITIAL_URI` ile doğrudan ilgili klasörde SAF açılışı.
   - Fotoğraf/medya klasörlerinde (`Kamera`, `Ekran Görüntüleri`, `WhatsApp Images/Video`, `Instagram` vb.) SAF'a hiç gitmeden mevcut **`MediaStore`** (`BUCKET_DISPLAY_NAME` / `RELATIVE_PATH`) üzerinden doğrudan Kloda içinde listeleme.
2. [x] **Native Liste Köprüsü (`listDirectory` / `listMediaBuckets`):**
   - **Android:** Mevcut izinli SAF tree URI üzerinde `DocumentsContract` ile alt klasör/dosya listeleme (ad, boyut, tarih, tür).
   - **iOS:** Mevcut Security-Scoped Bookmark üzerinde `FileManager` ile aynı liste + `PHAssetCollection` kapak görseli ve öğe sayısı.
3. [x] **Kloda İçi Modern File Manager Arayüzü (`@shopify/flash-list` + `expo-image`, `apps/mobile/src/pages/setup/ui/source-page.tsx`):**
   - Üst **Breadcrumb** yol çubuğu (`Belgeler > İş > 2026`).
   - **Liste ↔ Izgara (Grid)** görünüm geçişi, **Ad / Tarih / Boyut** sıralama ve klasör içi arama.
   - Klasör bazında **öğe sayısı ve toplam boyut** (`42 dosya • 184 MB`).
   - Klasör içine girip alt klasör/tekil dosya **checkbox ile dahil etme / hariç tutma**.
   - **Fotoğraflar sekmesi:** Düz metin liste yerine **2 sütunlu kapak görselli albüm grid'i** (albüm adı + öğe sayısı + seçim tiki; dokununca albüm önizleme).
4. [x] **4 Adımlı SVG Onboarding Intro Akışı (Mobil + Desktop):** İlk açılış `intro` görseli yenilendi (`58a3fb5c`, `bc679dd0`, `TR`/`EN`/`DE`); aynı 4 adımlı önizleme Desktop `v1.0.5` (macOS + Windows) uygulamasına da uygulandı (`bc7ba05`).
5. [x] **2 Aşamalı PC Eşleştirme & Klasör İzni Akışı (Android + iOS):** `PairingModal` sadeleştirildi (SVG dönen halka + nabız, açılır/kapanır parmak izi çipi, normal beklemede yalnızca `İptal et`); bilgisayar onayı sonrası kesintisiz `Adım 2 / 2` `FolderScopeModal` ve kapatıldığında `ComputerPage` üzerinde vurgulu `SON ADIM GEREKLİ` kartı eklendi.
6. [x] **Desktop İndirme Rehberliği (`kloda.app`):** `computer`, `pairing`, `connections`, `setup` (3 adımlı PC akışı) ve `settings` ekranlarına Kloda Desktop (`macOS`/`Windows`, `kloda.app`) indirme + tek dokunuşla Paylaş/Aç yönlendirmesi eklendi (`TR`/`EN`/`DE`).
7. [x] **Offline PC Fast-Fail & `connecting` / `retry_wait` UI Ayrımı:** `packages/pairing-native/src/remote_phone.rs` içinde çevrimdışı PC'de STUN/sinyalleşme yanıtı yoksa 20 sn TURN fallback adımını atlama; `home-status.ts` / `home-page.tsx` içinde `connecting` ve `retry_wait` durumlarını aktif `"Yedekleniyor"` (`syncing`) durumundan ayırma.
8. [x] **Fast Resume (Android SHA-256 Tekrar Okumayı Atlama):** `AndroidSyncJournal` şema `v7` `completed_revision_cache` tablosu ve `AndroidFilesQueue` üzerinden `revision` + `size_bytes` değişmemiş tamamlanmış fotoğraflarda `currentDigest` yeniden okuma/hash adımını atlama.
9. [x] **Küçük UI & Metin Cilaları (`TR`/`EN`/`DE`):** Ana Sayfa hedef satırlarında `ProviderIcon` kullanımı, `transfer.errors.review_required` metninin yedekleme çakışmasını kapsayacak şekilde netleştirilmesi ve PC (`"Yedekleme tamamlandı"`) ile NAS/bulut (`"Aktarıldı"`) durum etiketi ayrımı.
10. [x] **PC `revoked` Durumunda Akıllı Temizleme UX'i (Android + iOS):** PC eşleşmeyi kaldırdığında arka plan denemeleri durdurulur; Ana Sayfa ve `ComputerPage` üzerinde açık uyarı gösterilir ve tek dokunuşla **`Eşleşmeyi temizle ve yeniden bağlan`** butonuyla yerel kayıt temizlenip QR tarama butonlu ekrana dönülür (kamera otomatik açılmaz).
11. [x] **iOS Sınırlı Erişim (`Limited Access`) Desteği:** `IosPhotosSource.swift` `.limited` erişim desteği, `KlodaSyncRuntime.podspec` `Photos`/`PhotosUI` framework bağlantısı, `getPhotoPermissionStatus` / `presentLimitedPhotoPicker` native köprüleri, sayaç yanında/kaynaklarda `"Kloda yalnızca izin verdiğiniz fotoğrafları görebiliyor."` uyarısı ve iOS `"İzinli fotoğrafları seç"` ortalanmış butonu (`TR`/`EN`/`DE`). iPhone 17 / iOS 26.5 Simülatör üzerinde canlı doğrulandı.
12. [x] **Android PC `blocked` Öğelerde "Atla / Yeniden dene" Ekranı:** `AndroidSyncJournal` / `AndroidFilesQueue` / `KlodaPairingModule` üzerinde `skipped` durumu, `skipBlockedFile` ve `retryBlockedFile` köprüleri (iOS argüman-uyumlu stub'larla); **Etkinlik > Şu an** ekranında üst uyarı şeridi, `Yeniden dene` ve onaylı `Atla` akışı; **Geçmiş > Tümü** içinde `Atlandı` (tamamlananlar dışında) gösterimi (`TR`/`EN`/`DE`). `RFCX616PKDL` cihazında canlı doğrulandı.
13. [ ] **Kapalı Deneme İçerisinde Geliştirilecek — "Yalnızca bundan sonrakiler" (`backupSince`) Filtresi *(Planlandı — 25.12.2026)*:**
   - **Amaç:** Eski arşivini zaten harici diske/PC'ye yedeklemiş kullanıcıların yalnızca belirlenen andan (veya tarih eşiğinden) sonraki yeni fotoğraf ve dosyaları yedeklemesini sağlamak.
   - **Kapsam (Mobil yalnızca, Desktop/Rust/SQLite şema değişikliği yok):** `KlodaSyncRuntimeModule` üzerinde `loadBackupSince()` / `saveBackupSince(epochMs | null)` (`SharedPreferences` / `UserDefaults`) + **Yedekleme kuralları** / **Kaynaklar** ekranında `"Tüm öğeler"` ↔ `"Yalnızca bundan sonrakiler"` (aktif kesim tarih/saati görünür; istenirse geri alınabilir, `TR`/`EN`/`DE`).
   - **Araştırılan Teknik Dikkat Noktaları (uygularken mutlaka uyulacak):**
     1. **Yarım kalan işleri yanlışlıkla `blocked`/`paused` yapmama:** `AndroidSyncJournal.reconcileSourceFiles` (`state='blocked', error_code='source_changed'`) ve `IosPhotosRunner` (`state='paused', error_code='source_unavailable'`) `scan()` çıktısında görünmeyen eski işleri hatalı işaretler. `backupSince` filtresi uygulanırken önceden kuyruğa alınmış tamamlanmamış işler kesim tarihi nedeniyle düşürülmemeli / hata durumuna geçirilmemeli.
     2. **Koşu bağlamı geçersizleştirme (`settings_changed`):** `backupSince` değiştiğinde Android'de `FilesRunContext.stamp(...)` çağrılmalı ve `backupSince` değeri `FilesRunContext.from(...)` kanonik hash'ine eklenmeli; iOS'ta `IosWebDavContext.mutate` + `IosAutomaticCoordinator.shared.settingsChanged()` çağrılmalı ki çalışan bir yedekleme eski/yeni kuralla karışmasın.
     3. **Zaman damgası birimleri ve `NULL`/`0` tuzakları:** Eşik daima **epoch ms** tutulmalı. Android `MediaStore`'da `DATE_TAKEN` ms'dir ama ekran görüntüsü/WhatsApp öğelerinde sıkça `NULL`/`0` gelir; `DATE_MODIFIED` ve `DATE_ADDED` ise **saniye**dir (`* 1000` çevrilmeli). SAF `COLUMN_LAST_MODIFIED` ms'dir; `<= 0` dönen sağlayıcılarda dosya sessizce atlanmamalı (güvenli tarafta dahil et). iOS'ta `PHFetchOptions.predicate` `nil` tarihli öğeleri doğrudan düşürür; filtre Swift tarafında `asset.creationDate ?? asset.modificationDate` ile yapılmalı.
     4. **İlerleme ve toplam boyut tutarlılığı:** `FilesRunContext.totalSourceBytes` ve `IosPhotosSource.estimatedAllSourceBytes` aynı `backupSince` eşiğini kullanmalı ki arayüzdeki ilerleme/boyut tahminleri kuyruğa giren gerçek işle tutarlı kalsın.
     5. **Galeri ve Geri Yükleme etkilenmemeli:** `IosGallery` / `AndroidGallery`, `PhotoAlbumsModal` ve `OwnBackups`/Restore listeleri **asla** `backupSince` ile filtrelenmemeli; filtre yalnızca yedekleme tarama/kuyruklama katmanında çalışmalı.
     6. **Çoklu hedef ve kullanıcı netliği:** Arayüzde kesim tarih/saati açıkça gösterilmeli, bunun tüm etkin yedekleme hedefleri için geçerli olduğu belirtilmeli ve `"Tüm öğeler"`e dönüldüğünde eski öğelerin güvenle yeniden kapsama alınacağı (veri kaybı olmadan) netleştirilmeli.
14. [ ] **Mağaza Onayı Sonrası Bekleyen Yayınlar *(Şu an bu adımda bekleniyor — 20.12.2026)*:**
   - iOS `1.0.0` onaylandıktan sonra doğrudan ortak **`1.0.2`** (`CURRENT_PROJECT_VERSION 8`, `kloda-ios-signing`) güncellemesini yayınlamak.
   - Android kapalı test / mağaza güncellemesi olarak ortak **`1.0.2`** (`versionCode 3`, `kloda-android-signing`) yayınlamak.
   - macOS `1.0.0` onaylandıktan sonra **`1.0.5`** güncellemesini yayınlamak (`kloda-macos-signing`).

## 4. `v1.1.0` Öncelik Sıralı Yol Haritası

*(Gerektiğinde aşağıdaki maddeler öncelik sırasına göre `v1.0.X` ara sürümlerine çekilebilir.)*

### Öncelik 1 — Kenar Durumlar & Cihaz Doğrulamaları
1. [x] **iOS Sınırlı Erişim (`Limited Access`) Desteği:** Seçilen öğelerle sınırlı erişim akışı ve sayacın yanında bilgilendirme metni (`Kloda yalnızca izin verdiğiniz fotoğrafları görebiliyor`) — Mobil `v1.0.2` kapsamına alındı ve doğrulandı.
2. [x] **Android PC `blocked` Öğelerde "Atla / Yeniden dene" Ekranı** — Mobil `v1.0.2` kapsamına alındı ve doğrulandı.
3. [ ] **iOS İleri PhotoKit & Fiziksel Cihaz Testleri:** `PHCloudIdentifier` (telefon değişikliğinde aday eşleştirme + çapraz cihaz hash doğrulama), iOS 26+ `BGContinuedProcessingTask` ile arka planda iCloud indirme + arka plan Keychain doğrulaması, fiziksel iPhone kabul kriterleri (Wi-Fi kaybı/staging temizliği, düşük alan yeniden ölçüm, ciddi ısınma).

### Öncelik 2 — Yeni Sağlayıcılar & Platform Genişlemesi
4. **Google Drive** (OAuth marka doğrulamasıyla).
5. **Amazon S3 / S3-Compatible.**
6. **Linux Desktop.**

## 5. V2 Mimarisi (V1.1 Stabilizasyonu Sonrası)

1. **Faz V2-1:** Common Native Backup Engine (`kloda-native-sync`) — yinelenen Kotlin/Swift protokol dosyalarını tek Scheduler/Job/Journal/Restore motoru + ince `TransportAdapter` katmanına indirmek.
2. **Faz V2-2:** Unified Rust Cargo Workspace, tek mobil native kütüphane (`libkloda_core`) ve `tools/` sadeleştirmesi.
3. **Faz V2-3:** Kalan sağlayıcılar (`box`, `mega`, `cloudme`, `google-cloud-storage`, `kolab-now`), WebDAV klasör tarayıcısı, LAN keşfi (`mDNS`/`Bonjour` + 6 haneli PAKE kodu) ve **Cloudflare Workers Paid (\$5/ay — Durable Objects WebSocket Hibernation)** değerlendirmesi.
