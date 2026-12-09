<?php
if (!defined('PANEL')) { http_response_code(404); exit; }

/** SQLite veritabanı (Python aracıyla aynı şema; dosyalar birbirinin yerine kullanılabilir). */
class Database
{
    const SCHEMA = <<<'SQL'
CREATE TABLE IF NOT EXISTS warehouses (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS categories (id INTEGER PRIMARY KEY, parent_id INTEGER, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS platform_stores (platform TEXT NOT NULL, store_id INTEGER NOT NULL, name TEXT, PRIMARY KEY (platform, store_id));
CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY, sku TEXT, barcode TEXT, name TEXT, invoice_name TEXT, brand TEXT, category_id INTEGER,
    sale_price REAL, purchase_price REAL, currency TEXT, vat_rate REAL, shelf_number TEXT,
    image_url TEXT, image_file TEXT, total_stock REAL, synced_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_products_sku ON products(sku);
CREATE INDEX IF NOT EXISTS ix_products_barcode ON products(barcode);
CREATE TABLE IF NOT EXISTS product_stocks (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, warehouse_id INTEGER NOT NULL, stock REAL NOT NULL,
    PRIMARY KEY (product_id, warehouse_id)
);
CREATE TABLE IF NOT EXISTS product_platforms (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, platform TEXT NOT NULL, store_id INTEGER NOT NULL,
    active INTEGER NOT NULL, PRIMARY KEY (product_id, platform, store_id)
);
CREATE TABLE IF NOT EXISTS product_platform_prices (
    product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE, platform TEXT NOT NULL, list_price REAL, sale_price REAL,
    PRIMARY KEY (product_id, platform)
);
CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY, order_id TEXT, order_code TEXT, package_code TEXT, status INTEGER, source TEXT, shop TEXT,
    shop_id INTEGER, order_date TEXT, total REAL, shipping_total REAL, currency TEXT, customer_name TEXT, city TEXT,
    district TEXT, cargo_provider TEXT, cargo_number TEXT, has_invoice TEXT, invoice_number TEXT, payment_method TEXT,
    payment_status TEXT, created_at TEXT, synced_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_orders_date ON orders(order_date);
CREATE TABLE IF NOT EXISTS order_lines (
    order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE, line_no INTEGER NOT NULL, product_id INTEGER,
    sku TEXT, barcode TEXT, name TEXT, quantity REAL, list_price REAL, price REAL, discount REAL, amount REAL,
    currency TEXT, vat_rate REAL, status TEXT, PRIMARY KEY (order_id, line_no)
);
CREATE INDEX IF NOT EXISTS ix_order_lines_sku ON order_lines(sku);
CREATE TABLE IF NOT EXISTS sync_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, started_at TEXT, finished_at TEXT, item_count INTEGER, note TEXT
);
SQL;

    public static function open($path)
    {
        $new = !is_file($path);
        $pdo = new PDO('sqlite:' . $path);
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
        $pdo->exec('PRAGMA foreign_keys = ON');
        $pdo->exec('PRAGMA busy_timeout = 15000');
        $pdo->exec('PRAGMA journal_mode = WAL');
        $pdo->exec(self::SCHEMA);
        if ($new) { @chmod($path, 0660); }
        return $pdo;
    }
}
