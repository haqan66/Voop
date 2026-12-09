# Sentos API

Kaynak: https://api.sentos.com.tr/docs (OpenAPI 3.0, sürüm 1.5.2). Tam şartname: [`openapi.yaml`](openapi.yaml).

## Temel bilgiler

| | |
|---|---|
| Adres | `https://firma-adi.sentos.com.tr/api` (dokümandaki sunucu: `https://api.sentos.com.tr/api`) |
| Kimlik doğrulama | Basic Auth — API anahtarı/şifresi Sentos paneli → **Hesabım** sayfasında |
| Header | `Content-Type: application/json` |
| Rate limit | Aynı gövdeyle GET: **2/dk**, POST: **12/dk** |
| Sayfalama | `page`, `size` parametreleri |

> Not: `GET /orders` için doküman "tüm parametreler opsiyonel ve **Request Body içinde** gönderilmeli" diyor.

## Sipariş durumları

`1` Onay Bekliyor · `2` Onaylandı · `3` Tedarik Sürecinde · `4` Hazırlanıyor · `5` Kargoya Verildi · `6` İptal Edildi · `99` Teslim Edildi

## Uç noktalar

### Ürünler
- `GET /products` — listele (`page`, `size`, `sku`, `barcode`, `orderby_id`)
- `GET /products/{id}` · `POST /products` · `PUT /products/{id}`
- `PUT /products/{id}/platform-variants` — varyant güncelle
- `POST /products/{id}/upload-image` — resim yükle
- `PUT /products/stocks` — **SKU/barkod ile toplu stok** (istek başına en fazla 100 kayıt; aynı anda tek istek, yoksa 429)

```json
[
  { "sku": "1357912-R7", "stocks": [{ "warehouse": 1, "stock": 150 }, { "warehouse": 2, "stock": 20 }] },
  { "barcode": "8690000000001", "stocks": { "warehouse": 1, "stock": 5 } }
]
```
`sku` önce varyant kodunda, sonra ürün kodunda aranır; ikisi birden gelirse `sku` kullanılır. Bulunamayanlar `errors` alanında döner, gövde hatalıysa tüm istek 422 ile reddedilir.

### Siparişler
- `GET /orders` — filtreler: `status`, `status_ids`, `start_date`/`end_date`, `created_*`, `updated_*`, `ship_due_*`, `order_id`, `order_code`, `orderby_field`, `orderby_direction`, `erp_transfer`, `erp_check_changed`, `is_updated`, `has_invoice`
- `GET /orders/{id}` · `POST /orders`
- `PUT /orders/{id}` — API ile oluşturulan siparişin durumu (5 → `cargo_company`, `tracking_number`, `tracking_url`; 6 → `add_stock`, `cancel_reason`, `cancel_date`; 99 → `delivery_date`)
- `PUT /orders/change-status` — toplu durum/kargo (en fazla 25, pazaryeri siparişlerinde çalışmaz, 5 ve 6 gönderilemez)
- Fatura: `POST|PUT|DELETE /orders/invoice/{id}`, `POST /orders/invoice-file/{id}`, `POST /orders/upload-invoice/{id}`, `POST|PUT /orders/invoice-binary/{id}` (base64 PDF)
- Kargo: `POST /orders/update-tracking/{id}`, `POST /orders/change-carrier/{id}`, `POST /orders/alternative-delivery/{id}`, `POST /orders/alternative-delivered/{id}`
- `GET /carriers` — platformlara göre kargo firması kodları

### Kategoriler
- `GET /categories` · `POST /categories` · `GET /categories/{id}` · `PUT /categories/{id}`

### Depolar
- `GET /warehouses` · `GET /warehouses/{id}`

### ERP
- `GET|POST|DELETE /erp/temp-products` — geçici ürünler
- `PUT /erp/order/{id}` — ERP aktarım bilgisi
- `GET /erp/matches?erp_code=` — eşleşmiş ürünler
- `PUT /erp/products` — `erp_code` ile `vat_rate`, `prices`, `stocks` güncelle
- `PUT /erp/products/price-stock` — entegrasyon fiyat/stok
- `POST /erp/erp-settings`

### Platformlar, Perakende, Satış Kanalları, İadeler
- `GET /platforms` · `GET|PUT /platforms/product/{id}`
- `GET /retails` (`page`, `size`, `sort`, `dir`) · `GET /retails/{id}`
- `GET|POST /sales-channels` · `PUT /sales-channels/{id}`
- `GET /claims` (tarih, sipariş, `platform`, `shop_id` filtreleri) · `GET /claims/{id}`

## Hosting sürümü (PHP) — `panel/`

Linux + PHP hostingde çalışan, şifreli web paneli: Ana Sayfa, Ürünler, Raporlar ve Sentos'tan **yalnızca okuyarak** veri çeken **Veri çek** düğmesi. Kurulum: [`panel/KURULUM.md`](panel/KURULUM.md). Veritabanı şeması bu klasördeki Python aracıyla aynıdır.

## Kendi bilgisayarınızda çalıştırma (Windows)

1. **Python kurun:** https://www.python.org/downloads/ → kurulumda **“Add python.exe to PATH”** kutusunu işaretleyin.
2. **Kodu indirin:** GitHub'da bu dalı ZIP olarak indirip bir klasöre çıkarın, `sentos-api` klasörünü açın.
3. **API bilgilerini girin:** `config.example.json` dosyasını kopyalayıp adını `config.local.json` yapın, Not Defteri ile açıp Sentos paneli > Hesabım > API Bilgileri'ndeki değerleri yazın.
4. **(İsteğe bağlı) Küçük resimler için:** Komut İstemi'nde `py -m pip install pillow`
5. **İlk kurulum (geçmiş siparişler):** klasörde adres çubuğuna `cmd` yazıp Enter, sonra:
   `py sentos_db.py products` ve `py sentos_db.py orders 2026-11-01 2026-12-09`
6. **Her gün:** `guncelle.bat` dosyasına çift tıklayın → ürünler + son 14 günün siparişleri çekilir, panel (`data\panel.html`) oluşturulup tarayıcıda açılır.

macOS / Linux: `python3 sentos_db.py guncelle` ve `data/panel.html` dosyasını açın.

## Yerel veritabanı (`sentos_db.py`)

Sentos'tan **yalnızca okuma (GET)** ile veri çekip SQLite veritabanına yazar. Sentos'a hiçbir veri göndermez, güncellemez veya silmez.

```bash
export SENTOS_API_URL="https://firma.sentos.com.tr/api"
export SENTOS_API_KEY="..."      # Hesabım > API Bilgileri > API Anahtar
export SENTOS_API_SECRET="..."   # API Şifre
python3 sentos_db.py products    # tüm ürünler + depo stokları + platform entegrasyonları + ilk resim
python3 sentos_db.py orders 2026-11-01 2026-12-08   # tarih aralığındaki siparişler (sipariş tarihine göre)
```

Ortam değişkeni yerine `config.local.json` da kullanılabilir (git'e eklenmez):
`{"api_url": "...", "api_key": "...", "api_secret": "..."}`

Çıktı: `data/sentos.db` ve `data/images/<ürün id>.<uzantı>` (ikisi de git dışı).

| Tablo | İçerik |
|---|---|
| `products` | ürün kodu (sku), barkod, ad, marka, kategori, satış/alış fiyatı, KDV, ilk resim (adres + yerel dosya), toplam stok |
| `product_stocks` | depo bazlı stok |
| `product_platforms` | ürünün entegre olduğu platform + mağaza, aktif mi |
| `product_platform_prices` | platform bazlı liste/satış fiyatı |
| `orders` | sipariş: platform, mağaza, tarih, durum, tutar, kargo, müşteri adı soyadı, il/ilçe (telefon, TC ve açık adres alınmaz) |
| `order_lines` | siparişteki ürünler: kod, barkod, ad, adet, fiyat, indirim, tutar, durum (`product_id` ile ürüne bağlı) |
| `v_orders` | sipariş başına tek satır özet (ürünler metin olarak) |
| `warehouses`, `categories`, `platform_stores` | sözlük tabloları |
| `v_products` | panel görünümüne benzer tek satırlık özet (stoklar ve platformlar metin olarak) |

## Web paneli (`dashboard.py`)

Veritabanından tek dosyalık bir web paneli üretir (Sentos'a istek atmaz):

```bash
python3 sentos_db.py products && python3 sentos_db.py orders 2026-12-01 2026-12-09   # verileri tazele
python3 dashboard.py                                                                  # -> data/panel.html
```

- **Ana Sayfa:** Sentos panelindeki gibi *Sipariş Sayısı / Adedi* ve *Sipariş Cirosu* (Bugün, Dün, Bu hafta, Bu ay, Bu yıl, Özel seçim; platform kartları), son 30 gün grafiği, stok uyarıları, bu ayın en çok satanları, son siparişler.
- **Ürünler:** resim, kod, ad, barkod, marka, kategori, satış/alış fiyatı, brüt marj, depo bazlı stok, son 30 gün satış, stok yeterlilik süresi, entegre platformlar (mağaza sayısıyla). Arama + marka / platform / stok durumu filtresi. Ürün adına tıklamak o ürünün raporunu açar.
- **Raporlar:** tarih, marka, ürün, platform, mağaza filtreleri. Ürün bazında alış fiyatı, ortalama satış fiyatı (siparişlerden), satılan adet, ciro, platform bazında adet + ortalama fiyat, anlık stok, stok yeterlilik, iptal, tahmini brüt kâr. Günlük grafik, marka ve platform/mağaza özetleri, iptaller, CSV dışa aktarma.

Ana sayfa cirosu Sentos paneliyle aynı şekilde sipariş toplamından (iptaller hariç), raporlar ürün satırı tutarlarından hesaplanır. Ozon (USD) TL ciroya katılmaz.

## Sonraki iş: reklam giderleri (plan)

1. **Tablo:** `ad_spend(id, date, platform, shop, brand, product_id NULL, campaign, amount, currency, note)` — gün + platform/mağaza düzeyinde, istenirse marka veya ürüne bağlanabilir.
2. **Veri girişi:** önce CSV/Excel içe aktarma (`python3 sentos_db.py ads reklam.csv`); platform reklam raporları (Trendyol, Hepsiburada, Amazon) dışa aktarılan dosyalarla yüklenir. Kalıcı bir panelde form ile elle giriş için PHP/SQLite arka uç.
3. **Panelde:** Raporlar'a *Reklam gideri*, *ROAS* (ciro ÷ reklam), *ACOS* (reklam ÷ ciro), *reklam sonrası kâr* sütunları; ana sayfaya günlük reklam harcaması kartı; ürün/marka/platform bazında dağılım (ürüne bağlanmayan harcama ciro payına göre paylaştırılır).
4. **İleride:** platform komisyonu ve kargo maliyeti de eklenerek net kâr.
