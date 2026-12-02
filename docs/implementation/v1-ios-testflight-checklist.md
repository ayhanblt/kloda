# Kloda V1 — iPhone (TestFlight) & macOS Fiziksel Kabul Test Listesi

- **Test Tarihi:** `02.12.2026`
- **iOS Sürümü / Modeli:** `__________`
- **TestFlight Build:** `1.0.0 (1)` (`com.kloda.app`)
- **macOS Paketi:** `Kloda-1.0.0-macos-arm64.dmg` (`com.kloda.desktop`)

---

## 1. Ön Hazırlık (Kurulum)

- [ ] **iPhone TestFlight kurulumu:** TestFlight uygulamasından `Kloda 1.0.0 (1)` yüklendi.
- [ ] **Ana ekran adı:** iPhone ana ekranında uygulama ikonunun altında yalnızca **`Kloda`** yazdığı görüldü.
- [ ] **Mac kurulumu (Gatekeeper):** `Kloda-1.0.0-macos-arm64.dmg` açıldı, `Kloda.app` **Applications** klasörüne taşındı ve uyarı vermeden açıldı *(uzak Mac ile deneniyorsa kendi Mac'inizden ekran paylaşımı ile QR okutulabilir)*.

---

## 2. Zorunlu Gerçek iPhone Donanım Testleri

- [ ] **Kamera ile QR Kod Tarama:**
  - Mac'te yedekleme klasörü seçilip QR kod oluşturuldu.
  - iPhone'da fotoğraf/albüm kaynağı seçildi, kamera izni verilerek QR tarandı ve Mac'ten onaylandı.
- [ ] **İlk Aktarım & Okunabilir Klasör Düzeni:**
  - En az 3–5 fotoğraf Mac'e başarıyla yedeklendi.
  - Mac hedef klasöründe `<iPhone Adı>/Photos/<gerçek_dosya_adı>` biçiminde okunabilir dosyalar oluştuğu görüldü.
- [ ] **Secure Enclave Cihaz Kimliği Sürekliliği:**
  - iPhone'da Kloda uygulaması görev yöneticisinden tamamen kapatılıp yeniden açıldı.
  - Eşleşmenin korunduğu ve cihaz kimliği / yeniden eşleştirme hatası oluşmadığı doğrulandı.
- [ ] **Live Activity (Kilit Ekranı / Dynamic Island):**
  - En az 10–20 fotoğraf/video içeren aktarım başlatıldı (`Şimdi yedekle`), ana ekrana dönülüp ekran kilitlendi.
  - Kilit ekranında *(ve destekleyen modellerde Dynamic Island'da)* Kloda Live Activity ilerleme kartının göründüğü doğrulandı.
- [ ] **Kilitli Ekranda `AfterFirstUnlock` + Arka Plan Aktarımı:**
  - iPhone kamerasıyla 2–3 yeni fotoğraf çekildi, `Şimdi yedekle` başlatılıp ekran hemen kilitlendi (veya otomatik yedekleme açıkken kilitli ekranda beklendi).
  - Ekran kilitliyken "cihaz kilitli" hatası vermeden yeni fotoğrafların Mac'e aktarıldığı doğrulandı.
- [ ] **FaceID / Cihaz Parolası ile Kurtarma Kodu:**
  - **Ayarlar → Kurtarma Kodu** açıldı; kod görüntüleme / kopyalama istendi.
  - Her seferinde FaceID veya cihaz parolası sorduğu, iptal edilirse kodun gösterilmediği doğrulandı.

---

## 3. Hızlı Ağ & UI Kontrolleri

- [ ] **Hücresel Yedekleme Varsayılan Kapalı Politikası:**
  - Wi-Fi kapatılıp mobil veriye geçildi.
  - **Ayarlar → Hücresel yedekleme** kapalıyken mobil veri üzerinden aktarım başlamadığı doğrulandı.
- [ ] **Uzaktan Doğrudan (P2P) / TURN Aktarımı:**
  - **Ayarlar → Hücresel yedekleme** onaylanıp açıldı (veya farklı bir Wi-Fi ağına geçildi).
  - Yeni 1 fotoğraf çekilip `Şimdi yedekle` basıldığında Mac'e uzaktan (**Uzaktan doğrudan (P2P)** veya **Aktarma (Relay)**) aktarım yapıldığı, tamamlandıktan sonra eski `cellular_disabled` hatasının altta kalmadığı görüldü.
- [ ] **Yerel Ağa (LAN) Otomatik Dönüş:**
  - iPhone tekrar Mac ile aynı Wi-Fi ağına bağlandığında Aktivite ekranında bağlantının **Yerel ağ (LAN)** durumuna döndüğü görüldü.
- [ ] **Tamamlandı Ekranı Butonu:**
  - Tüm dosyalar yedeklendikten sonra Durum ekranında **"Son çalışma tamamlandı"** altında **"Devam et"** yerine **"Şimdi yedekle"** butonunun göründüğü doğrulandı.
- [ ] **Bağlantı Kaldırma (İsteğe Bağlı):**
  - WebDAV / SMB / SFTP / FTPS eklenip test edildiyse, ilgili sayfada kırmızı **Kaldır** butonunun onay penceresiyle bağlantıyı temizlediği doğrulandı.

---

## 4. Bulunan Sorunlar / UI Düzeltme Notları

- [ ] *(Varsa ekran görüntüsü ve kısa açıklama buraya eklenecek)*
