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

## Veritabanını güncelleme

Panelin sağ üstündeki yeşil **Veritabanını güncelle** düğmesine bir kez tıklamanız yeterli (veya doğrudan `https://alanadiniz.com/panel/guncelle.php` adresini açıp düğmeye basın). Tek tıkla:

1. Veritabanı tabloları kontrol edilir; yeni sürümle gelen eksik tablolar oluşturulur (mevcut veriye dokunulmaz).
2. Tüm ürünlerin **stok ve fiyatları** güncellenir; yeni ürünler resmi ve platform bilgisiyle eklenir.
3. **Son 10 günün siparişleri** (ve son kayıttan bu yana gelenler) çekilir; kargo, teslim ve iptal durumları güncellenir.

Genellikle 20–60 saniye sürer (Sentos yoğunsa 2–3 dakika). Sentos'a yalnızca okuma (GET) isteği gönderilir.

**Gelişmiş** düğmesinde ayrıca: belirli bir tarih aralığındaki siparişleri çekme ve tüm ürünlerin platform entegrasyonlarını baştan çekme (*Ürünler (tam)*, 5–10 dakika) seçenekleri vardır. Platform entegrasyonunu değiştirdiyseniz arada bir *Ürünler (tam)* çalıştırın.

## Stok Takip

Menüdeki **Stok Takip** sayfası seçilen deponun (varsayılan **Full Portiga**) stoğunun hedeflenen gün sayısını karşılayıp karşılamadığını gösterir.

- **Günlük ortalama** = son *N* günde satılan adet (iptaller hariç, tüm platformlar) ÷ *N* (varsayılan 30 gün)
- **İhtiyaç** = günlük ortalama × hedef gün (varsayılan 15 gün), yukarı yuvarlanır
- **Stok çek**: depo stoğu ihtiyacın altında; *çekilecek adet* = ihtiyaç − depo stoğu. Diğer depoların stoğu da gösterilir, yetmiyorsa uyarı verir.
- **Stok yeterli** / **Satış yok** durumları ayrıca listelenir. Depo, satış günü ve hedef gün sayfadan değiştirilebilir ve veritabanına kaydedilir.
- **Çekme listesi (CSV)** ile liste Excel'e alınabilir.

## Reklam giderleri

**Reklam Giderleri** sayfasından mağaza bazında (Trendyol, Hepsiburada…) şu kalemler girilir: ürün reklamları, influencer reklamları, kelime reklamları, Meta reklamları, kuponlar (hedef kitle, üründen kazan, yorum yap kazan). Kayıt günlük, haftalık veya aylık bir dönem için girilebilir; düzenlenebilir ve silinebilir.

**Raporlar** sayfasında seçili tarih aralığı için *Reklam + kupon gideri*, *ACOS* (reklam ÷ ciro), *ROAS* (ciro ÷ reklam) ve *Net kâr (tahmini)* (brüt kâr − reklam ve kupon) gösterilir; ayrıca mağaza bazlı bir tablo vardır. Birden fazla güne yayılan kayıtlar, seçilen aralığa düşen gün oranında dağıtılır.

Bu veriler yalnızca panelin kendi veritabanına (`ad_expenses`, `panel_settings` tabloları) yazılır; Sentos'a hiçbir şey gönderilmez. Tablolar panelin ilk açılışında otomatik oluşturulur.

## Satış raporları (Raporlar menüsü)

- **Platform bazlı satış**: satırlar gün/hafta/ay, sütunlar *Tüm satıcılar toplam* (ciro, adet, ortalama birim fiyat) ve her platform için ciro, adet, % ciro payı. Marka filtresi vardır.
- **Marka bazlı satış**: seçilen markanın satıldığı mağazalar sütun olarak gelir (ör. Zaroza Trendyol, Mossi Trendyol, Hepsiburada…). İleride başka API'lerden bağlanacak satıcılar da burada ek sütun olarak eşleştirilecektir.
- **Ürün bazlı satış**: ürün başına son 3 gün, son 7 gün, aylar (çeyrek grupları) ve mağaza bazında yıl toplamı satış adetleri. Ürüne tıklayınca aylık satış grafiği (adet çubukları + ortalama satış fiyatı çizgisi) açılır.
- Tüm tablolar başlığa tıklanarak sıralanır ve **Excel'e aktar (CSV)** ile indirilir. İptaller hariç, ciro KDV dahildir; Ozon (USD) satışları TL toplamına katılmaz.

## Güncelleme (mevcut kuruluma)

`panel-guncelleme.zip` içindeki dosyaları mevcut `panel` klasörünün üzerine yükleyin. Pakette `config.php` ve `storage` yoktur; ayarlarınız ve resimler korunur. Yeni tablolar panel açılınca kendiliğinden oluşur.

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
| `index.php` | Giriş ekranı ve panel (Ana Sayfa, Ürünler, Stok Takip, Reklam Giderleri, Raporlar) |
| `sync.php` | **Veritabanını güncelle** / **Gelişmiş** düğmelerinin arka ucu |
| `guncelle.php` | Tek tıkla veritabanı güncelleme sayfası |
| `api.php` | Reklam gideri kaydet/sil ve panel ayarları (yalnızca panelin kendi veritabanına yazar) |
| `img.php` | Ürün resimlerini yalnızca giriş yapmış kullanıcıya sunar |
| `lib/SentosClient.php` | Yalnızca-GET Sentos istemcisi |
| `lib/Sync.php` | Sentos → veritabanı aktarımı |
| `lib/PanelData.php` | Panel verisinin hazırlanması |
| `templates/dashboard.html` | Panel arayüzü |
| `assets/hope-ui/` | Arayüz teması: [Hope UI](https://github.com/iqonicdesignofficial/hope-ui-html-admin-dashboard) (MIT lisansı, `LICENSE` dosyası). Yalnızca CSS ve başlık görseli kullanılır; jQuery/Bootstrap JS yüklenmez. |

Python aracındaki (`../sentos_db.py`) SQLite veritabanı `../sqlite_to_mysql.py` ile MySQL'e aktarılabilir. `config.php` içinde `db` bölümü silinirse panel SQLite dosyasıyla (`storage/sentos.db`) da çalışır.
