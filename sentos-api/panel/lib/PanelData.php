<?php
if (!defined('PANEL')) { http_response_code(404); exit; }

/** Panel şablonunun beklediği veri yapısını veritabanından üretir (dashboard.py ile aynı biçim). */
class PanelData
{
    /** Reklam gideri kalemleri (ad_expenses sütunları) — sıra şablondaki ADF ile aynı */
    const AD_FIELDS = ['product_ads', 'influencer_ads', 'keyword_ads', 'meta_ads', 'coupon_audience', 'coupon_product', 'coupon_review'];
    const SETTING_KEYS = ['stock', 'home'];

    /** [id, başlangıç, bitiş, platform, mağaza, ...7 tutar, not] */
    public static function ads(PDO $db)
    {
        $rows = [];
        foreach ($db->query('SELECT id, start_date, end_date, platform, shop, ' . implode(', ', self::AD_FIELDS) . ', note FROM ad_expenses ORDER BY start_date DESC, id DESC')->fetchAll(PDO::FETCH_NUM) as $r) {
            $row = [(int)$r[0], (string)$r[1], (string)$r[2], (string)$r[3], (string)$r[4]];
            for ($i = 0; $i < count(self::AD_FIELDS); $i++) { $row[] = (float)$r[5 + $i]; }
            $row[] = (string)$r[5 + count(self::AD_FIELDS)];
            $rows[] = $row;
        }
        return $rows;
    }

    public static function build(PDO $db, $days = 400)
    {
        $q = function ($sql, array $a = []) use ($db) { $st = $db->prepare($sql); $st->execute($a); return $st->fetchAll(PDO::FETCH_NUM); };

        $warehouses = $q('SELECT id, name FROM warehouses ORDER BY id');
        $whIndex = [];
        foreach ($warehouses as $i => $w) { $whIndex[$w[0]] = $i; }
        $stores = [];
        foreach ($q('SELECT platform, store_id, name FROM platform_stores') as $r) { $stores[$r[0] . '|' . $r[1]] = $r[2]; }

        $stocks = []; foreach ($q('SELECT product_id, warehouse_id, stock FROM product_stocks') as $r) { $stocks[$r[0]][$r[1]] = (float)$r[2]; }
        $plats = []; foreach ($q('SELECT product_id, platform, store_id FROM product_platforms WHERE active = 1 ORDER BY platform, store_id') as $r) {
            $plats[$r[0]][$r[1]][] = isset($stores[$r[1] . '|' . $r[2]]) ? $stores[$r[1] . '|' . $r[2]] : ('Mağaza ' . $r[2]);
        }
        $imgDir = storage_path('images');

        $products = []; $pidx = [];
        foreach ($q('SELECT p.id, p.sku, p.barcode, p.name, p.brand, c.name, p.sale_price, p.purchase_price, p.vat_rate, p.image_url, p.image_file
                     FROM products p LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.name') as $r) {
            list($pid, $sku, $bc, $name, $brand, $cat, $sale, $buy, $vat, $imgUrl, $imgFile) = $r;
            $st = array_fill(0, count($warehouses), 0);
            foreach ((isset($stocks[$pid]) ? $stocks[$pid] : []) as $wid => $v) { if (isset($whIndex[$wid])) { $st[$whIndex[$wid]] = $v; } }
            $img = null;
            if ($imgFile) {
                $t = $pid . '_t.jpg';
                $f = is_file("$imgDir/$t") ? $t : $imgFile;
                $img = 'img.php?f=' . rawurlencode($f) . '&v=' . (is_file("$imgDir/$f") ? filemtime("$imgDir/$f") : 0);
            } elseif ($imgUrl) { $img = $imgUrl; }
            $pidx[$pid] = count($products);
            $products[] = [
                'id' => (int)$pid, 'sku' => (string)$sku, 'barcode' => (string)$bc, 'name' => (string)$name,
                'brand' => trim((string)$brand) !== '' ? trim((string)$brand) : '(Markasız)', 'category' => (string)$cat,
                'sale' => $sale === null ? null : (float)$sale, 'buy' => $buy === null ? null : (float)$buy, 'vat' => (float)$vat,
                'stock' => $st, 'platforms' => isset($plats[$pid]) ? $plats[$pid] : new stdClass(), 'img' => $img,
            ];
        }

        $since = date('Y-m-d', strtotime('-' . (int)$days . ' days'));
        $shops = []; $sidx = []; $orders = []; $oidx = [];
        foreach ($q('SELECT id, order_date, source, shop, status, total, shipping_total, currency, customer_name, order_id, city
                     FROM orders WHERE order_date >= ? ORDER BY order_date', [$since]) as $r) {
            list($oid, $odate, $source, $shop, $status, $total, $ship, $cur, $cust, $orderNo, $city) = $r;
            $plat = mb_strtolower(trim((string)($source ?: '-')), 'UTF-8');
            $key = $plat . '|' . ($shop ?: '-');
            if (!isset($sidx[$key])) { $sidx[$key] = count($shops); $shops[] = [$plat, $shop ?: '-']; }
            $oidx[$oid] = count($orders);
            $orders[] = [(string)$odate, $sidx[$key], (int)$status, (float)$total, (float)$ship, $cur ?: 'TL', (string)$cust, (string)$orderNo, (string)$city];
        }

        $lines = []; $extra = [];
        foreach ($q('SELECT l.order_id, l.product_id, l.sku, l.name, l.quantity, l.amount, l.currency, l.vat_rate, l.status
                     FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.order_date >= ?', [$since]) as $r) {
            list($oid, $productId, $sku, $name, $qty, $amount, $cur, $vat, $lstatus) = $r;
            if (!isset($oidx[$oid])) { continue; }
            if ($productId !== null && isset($pidx[$productId])) {
                $pi = $pidx[$productId];
            } else {
                $k = $sku . '|' . $name;
                if (!isset($extra[$k])) {
                    $extra[$k] = count($products);
                    $products[] = ['id' => null, 'sku' => (string)$sku, 'barcode' => '', 'name' => (string)$name, 'brand' => '(Eşleşmeyen ürün)',
                        'category' => '', 'sale' => null, 'buy' => null, 'vat' => (float)$vat, 'stock' => null, 'platforms' => new stdClass(), 'img' => null];
                }
                $pi = $extra[$k];
            }
            $o = $orders[$oidx[$oid]];
            $cancelled = ($o[2] === 6 || $lstatus === 'rejected') ? 1 : 0;
            $c = strtoupper($cur ?: $o[5] ?: 'TL');
            $lines[] = [$oidx[$oid], $pi, (float)$qty, round((float)$amount, 2), $cancelled, ($c === 'TL' || $c === 'TRY') ? 1 : 0, (float)$vat];
        }

        $rng = $q('SELECT MIN(order_date), MAX(order_date) FROM orders WHERE order_date >= ?', [$since])[0];
        $last = $q('SELECT MAX(finished_at) FROM sync_log')[0][0];
        $settings = [];
        foreach ($q('SELECT k, v FROM panel_settings') as $r) { $settings[$r[0]] = $r[1]; }
        $storeList = [];
        foreach ($q('SELECT platform, name FROM platform_stores ORDER BY platform, store_id') as $r) { $storeList[] = [mb_strtolower((string)$r[0], 'UTF-8'), (string)$r[1]]; }
        return [
            'generated' => date('Y-m-d H:i'), 'lastSync' => $last, 'range' => $rng,
            'warehouses' => array_map(function ($w) { return $w[1]; }, $warehouses),
            'products' => $products, 'shops' => $shops, 'stores' => $storeList, 'ads' => self::ads($db), 'settings' => $settings ?: new stdClass(), 'orders' => $orders, 'lines' => $lines,
        ];
    }
}
