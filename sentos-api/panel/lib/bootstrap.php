<?php
/**
 * Ortak başlangıç: ayarlar, oturum, yardımcılar.
 * Bu klasördeki dosyalar doğrudan açılamaz (PANEL sabiti yoksa çıkar).
 */
if (!defined('PANEL')) { http_response_code(404); exit; }

define('PANEL_DIR', dirname(__DIR__));
mb_internal_encoding('UTF-8');

$cfgFile = PANEL_DIR . '/config.php';
if (!is_file($cfgFile)) {
    http_response_code(500);
    exit("config.php bulunamadı. config.sample.php dosyasını config.php olarak kopyalayıp düzenleyin.\n");
}
$CONFIG = require $cfgFile;
$CONFIG += [
    'timezone'       => 'Europe/Istanbul',
    'storage_dir'    => PANEL_DIR . '/storage',
    'orders_days'    => 3,
    'full_days'      => 14,
    'panel_days'     => 400,
    'session_hours'  => 12,
];
date_default_timezone_set($CONFIG['timezone']);

require __DIR__ . '/SentosClient.php';
require __DIR__ . '/Database.php';
require __DIR__ . '/Sync.php';
require __DIR__ . '/PanelData.php';

function cfg($key, $default = null)
{
    global $CONFIG;
    return array_key_exists($key, $CONFIG) ? $CONFIG[$key] : $default;
}

function storage_path($rel = '')
{
    $dir = rtrim(cfg('storage_dir'), '/');
    if (!is_dir($dir)) { @mkdir($dir, 0775, true); }
    // Apache için ek koruma (Nginx'te storage_dir'i web kökü dışına alın)
    if (!is_file($dir . '/.htaccess')) {
        @file_put_contents($dir . '/.htaccess', "<IfModule mod_authz_core.c>\n  Require all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\n  Order allow,deny\n  Deny from all\n</IfModule>\n");
        @file_put_contents($dir . '/index.html', '');
    }
    return $rel === '' ? $dir : $dir . '/' . ltrim($rel, '/');
}

function db()
{
    static $db = null;
    if ($db === null) {
        $c = cfg('db');
        $db = Database::open(is_array($c) && ($c['driver'] ?? '') === 'mysql' ? $c : ['driver' => 'sqlite', 'path' => storage_path('sentos.db')]);
    }
    return $db;
}

function sentos()
{
    return new SentosClient(cfg('api_url'), cfg('api_key'), cfg('api_secret'));
}

function h($s) { return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8'); }

// ---- oturum
function start_session()
{
    if (session_status() === PHP_SESSION_ACTIVE) { return; }
    $secure = !empty($_SERVER['HTTPS']) && $_SERVER['HTTPS'] !== 'off';
    session_name('satispaneli');
    if (PHP_VERSION_ID >= 70300) {
        session_set_cookie_params(['lifetime' => 0, 'path' => '/', 'secure' => $secure, 'httponly' => true, 'samesite' => 'Lax']);
    }
    session_start();
}

function logged_in()
{
    start_session();
    $ok = !empty($_SESSION['ok']) && !empty($_SESSION['t']) && (time() - $_SESSION['t'] < cfg('session_hours') * 3600);
    if ($ok) { $_SESSION['t'] = time(); }
    return $ok;
}

function require_login()
{
    if (!logged_in()) { header('Location: index.php'); exit; }
}

function csrf_token()
{
    start_session();
    if (empty($_SESSION['csrf'])) { $_SESSION['csrf'] = bin2hex(random_bytes(16)); }
    return $_SESSION['csrf'];
}

function check_password($given)
{
    $hash = cfg('panel_password_hash');
    if ($hash) { return password_verify($given, $hash); }
    $plain = (string)cfg('panel_password', '');
    return $plain !== '' && hash_equals($plain, (string)$given);
}

/**
 * Senkronizasyonu kilitle çalıştırır (aynı anda iki iş çalışmaz).
 * $mode: orders [gün] | products | full [gün] | range BAŞLANGIÇ BİTİŞ
 */
function run_sync($mode, array $args, callable $log)
{
    @set_time_limit(0);
    @ignore_user_abort(true);
    $lock = fopen(storage_path('sync.lock'), 'c');
    if (!$lock || !flock($lock, LOCK_EX | LOCK_NB)) {
        throw new RuntimeException('Başka bir güncelleme zaten çalışıyor, birkaç dakika sonra tekrar deneyin.');
    }
    try {
        $sync = new Sync(sentos(), db(), $log);
        $today = date('Y-m-d');
        switch ($mode) {
            case 'orders':
                $days = isset($args[0]) ? max(0, (int)$args[0]) : (int)cfg('orders_days');
                $start = date('Y-m-d', strtotime("-$days days"));
                $log("Siparişler: $start – $today");
                $log('Tamam: ' . $sync->orders($start, $today) . ' sipariş');
                break;
            case 'update':
                // tek tık güncelleme: şema + ürün/stok (platform yalnızca yeni ürünlere) + son siparişler
                $log('Veritabanı tabloları kontrol edildi.');
                $log('Ürünler ve stoklar güncelleniyor…');
                $log('Tamam: ' . $sync->products(true, false) . ' ürün');
                $max = db()->query('SELECT MAX(order_date) FROM orders')->fetchColumn();
                $start = date('Y-m-d', strtotime('-' . max(1, (int)cfg('orders_days')) . ' days'));
                // son 10 günün durum değişiklikleri (kargo, teslim, iptal) + son kayıttan bu yana gelenler
                $back = date('Y-m-d', strtotime('-10 days'));
                if ($back < $start) { $start = $back; }
                if ($max && substr($max, 0, 10) < $start) { $start = substr($max, 0, 10); }
                if (!$max) { $start = date('Y-m-d', strtotime('-' . (int)cfg('full_days') . ' days')); }
                $log('Tamam: ' . $sync->ordersRange($start, $today) . ' sipariş');
                $log('Veritabanı güncel.');
                break;
            case 'products':
                $log('Ürünler çekiliyor…');
                $log('Tamam: ' . $sync->products() . ' ürün');
                break;
            case 'full':
                $days = isset($args[0]) ? max(0, (int)$args[0]) : (int)cfg('full_days');
                $log('Ürünler çekiliyor…');
                $log('Tamam: ' . $sync->products() . ' ürün');
                $start = date('Y-m-d', strtotime("-$days days"));
                $log("Siparişler: $start – $today");
                $log('Tamam: ' . $sync->orders($start, $today) . ' sipariş');
                break;
            case 'range':
                if (count($args) < 2 || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $args[0]) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $args[1])) {
                    throw new InvalidArgumentException('Kullanım: range YYYY-AA-GG YYYY-AA-GG');
                }
                if (!db()->query('SELECT COUNT(*) FROM products')->fetchColumn()) {
                    $log('Önce ürünler çekiliyor…');
                    $sync->products();
                }
                $log('Tamam: ' . $sync->ordersRange($args[0], $args[1]) . ' sipariş');
                break;
            default:
                throw new InvalidArgumentException("Bilinmeyen işlem: $mode (orders, products, full, range)");
        }
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}
