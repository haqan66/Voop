<?php
if (!defined('PANEL')) { http_response_code(404); exit; }

/** Sentos -> SQLite senkronizasyonu (Sentos tarafında yalnızca okuma). */
class Sync
{
    private $api;
    private $db;
    private $log;

    public function __construct(SentosClient $api, PDO $db, callable $log = null)
    {
        $this->api = $api;
        $this->db = $db;
        $this->log = $log ?: function ($m) {};
    }

    private function log($m) { call_user_func($this->log, $m); }

    public static function money($v)
    {
        if ($v === null) { return null; }
        $s = trim((string)$v);
        if ($s === '') { return null; }
        if (strpos($s, ',') !== false) { $s = str_replace(['.', ','], ['', '.'], $s); }
        return is_numeric($s) ? (float)$s : null;
    }

    private static function int($v)
    {
        return ($v === null || $v === '' || !is_numeric($v)) ? null : (int)$v;
    }

    private function exec($sql, array $args = [])
    {
        $st = $this->db->prepare($sql);
        $st->execute($args);
        return $st;
    }

    private function logRun($kind, $started, $n, $note = null)
    {
        $this->exec('INSERT INTO sync_log(kind, started_at, finished_at, item_count, note) VALUES (?,?,?,?,?)',
            [$kind, $started, date('Y-m-d\TH:i:s'), $n, $note]);
    }

    // ------------------------------------------------------------------ ürünler
    /**
     * $allPlatforms = false: platform entegrasyonu (ürün başına ayrı istek, yavaş) yalnızca yeni ürünler için çekilir;
     * stok, fiyat ve ürün bilgileri her durumda tümüyle güncellenir.
     */
    public function products($withImages = true, $allPlatforms = true)
    {
        $started = date('Y-m-d\TH:i:s');
        $imgDir = storage_path('images');
        if (!is_dir($imgDir)) { @mkdir($imgDir, 0775, true); }

        $this->db->beginTransaction();
        foreach ($this->api->get('/warehouses') as $w) {
            $this->exec('REPLACE INTO warehouses(id, name) VALUES (?, ?)', [$w['id'], $w['name']]);
        }
        $walk = function ($cats, $parent) use (&$walk) {
            foreach ((array)$cats as $c) {
                $this->exec('REPLACE INTO categories(id, parent_id, name) VALUES (?,?,?)',
                    [(int)$c['id'], !empty($c['parent_id']) ? (int)$c['parent_id'] : $parent, $c['name']]);
                if (!empty($c['sub_categories'])) { $walk($c['sub_categories'], $c['id']); }
            }
        };
        $walk($this->api->get('/categories'), null);
        foreach ((array)$this->api->get('/platforms') as $plat => $stores) {
            foreach ((array)$stores as $s) {
                $this->exec('REPLACE INTO platform_stores(platform, store_id, name) VALUES (?,?,?)',
                    [$plat, $s['id'], isset($s['name']) ? $s['name'] : null]);
            }
        }
        $this->db->commit();

        $products = [];
        $this->api->each('/products', [], function ($p) use (&$products) { $products[] = $p; });
        $this->log('  ' . count($products) . ' ürün listelendi');
        $known = [];
        if (!$allPlatforms) {
            foreach ($this->db->query('SELECT DISTINCT product_id FROM product_platforms')->fetchAll(PDO::FETCH_COLUMN) as $id) { $known[(int)$id] = true; }
        }
        $seen = [];
        foreach ($products as $i => $p) {
            $pid = (int)$p['id']; $seen[] = $pid;
            $images = isset($p['images']) ? (array)$p['images'] : [];
            $imgUrl = $images ? $images[0]['url'] : null;
            $imgFile = $imgUrl ? $this->saveImage($pid, $imgUrl, $imgDir, $withImages) : null;
            $stocks = [];
            foreach ((array)(isset($p['stocks']) ? $p['stocks'] : []) as $s) {
                $stocks[] = [(int)$s['warehouse'], (float)self::money($s['stock'])];
            }
            $plats = null;
            if ($allPlatforms || !isset($known[$pid])) {
              $plats = [];
              foreach ((array)$this->api->get("/platforms/product/$pid") as $entry) {
                foreach ((array)(isset($entry['platforms']) ? $entry['platforms'] : []) as $plat => $stores) {
                    foreach ((array)$stores as $s) {
                        $plats[] = [$plat, isset($s['store_id']) ? (int)$s['store_id'] : 0, !empty($s['status']) ? 1 : 0];
                    }
                }
              }
            }
            $this->db->beginTransaction();
            $this->exec('REPLACE INTO products(id, sku, barcode, name, invoice_name, brand, category_id, sale_price,
                    purchase_price, currency, vat_rate, shelf_number, image_url, image_file, total_stock, synced_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [
                $pid, $p['sku'] ?? null, $p['barcode'] ?? null, trim((string)($p['name'] ?? '')), $p['invoice_name'] ?? null,
                trim((string)($p['brand'] ?? '')), self::int($p['category_id'] ?? null), self::money($p['sale_price'] ?? null),
                self::money($p['purchase_price'] ?? null), $p['currency'] ?? null, self::money($p['vat_rate'] ?? null),
                $p['shelf_number'] ?? null, $imgUrl, $imgFile, array_sum(array_column($stocks, 1)), $started,
            ]);
            $this->exec('DELETE FROM product_stocks WHERE product_id = ?', [$pid]);
            foreach ($stocks as $s) { $this->exec('REPLACE INTO product_stocks VALUES (?,?,?)', [$pid, $s[0], $s[1]]); }
            $this->exec('DELETE FROM product_platform_prices WHERE product_id = ?', [$pid]);
            foreach ((array)($p['prices'] ?? []) as $plat => $v) {
                if (is_array($v)) {
                    $this->exec('REPLACE INTO product_platform_prices VALUES (?,?,?,?)',
                        [$pid, $plat, self::money($v['list_price'] ?? null), self::money($v['sale_price'] ?? null)]);
                }
            }
            if ($plats !== null) {
                $this->exec('DELETE FROM product_platforms WHERE product_id = ?', [$pid]);
                foreach ($plats as $r) { $this->exec('REPLACE INTO product_platforms VALUES (?,?,?,?)', [$pid, $r[0], $r[1], $r[2]]); }
            }
            $this->db->commit();
            if (($i + 1) % ($allPlatforms ? 10 : 50) === 0) { $this->log('  ' . ($i + 1) . '/' . count($products) . ' ürün'); }
        }
        if ($seen) {
            $this->exec('DELETE FROM products WHERE id NOT IN (' . implode(',', array_map('intval', $seen)) . ')');
        }
        $this->logRun('products', $started, count($products));
        return count($products);
    }

    private function saveImage($pid, $url, $dir, $download)
    {
        $ext = strtolower(pathinfo(parse_url($url, PHP_URL_PATH), PATHINFO_EXTENSION)) ?: 'jpg';
        if (!preg_match('/^(jpe?g|png|webp|gif)$/', $ext)) { $ext = 'jpg'; }
        $file = $pid . '.' . $ext;
        $path = $dir . '/' . $file;
        if (!$download) { return is_file($path) ? $file : null; }
        if (!is_file($path)) {
            try {
                file_put_contents($path, $this->api->download($url));
            } catch (Exception $e) {
                $this->log("  ! resim indirilemedi ($pid): " . $e->getMessage());
                return null;
            }
        }
        $thumb = $dir . '/' . $pid . '_t.jpg';
        if (!is_file($thumb) && function_exists('imagecreatefromstring')) {
            $im = @imagecreatefromstring((string)file_get_contents($path));
            if ($im) {
                $w = imagesx($im); $h = imagesy($im); $s = 160 / max($w, $h);
                $t = imagecreatetruecolor(max(1, (int)round($w * $s)), max(1, (int)round($h * $s)));
                imagefill($t, 0, 0, imagecolorallocate($t, 255, 255, 255));
                imagecopyresampled($t, $im, 0, 0, 0, 0, imagesx($t), imagesy($t), $w, $h);
                imagejpeg($t, $thumb, 80);
                imagedestroy($t); imagedestroy($im);
            }
        }
        return $file;
    }

    // ------------------------------------------------------------------ siparişler
    /** $start/$end: 'Y-m-d' (dahil) — sipariş tarihine göre */
    public function orders($start, $end)
    {
        $started = date('Y-m-d\TH:i:s');
        $bySku = []; $byBc = [];
        foreach ($this->db->query("SELECT id, sku, barcode FROM products") as $r) {
            if ($r['sku'] !== null && $r['sku'] !== '') { $bySku[trim($r['sku'])] = (int)$r['id']; }
            if ($r['barcode'] !== null && $r['barcode'] !== '') { $byBc[trim($r['barcode'])] = (int)$r['id']; }
        }
        $n = 0;
        $this->db->beginTransaction();
        $this->api->each('/orders', [
            'start_date' => "$start 00:00:00", 'end_date' => "$end 23:59:59",
            'orderby_field' => 'id', 'orderby_direction' => 'ASC',
        ], function ($o) use (&$n, $bySku, $byBc, $started) {
            $lines = isset($o['lines']) ? (array)$o['lines'] : [];
            $cur = ($lines && !empty($lines[0]['currency'])) ? $lines[0]['currency'] : 'TL';
            $addr = !empty($o['shipment_address']) ? $o['shipment_address'] : (!empty($o['invoice_address']) ? $o['invoice_address'] : []);
            $cust = isset($o['customer']['name']) ? trim((string)$o['customer']['name']) : '';
            // Not: telefon, e-posta, TC kimlik ve açık adres bilinçli olarak saklanmaz.
            $this->exec('REPLACE INTO orders(id, order_id, order_code, package_code, status, source, shop, shop_id,
                    order_date, total, shipping_total, currency, customer_name, city, district, cargo_provider, cargo_number,
                    has_invoice, invoice_number, payment_method, payment_status, created_at, synced_at)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [
                $o['id'], $o['order_id'] ?? null, $o['order_code'] ?? null, $o['package_code'] ?? null, self::int($o['status'] ?? null),
                $o['source'] ?? null, $o['shop'] ?? null, self::int($o['shop_id'] ?? null), $o['order_date'] ?? null,
                self::money($o['total'] ?? null), self::money($o['shipping_total'] ?? null), $cur, $cust,
                $addr['city'] ?? null, $addr['district'] ?? null, $o['cargo_provider'] ?? null, $o['cargo_number'] ?? null,
                $o['has_invoice'] ?? null, $o['invoice_number'] ?? null, $o['payment_method'] ?? null,
                $o['payment_status'] ?? null, $o['created_at'] ?? null, $started,
            ]);
            $this->exec('DELETE FROM order_lines WHERE order_id = ?', [$o['id']]);
            foreach ($lines as $i => $l) {
                $sku = trim((string)($l['sku'] ?? '')); $bc = trim((string)($l['barcode'] ?? ''));
                $pid = ($sku !== '' && isset($bySku[$sku])) ? $bySku[$sku] : (($bc !== '' && isset($byBc[$bc])) ? $byBc[$bc] : null);
                $this->exec('INSERT INTO order_lines(order_id, line_no, product_id, sku, barcode, name, quantity, list_price, price,
                        discount, amount, currency, vat_rate, status) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [
                    $o['id'], $i + 1, $pid, $l['sku'] ?? null, $l['barcode'] ?? null, trim((string)($l['name'] ?? '')),
                    self::money($l['quantity'] ?? null), self::money($l['list_price'] ?? null), self::money($l['price'] ?? null),
                    self::money($l['discount'] ?? null), self::money($l['amount'] ?? null), $l['currency'] ?? null,
                    self::money($l['vat_rate'] ?? null), $l['status'] ?? null,
                ]);
            }
            $n++;
            if ($n % 100 === 0) {
                $this->db->commit(); $this->db->beginTransaction();
                $this->log("  $n sipariş");
            }
        });
        $this->db->commit();
        $this->logRun('orders', $started, $n, "$start..$end");
        return $n;
    }

    /** Uzun aralıkları ay ay çeker (zaman aşımı riskini azaltır). */
    public function ordersRange($start, $end)
    {
        $total = 0;
        $d = new DateTime($start);
        $last = new DateTime($end);
        while ($d <= $last) {
            $monthEnd = (clone $d)->modify('last day of this month');
            if ($monthEnd > $last) { $monthEnd = clone $last; }
            $this->log('Siparişler: ' . $d->format('Y-m-d') . ' – ' . $monthEnd->format('Y-m-d'));
            $total += $this->orders($d->format('Y-m-d'), $monthEnd->format('Y-m-d'));
            $d = (clone $monthEnd)->modify('+1 day');
        }
        return $total;
    }
}
