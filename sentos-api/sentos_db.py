#!/usr/bin/env python3
"""
Sentos API -> yerel SQLite veritabanı (SALT OKUMA).

Bu betik Sentos'a YALNIZCA GET isteği gönderir; hiçbir veri eklemez,
güncellemez veya silmez. `SentosReadOnly` sınıfı GET dışındaki istekleri
yapacak bir yöntem içermez.

Kullanım:
    export SENTOS_API_URL="https://firma.sentos.com.tr/api"
    export SENTOS_API_KEY="..."      # Sentos paneli > Hesabım > API Bilgileri > API Anahtar
    export SENTOS_API_SECRET="..."   # API Şifre
    python3 sentos_db.py products    # ürünleri (stok, platform, ilk resim) çeker
    python3 sentos_db.py orders 2026-11-01 2026-12-08   # tarih aralığındaki siparişleri çeker
    python3 sentos_db.py guncelle    # ürünler + son 14 günün siparişleri + panel (data/panel.html)

İsteğe bağlı: SENTOS_DB (varsayılan: data/sentos.db), SENTOS_IMAGE_DIR (varsayılan: data/images)
Bilgiler ortam değişkeni yerine `config.local.json` dosyasından da okunabilir
({"api_url": ..., "api_key": ..., "api_secret": ...}); bu dosya git'e eklenmez.
"""
import base64, json, os, sqlite3, sys, time, urllib.error, urllib.parse, urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))


def load_config():
    cfg = {}
    path = os.path.join(HERE, "config.local.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            cfg = json.load(f)
    return {
        "api_url": os.environ.get("SENTOS_API_URL") or cfg.get("api_url"),
        "api_key": os.environ.get("SENTOS_API_KEY") or cfg.get("api_key"),
        "api_secret": os.environ.get("SENTOS_API_SECRET") or cfg.get("api_secret"),
        "db": os.environ.get("SENTOS_DB") or cfg.get("db") or os.path.join(HERE, "data", "sentos.db"),
        "image_dir": os.environ.get("SENTOS_IMAGE_DIR") or cfg.get("image_dir") or os.path.join(HERE, "data", "images"),
    }


class SentosReadOnly:
    """Sentos API istemcisi — yalnızca GET. Yazma yöntemi bilerek yoktur."""

    def __init__(self, api_url, key, secret):
        if not (api_url and key and secret):
            raise SystemExit("SENTOS_API_URL, SENTOS_API_KEY ve SENTOS_API_SECRET tanımlanmalı.")
        self.base = api_url.rstrip("/")
        self.host = urllib.parse.urlparse(self.base).netloc
        self.auth = "Basic " + base64.b64encode(f"{key}:{secret}".encode()).decode()

    def _open(self, url, accept_json=True):
        req = urllib.request.Request(url, method="GET")
        if urllib.parse.urlparse(url).netloc == self.host:  # kimlik bilgisi sadece Sentos'a gider
            req.add_header("Authorization", self.auth)
        if accept_json:
            req.add_header("Content-Type", "application/json")
        assert req.get_method() == "GET"
        for attempt in range(6):
            try:
                with urllib.request.urlopen(req, timeout=180) as r:
                    return r.read()
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503, 504) and attempt < 5:
                    time.sleep(10 * (attempt + 1)); continue
                raise
            except urllib.error.URLError:
                if attempt < 5:
                    time.sleep(5 * (attempt + 1)); continue
                raise

    def get(self, path, **params):
        q = urllib.parse.urlencode({k: v for k, v in params.items() if v is not None})
        return json.loads(self._open(f"{self.base}{path}" + (f"?{q}" if q else "")))

    def download(self, url):
        return self._open(url, accept_json=False)

    def pages(self, path, size=100, **params):
        page = 1
        while True:
            d = self.get(path, page=page, size=size, **params)
            yield from d.get("data", [])
            if page >= d.get("total_pages", 1) or not d.get("data"):
                break
            page += 1


SCHEMA = """
CREATE TABLE IF NOT EXISTS warehouses (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY,
    parent_id INTEGER,
    name TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_stores (
    platform TEXT NOT NULL,
    store_id INTEGER NOT NULL,
    name TEXT,
    PRIMARY KEY (platform, store_id)
);
CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY,            -- Sentos ürün ID
    sku TEXT,                          -- ürün kodu
    barcode TEXT,
    name TEXT,
    invoice_name TEXT,
    brand TEXT,
    category_id INTEGER,               -- categories.id (Sentos bazen listede olmayan kategori döndürür)
    sale_price REAL,                   -- satış fiyatı
    purchase_price REAL,               -- alış fiyatı
    currency TEXT,
    vat_rate REAL,
    shelf_number TEXT,
    image_url TEXT,                    -- ilk resmin Sentos adresi
    image_file TEXT,                   -- ilk resmin yerel kopyası (image_dir'e göre)
    total_stock REAL,
    synced_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_products_sku ON products(sku);
CREATE INDEX IF NOT EXISTS ix_products_barcode ON products(barcode);
CREATE TABLE IF NOT EXISTS product_stocks (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    warehouse_id INTEGER NOT NULL,
    stock REAL NOT NULL,
    PRIMARY KEY (product_id, warehouse_id)
);
CREATE TABLE IF NOT EXISTS product_platforms (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,            -- trendyol, hepsiburada, amazon, ...
    store_id INTEGER NOT NULL,
    active INTEGER NOT NULL,           -- 1 = entegrasyon açık
    PRIMARY KEY (product_id, platform, store_id)
);
CREATE TABLE IF NOT EXISTS product_platform_prices (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    platform TEXT NOT NULL,
    list_price REAL,
    sale_price REAL,
    PRIMARY KEY (product_id, platform)
);
CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY,            -- Sentos sipariş ID
    order_id TEXT,                     -- platform sipariş no
    order_code TEXT,
    package_code TEXT,
    status INTEGER,                    -- 1 Onay Bekliyor, 2 Onaylandı, 3 Tedarik, 4 Hazırlanıyor, 5 Kargoda, 6 İptal, 99 Teslim
    source TEXT,                       -- platform (Trendyol, Hepsiburada, ...)
    shop TEXT,                         -- mağaza
    shop_id INTEGER,
    order_date TEXT,
    total REAL,
    shipping_total REAL,
    currency TEXT,
    customer_name TEXT,                -- adı soyadı
    city TEXT,
    district TEXT,
    cargo_provider TEXT,
    cargo_number TEXT,
    has_invoice TEXT,
    invoice_number TEXT,
    payment_method TEXT,
    payment_status TEXT,
    created_at TEXT,
    synced_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_orders_date ON orders(order_date);
CREATE TABLE IF NOT EXISTS order_lines (
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    line_no INTEGER NOT NULL,
    product_id INTEGER,                -- products.id (SKU/barkod eşleşmesi; yoksa NULL)
    sku TEXT,
    barcode TEXT,
    name TEXT,
    quantity REAL,
    list_price REAL,
    price REAL,
    discount REAL,
    amount REAL,                       -- satır tutarı (indirim sonrası, KDV dahil)
    currency TEXT,
    vat_rate REAL,
    status TEXT,                       -- accepted / rejected ...
    PRIMARY KEY (order_id, line_no)
);
CREATE INDEX IF NOT EXISTS ix_order_lines_sku ON order_lines(sku);
DROP VIEW IF EXISTS v_orders;
CREATE VIEW v_orders AS
SELECT o.id, o.order_date, o.source, o.shop, o.order_id, o.customer_name,
       CASE o.status WHEN 1 THEN 'Onay Bekliyor' WHEN 2 THEN 'Onaylandı' WHEN 3 THEN 'Tedarik Sürecinde'
            WHEN 4 THEN 'Hazırlanıyor' WHEN 5 THEN 'Kargoya Verildi' WHEN 6 THEN 'İptal Edildi'
            WHEN 99 THEN 'Teslim Edildi' ELSE o.status END AS status,
       o.total, o.shipping_total, o.currency,
       (SELECT SUM(quantity) FROM order_lines l WHERE l.order_id = o.id) AS item_count,
       (SELECT group_concat(CAST(quantity AS INTEGER) || ' x ' || COALESCE(sku, '') || ' ' || name, ' | ')
          FROM order_lines l WHERE l.order_id = o.id) AS items
FROM orders o;
CREATE TABLE IF NOT EXISTS sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT, started_at TEXT, finished_at TEXT, item_count INTEGER, note TEXT
);
DROP VIEW IF EXISTS v_products;
CREATE VIEW v_products AS
SELECT p.id, p.sku, p.barcode, p.name, p.brand,
       c.name AS category, p.sale_price, p.purchase_price, p.currency, p.vat_rate,
       p.image_url, p.image_file, p.total_stock,
       (SELECT group_concat(w.name || ': ' || CAST(s.stock AS INTEGER), ' | ')
          FROM product_stocks s JOIN warehouses w ON w.id = s.warehouse_id
         WHERE s.product_id = p.id) AS stocks,
       (SELECT group_concat(platform || ' (' || n || ')', ', ') FROM
          (SELECT platform, COUNT(*) AS n FROM product_platforms
            WHERE product_id = p.id AND active = 1 GROUP BY platform ORDER BY platform)) AS platforms,
       p.synced_at
FROM products p LEFT JOIN categories c ON c.id = p.category_id;
"""


def money(v):
    """'1.999,98' / '1999,98' / '1999.98' / '' -> float | None"""
    if v is None:
        return None
    s = str(v).strip()
    if not s:
        return None
    if "," in s:
        s = s.replace(".", "").replace(",", ".")
    try:
        return float(s)
    except ValueError:
        return None


def connect(path):
    os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
    db = sqlite3.connect(path)
    db.execute("PRAGMA foreign_keys = ON")
    db.executescript(SCHEMA)
    return db


def sync_products(api, db, image_dir, with_images=True):
    started = datetime.now().isoformat(timespec="seconds")
    os.makedirs(image_dir, exist_ok=True)

    warehouses = api.get("/warehouses")
    db.executemany("INSERT OR REPLACE INTO warehouses(id, name) VALUES (?, ?)",
                   [(w["id"], w["name"]) for w in warehouses])

    def flat(cats, parent=None):
        for c in cats:
            yield (c["id"], c.get("parent_id") or parent, c["name"])
            yield from flat(c.get("sub_categories") or [], c["id"])
    db.executemany("INSERT OR REPLACE INTO categories(id, parent_id, name) VALUES (?, ?, ?)",
                   list(flat(api.get("/categories"))))

    for platform, stores in (api.get("/platforms") or {}).items():
        db.executemany("INSERT OR REPLACE INTO platform_stores(platform, store_id, name) VALUES (?, ?, ?)",
                       [(platform, s["id"], s.get("name")) for s in stores])

    products = list(api.pages("/products"))
    seen = []
    for i, p in enumerate(products, 1):
        pid = p["id"]; seen.append(pid)
        images = p.get("images") or []
        image_url = images[0]["url"] if images else None
        image_file = None
        if image_url and with_images:
            ext = os.path.splitext(urllib.parse.urlparse(image_url).path)[1].lower() or ".jpg"
            image_file = f"{pid}{ext}"
            target = os.path.join(image_dir, image_file)
            if not os.path.exists(target):
                try:
                    with open(target, "wb") as f:
                        f.write(api.download(image_url))
                except Exception as e:  # resim inmezse ürün yine kaydedilir
                    print(f"  ! resim indirilemedi ({p.get('sku')}): {e}", file=sys.stderr)
                    image_file = None
        stocks = [(pid, s["warehouse"], money(s.get("stock")) or 0) for s in p.get("stocks") or []]
        db.execute("""INSERT OR REPLACE INTO products(id, sku, barcode, name, invoice_name, brand, category_id,
                        sale_price, purchase_price, currency, vat_rate, shelf_number, image_url, image_file,
                        total_stock, synced_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                   (pid, p.get("sku"), p.get("barcode"), (p.get("name") or "").strip(), p.get("invoice_name"),
                    (p.get("brand") or "").strip(), p.get("category_id"), money(p.get("sale_price")),
                    money(p.get("purchase_price")), p.get("currency"), money(p.get("vat_rate")),
                    p.get("shelf_number"), image_url, image_file, sum(s[2] for s in stocks), started))
        db.execute("DELETE FROM product_stocks WHERE product_id = ?", (pid,))
        db.executemany("INSERT INTO product_stocks(product_id, warehouse_id, stock) VALUES (?,?,?)", stocks)
        db.execute("DELETE FROM product_platform_prices WHERE product_id = ?", (pid,))
        db.executemany("INSERT INTO product_platform_prices(product_id, platform, list_price, sale_price) VALUES (?,?,?,?)",
                       [(pid, k, money(v.get("list_price")), money(v.get("sale_price")))
                        for k, v in (p.get("prices") or {}).items() if isinstance(v, dict)])
        # ürünün hangi platform/mağazalara entegre olduğu (ürün başına ayrı istek)
        plat_rows = []
        for entry in api.get(f"/platforms/product/{pid}") or []:
            for platform, stores in (entry.get("platforms") or {}).items():
                for s in stores or []:
                    plat_rows.append((pid, platform, s.get("store_id") or 0, 1 if s.get("status") else 0))
        db.execute("DELETE FROM product_platforms WHERE product_id = ?", (pid,))
        db.executemany("INSERT OR REPLACE INTO product_platforms(product_id, platform, store_id, active) VALUES (?,?,?,?)",
                       plat_rows)
        db.commit()
        print(f"  [{i}/{len(products)}] {p.get('sku')} — {len(plat_rows)} platform kaydı", flush=True)

    # Sentos'ta artık olmayan ürünleri yerelden kaldır
    if seen:
        db.execute(f"DELETE FROM products WHERE id NOT IN ({','.join('?' * len(seen))})", seen)
    db.execute("INSERT INTO sync_log(kind, started_at, finished_at, item_count) VALUES ('products', ?, ?, ?)",
               (started, datetime.now().isoformat(timespec="seconds"), len(products)))
    db.commit()
    return len(products)


def sync_orders(api, db, start, end):
    """start/end: 'YYYY-MM-DD' (dahil). Sipariş tarihine göre çeker."""
    started = datetime.now().isoformat(timespec="seconds")
    by_sku = {r[0]: r[1] for r in db.execute("SELECT sku, id FROM products WHERE sku <> ''")}
    by_bc = {r[0]: r[1] for r in db.execute("SELECT barcode, id FROM products WHERE barcode <> ''")}
    n = 0
    for o in api.pages("/orders", start_date=f"{start} 00:00:00", end_date=f"{end} 23:59:59",
                       orderby_field="id", orderby_direction="ASC"):
        lines = o.get("lines") or []
        cur = (lines[0].get("currency") if lines else None) or "TL"
        addr = o.get("shipment_address") or o.get("invoice_address") or {}
        db.execute("""INSERT OR REPLACE INTO orders(id, order_id, order_code, package_code, status, source, shop, shop_id,
                        order_date, total, shipping_total, currency, customer_name, city, district, cargo_provider,
                        cargo_number, has_invoice, invoice_number, payment_method, payment_status, created_at, synced_at)
                      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                   (o["id"], o.get("order_id"), o.get("order_code"), o.get("package_code"), o.get("status"),
                    o.get("source"), o.get("shop"), o.get("shop_id"), o.get("order_date"), money(o.get("total")),
                    money(o.get("shipping_total")), cur, ((o.get("customer") or {}).get("name") or "").strip(),
                    addr.get("city"), addr.get("district"), o.get("cargo_provider"), o.get("cargo_number"),
                    o.get("has_invoice"), o.get("invoice_number"), o.get("payment_method"), o.get("payment_status"),
                    o.get("created_at"), started))
        db.execute("DELETE FROM order_lines WHERE order_id = ?", (o["id"],))
        db.executemany("""INSERT INTO order_lines(order_id, line_no, product_id, sku, barcode, name, quantity, list_price,
                            price, discount, amount, currency, vat_rate, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                       [(o["id"], i, by_sku.get((l.get("sku") or "").strip()) or by_bc.get((l.get("barcode") or "").strip()),
                         l.get("sku"), l.get("barcode"), (l.get("name") or "").strip(), money(l.get("quantity")),
                         money(l.get("list_price")), money(l.get("price")), money(l.get("discount")),
                         money(l.get("amount")), l.get("currency"), money(l.get("vat_rate")), l.get("status"))
                        for i, l in enumerate(lines, 1)])
        n += 1
        if n % 100 == 0:
            db.commit(); print(f"  {n} sipariş", flush=True)
    db.execute("INSERT INTO sync_log(kind, started_at, finished_at, item_count, note) VALUES ('orders', ?, ?, ?, ?)",
               (started, datetime.now().isoformat(timespec="seconds"), n, f"{start}..{end}"))
    db.commit()
    return n


def main():
    cmd = sys.argv[1] if len(sys.argv) > 1 else "products"
    cfg = load_config()
    api = SentosReadOnly(cfg["api_url"], cfg["api_key"], cfg["api_secret"])
    db = connect(cfg["db"])
    if cmd == "products":
        n = sync_products(api, db, cfg["image_dir"], with_images="--no-images" not in sys.argv)
        print(f"Tamam: {n} ürün -> {cfg['db']}")
    elif cmd in ("update", "guncelle"):
        # ürünler + son N günün siparişleri (durum değişiklikleri için) + panel
        from datetime import date, timedelta
        days = int(sys.argv[2]) if len(sys.argv) > 2 else 14
        start, end = (date.today() - timedelta(days=days)).isoformat(), date.today().isoformat()
        print("Ürünler çekiliyor…"); sync_products(api, db, cfg["image_dir"])
        print(f"Siparişler çekiliyor ({start} – {end})…"); n = sync_orders(api, db, start, end)
        print(f"{n} sipariş güncellendi.")
        import dashboard
        dashboard.main()
    elif cmd == "orders":
        if len(sys.argv) < 4:
            raise SystemExit("Kullanım: sentos_db.py orders BAŞLANGIÇ BİTİŞ   (örn. 2026-11-01 2026-12-08)")
        n = sync_orders(api, db, sys.argv[2], sys.argv[3])
        print(f"Tamam: {n} sipariş ({sys.argv[2]} – {sys.argv[3]}) -> {cfg['db']}")
    else:
        raise SystemExit(f"Bilinmeyen komut: {cmd} (kullanılabilir: products, orders, guncelle)")


if __name__ == "__main__":
    main()
