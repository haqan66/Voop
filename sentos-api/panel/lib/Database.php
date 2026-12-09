<?php
if (!defined('PANEL')) { http_response_code(404); exit; }

/**
 * Veritabanı bağlantısı: MySQL/MariaDB (hosting) veya SQLite (yerel dosya).
 * Sorgular iki sürücüde de çalışacak şekilde yazılmıştır (REPLACE INTO, standart SQL).
 */
class Database
{
    const SCHEMA_MYSQL = <<<'SQL'
CREATE TABLE IF NOT EXISTS warehouses (
  id INT NOT NULL PRIMARY KEY,
  name VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS categories (
  id INT NOT NULL PRIMARY KEY,
  parent_id INT NULL,
  name VARCHAR(500) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS platform_stores (
  platform VARCHAR(50) NOT NULL,
  store_id INT NOT NULL,
  name VARCHAR(255) NULL,
  PRIMARY KEY (platform, store_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS products (
  id INT NOT NULL PRIMARY KEY,
  sku VARCHAR(100) NULL,
  barcode VARCHAR(100) NULL,
  name VARCHAR(1000) NULL,
  invoice_name VARCHAR(1000) NULL,
  brand VARCHAR(255) NULL,
  category_id INT NULL,
  sale_price DOUBLE NULL,
  purchase_price DOUBLE NULL,
  currency VARCHAR(10) NULL,
  vat_rate DOUBLE NULL,
  shelf_number VARCHAR(100) NULL,
  image_url VARCHAR(1000) NULL,
  image_file VARCHAR(100) NULL,
  total_stock DOUBLE NULL,
  synced_at VARCHAR(25) NULL,
  KEY ix_products_sku (sku),
  KEY ix_products_barcode (barcode)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS product_stocks (
  product_id INT NOT NULL,
  warehouse_id INT NOT NULL,
  stock DOUBLE NOT NULL,
  PRIMARY KEY (product_id, warehouse_id),
  CONSTRAINT fk_stock_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS product_platforms (
  product_id INT NOT NULL,
  platform VARCHAR(50) NOT NULL,
  store_id INT NOT NULL,
  active TINYINT NOT NULL,
  PRIMARY KEY (product_id, platform, store_id),
  CONSTRAINT fk_plat_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS product_platform_prices (
  product_id INT NOT NULL,
  platform VARCHAR(50) NOT NULL,
  list_price DOUBLE NULL,
  sale_price DOUBLE NULL,
  PRIMARY KEY (product_id, platform),
  CONSTRAINT fk_price_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS orders (
  id BIGINT NOT NULL PRIMARY KEY,
  order_id VARCHAR(100) NULL,
  order_code VARCHAR(100) NULL,
  package_code VARCHAR(100) NULL,
  status INT NULL,
  source VARCHAR(50) NULL,
  shop VARCHAR(255) NULL,
  shop_id INT NULL,
  order_date VARCHAR(19) NULL,
  total DOUBLE NULL,
  shipping_total DOUBLE NULL,
  currency VARCHAR(10) NULL,
  customer_name VARCHAR(255) NULL,
  city VARCHAR(100) NULL,
  district VARCHAR(100) NULL,
  cargo_provider VARCHAR(255) NULL,
  cargo_number VARCHAR(100) NULL,
  has_invoice VARCHAR(10) NULL,
  invoice_number VARCHAR(100) NULL,
  payment_method VARCHAR(100) NULL,
  payment_status VARCHAR(50) NULL,
  created_at VARCHAR(25) NULL,
  synced_at VARCHAR(25) NULL,
  KEY ix_orders_date (order_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS order_lines (
  order_id BIGINT NOT NULL,
  line_no INT NOT NULL,
  product_id INT NULL,
  sku VARCHAR(100) NULL,
  barcode VARCHAR(100) NULL,
  name VARCHAR(1000) NULL,
  quantity DOUBLE NULL,
  list_price DOUBLE NULL,
  price DOUBLE NULL,
  discount DOUBLE NULL,
  amount DOUBLE NULL,
  currency VARCHAR(10) NULL,
  vat_rate DOUBLE NULL,
  status VARCHAR(50) NULL,
  PRIMARY KEY (order_id, line_no),
  KEY ix_order_lines_sku (sku),
  CONSTRAINT fk_line_order FOREIGN KEY (order_id) REFERENCES orders(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS sync_log (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  kind VARCHAR(20) NULL,
  started_at VARCHAR(25) NULL,
  finished_at VARCHAR(25) NULL,
  item_count INT NULL,
  note VARCHAR(255) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS ad_expenses (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  start_date VARCHAR(10) NOT NULL,
  end_date VARCHAR(10) NOT NULL,
  platform VARCHAR(50) NOT NULL,
  shop VARCHAR(255) NOT NULL,
  product_ads DOUBLE NOT NULL DEFAULT 0,
  influencer_ads DOUBLE NOT NULL DEFAULT 0,
  keyword_ads DOUBLE NOT NULL DEFAULT 0,
  meta_ads DOUBLE NOT NULL DEFAULT 0,
  coupon_audience DOUBLE NOT NULL DEFAULT 0,
  coupon_product DOUBLE NOT NULL DEFAULT 0,
  coupon_review DOUBLE NOT NULL DEFAULT 0,
  note VARCHAR(500) NULL,
  created_at VARCHAR(19) NULL,
  updated_at VARCHAR(19) NULL,
  KEY ix_ad_dates (start_date, end_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
CREATE TABLE IF NOT EXISTS panel_settings (
  k VARCHAR(50) NOT NULL PRIMARY KEY,
  v VARCHAR(2000) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
SQL;

    const SCHEMA_SQLITE = <<<'SQL'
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
CREATE TABLE IF NOT EXISTS ad_expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT, start_date TEXT NOT NULL, end_date TEXT NOT NULL, platform TEXT NOT NULL, shop TEXT NOT NULL,
    product_ads REAL NOT NULL DEFAULT 0, influencer_ads REAL NOT NULL DEFAULT 0, keyword_ads REAL NOT NULL DEFAULT 0, meta_ads REAL NOT NULL DEFAULT 0,
    coupon_audience REAL NOT NULL DEFAULT 0, coupon_product REAL NOT NULL DEFAULT 0, coupon_review REAL NOT NULL DEFAULT 0,
    note TEXT, created_at TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS panel_settings (k TEXT PRIMARY KEY, v TEXT);
SQL;

    /** $cfg: ['driver' => 'mysql', 'host', 'port', 'name', 'user', 'pass'] veya ['driver' => 'sqlite', 'path'] */
    public static function open(array $cfg)
    {
        $driver = isset($cfg['driver']) ? $cfg['driver'] : 'sqlite';
        if ($driver === 'mysql') {
            $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4',
                $cfg['host'] ?? 'localhost', (int)($cfg['port'] ?? 3306), $cfg['name']);
            $pdo = new PDO($dsn, $cfg['user'], $cfg['pass'], [
                PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES => false,
            ]);
            $pdo->exec("SET NAMES utf8mb4 COLLATE utf8mb4_unicode_ci");
            $pdo->exec("SET time_zone = '" . date('P') . "'");
            // eksik tablo varsa (ilk kurulum veya yeni sürüm) şemayı uygula; CREATE TABLE IF NOT EXISTS mevcut veriye dokunmaz
            if (!$pdo->query("SHOW TABLES LIKE 'order_lines'")->fetchColumn() || !$pdo->query("SHOW TABLES LIKE 'panel_settings'")->fetchColumn()) {
                foreach (array_filter(array_map('trim', explode(';', self::SCHEMA_MYSQL))) as $stmt) { $pdo->exec($stmt); }
            }
            return $pdo;
        }
        $path = $cfg['path'];
        $new = !is_file($path);
        $pdo = new PDO('sqlite:' . $path);
        $pdo->setAttribute(PDO::ATTR_ERRMODE, PDO::ERRMODE_EXCEPTION);
        $pdo->setAttribute(PDO::ATTR_DEFAULT_FETCH_MODE, PDO::FETCH_ASSOC);
        $pdo->exec('PRAGMA foreign_keys = ON');
        $pdo->exec('PRAGMA busy_timeout = 15000');
        $pdo->exec('PRAGMA journal_mode = WAL');
        $pdo->exec(self::SCHEMA_SQLITE);
        if ($new) { @chmod($path, 0660); }
        return $pdo;
    }
}
