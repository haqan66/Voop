# Satış Paneli — Hosting kurulumu (Linux + PHP)

Sentos'tan **yalnızca okuyarak** (GET) ürün ve sipariş verisini çeker, kendi SQLite veritabanında saklar ve şifreli bir web panelinde gösterir. Sentos'a hiçbir veri gönderilmez, güncellenmez, silinmez.

## Gereksinimler

- PHP **7.4 veya üzeri** (8.x önerilir)
- PHP eklentileri: `pdo_sqlite`, `curl`, `json`, `mbstring`; ürün küçük resimleri için `gd` (yoksa tam boy resim kullanılır)
- Apache (`.htaccess` ile koruma). Nginx kullanıyorsanız aşağıdaki **Güvenlik** bölümüne bakın.

## Kurulum

1. **Dosyaları yükleyin:** Bu `panel` klasörünü hostinge, örneğin `public_html/panel/` olarak yükleyin (FTP veya cPanel Dosya Yöneticisi → ZIP yükle → Çıkart).
2. **Ayar dosyası:** `config.php` içinde (yoksa `config.sample.php` dosyasını `config.php` adıyla kopyalayın):
   - `api_url`, `api_key`, `api_secret` → Sentos paneli > Hesabım > API Bilgileri
   - `panel_password` → panele giriş şifreniz (mutlaka değiştirin)
   - `storage_dir` → isteğe bağlı; mümkünse web kökünün dışında bir klasör. Boş bırakılırsa `panel/storage` kullanılır (`.htaccess` ile korunur).
3. **Yazma izni:** `storage` klasörü (ve içindeki `sentos.db`) PHP tarafından yazılabilir olmalı (klasör 755/775, dosya 644/664).
4. **Hazır veri:** Paketle gelen `storage/sentos.db` ve `storage/images/` mevcut ürün ve siparişleri içerir; panel ilk açılışta doğrudan bunları gösterir. Veritabanı boşsa giriş sonrası **Verileri çek** düğmesi çıkar.
5. Tarayıcıda `https://alanadiniz.com/panel/` adresini açıp şifreyle girin.

## Veri çekme

Zamanlanmış görev (cron) kullanılmaz; veriler panelin sağ üstündeki **Veri çek** düğmesiyle elle çekilir:

| Seçenek | Ne yapar | Süre |
|---|---|---|
| **Siparişler** (tarih aralığı) | Seçilen aralıktaki yeni siparişler ve durum değişiklikleri; uzun aralıklar ay ay çekilir | 15 gün ≈ 1–2 dk |
| **Ürünler ve stoklar** | Fiyat, depo stokları, platform entegrasyonları, ilk resim | 2–4 dk |
| **Hepsi** | Ürünler + son 14 günün siparişleri | 3–6 dk |

- Sentos'a yalnızca okuma (GET) isteği gönderilir. Aynı anda iki çekme çalışmaz.
- İşlem sürerken pencereyi kapatmayın. Bağlantı koparsa işlem sunucuda devam eder; birkaç dakika sonra sayfayı yenileyin.
- Çok uzun aralıklar (ör. bütün yıl) hostingin süre sınırına takılabilir; bu durumda aralığı aylara bölerek çekin.

## Güvenlik

- Panel şifreyle korunur; 3 hatalı denemeden sonra her deneme yavaşlatılır. Oturum 12 saat hareketsizlikte kapanır.
- `config.php`, `lib/`, `templates/`, `storage/` ve veritabanı dosyaları `.htaccess` ile dışarıya kapalıdır.
- **Nginx** kullanıyorsanız `.htaccess` çalışmaz: `storage_dir`'i mutlaka web kökü dışına alın ve sunucu ayarında `lib/`, `templates/`, `config.php` erişimini engelleyin.
- Veritabanında müşteri adı soyadı ve il/ilçe tutulur; telefon, e-posta, TC kimlik ve açık adres **alınmaz**.
- Mümkünse siteyi HTTPS ile kullanın.

## Dosyalar

| Dosya | Görev |
|---|---|
| `index.php` | Giriş ekranı ve panel (Ana Sayfa, Ürünler, Raporlar) |
| `sync.php` | Paneldeki **Veri çek** düğmesinin arka ucu |
| `img.php` | Ürün resimlerini yalnızca giriş yapmış kullanıcıya sunar |
| `lib/SentosClient.php` | Yalnızca-GET Sentos istemcisi |
| `lib/Sync.php` | Sentos → veritabanı aktarımı |
| `lib/PanelData.php` | Panel verisinin hazırlanması |
| `templates/dashboard.html` | Panel arayüzü |

Veritabanı şeması Python aracıyla (`../sentos_db.py`) aynıdır; `sentos.db` dosyası iki araç arasında taşınabilir.
