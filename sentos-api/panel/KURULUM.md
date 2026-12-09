# Satış Paneli — Hosting kurulumu (Linux + PHP)

Sentos'tan **yalnızca okuyarak** (GET) ürün ve sipariş verisini çeker, kendi MySQL veritabanında saklar ve şifreli bir web panelinde gösterir. Sentos'a hiçbir veri gönderilmez, güncellenmez, silinmez.

## Gereksinimler

- PHP **7.4 veya üzeri** (8.x önerilir)
- MySQL 5.7+ veya MariaDB 10.3+ (hostingin veritabanı)
- PHP eklentileri: `pdo_mysql`, `curl`, `json`, `mbstring`; ürün küçük resimleri için `gd`
- Apache (`.htaccess` ile koruma). Nginx kullanıyorsanız aşağıdaki **Güvenlik** bölümüne bakın.

## Kurulum

1. **Veritabanını yükleyin:** Hosting panelinde veritabanını açın → **phpMyAdmin** → soldan veritabanını seçin → **İçe Aktar (Import)** → `veridokk_voop.sql` dosyasını seçip **Git/Import**. 10 tablo oluşur (ürünler, stoklar, platformlar, siparişler, sipariş satırları…).
2. **Dosyaları yükleyin:** `panel` klasörünü hostinge, örneğin `public_html/panel/` olarak yükleyin (Dosya Yöneticisi → ZIP yükle → Çıkart).
3. **Ayarlar** `panel/config.php` içindedir (paket hazır doldurulmuş gelir):
   - `db` → veritabanı adı, kullanıcı, şifre, sunucu (`localhost`, port `3306`)
   - `api_url`, `api_key`, `api_secret` → Sentos paneli > Hesabım > API Bilgileri
   - `panel_password` → panele giriş şifresi (isterseniz değiştirin)
   - `storage_dir` → ürün resimlerinin klasörü (varsayılan `panel/storage`, `.htaccess` ile korunur)
4. **Yazma izni:** `panel/storage` ve içindeki `images` klasörü PHP tarafından yazılabilir olmalı (755 veya 775).
5. Tarayıcıda `https://alanadiniz.com/panel/` adresini açıp şifreyle girin. Panel, yüklediğiniz veritabanındaki verileri hemen gösterir.

> Veritabanı boşsa (tablolar yoksa) panel ilk açılışta tabloları kendisi oluşturur ve **Verileri çek** düğmesini gösterir.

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
- **Nginx** kullanıyorsanız `.htaccess` çalışmaz: sunucu ayarında `lib/`, `templates/`, `storage/` ve `config.php` erişimini engelleyin (veya `storage_dir`'i web kökü dışına alın).
- `config.php` veritabanı ve Sentos şifrelerini içerir; kimseyle paylaşmayın, `.htaccess` ile dışarıya kapalıdır.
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

Python aracındaki (`../sentos_db.py`) SQLite veritabanı `../sqlite_to_mysql.py` ile MySQL'e aktarılabilir. `config.php` içinde `db` bölümü silinirse panel SQLite dosyasıyla (`storage/sentos.db`) da çalışır.
