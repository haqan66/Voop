<?php
/** Panelden tetiklenen güncelleme (giriş + CSRF gerekli). Sentos'a yalnızca GET gider. */
define('PANEL', 1);
require __DIR__ . '/lib/bootstrap.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

if ($_SERVER['REQUEST_METHOD'] !== 'POST') { http_response_code(405); echo json_encode(['ok' => false, 'error' => 'POST gerekli']); exit; }
if (!logged_in()) { http_response_code(401); echo json_encode(['ok' => false, 'error' => 'Oturum süresi doldu, tekrar giriş yapın.']); exit; }
if (!hash_equals(csrf_token(), (string)($_POST['csrf'] ?? ''))) { http_response_code(403); echo json_encode(['ok' => false, 'error' => 'Geçersiz istek']); exit; }

$mode = (string)($_POST['mode'] ?? 'orders');
if (!in_array($mode, ['orders', 'full', 'products', 'range', 'update'], true)) { http_response_code(400); echo json_encode(['ok' => false, 'error' => 'Geçersiz işlem']); exit; }
$args = [];
if ($mode === 'range') {
    $args = [(string)($_POST['start'] ?? ''), (string)($_POST['end'] ?? '')];
    if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $args[0]) || !preg_match('/^\d{4}-\d{2}-\d{2}$/', $args[1]) || $args[0] > $args[1]) {
        http_response_code(400); echo json_encode(['ok' => false, 'error' => 'Geçerli bir tarih aralığı seçin.']); exit;
    }
} elseif (isset($_POST['days'])) {
    $args = [(string)max(0, min(60, (int)$_POST['days']))];
}
session_write_close();   // uzun işlem sırasında oturumu kilitleme

$log = [];
try {
    run_sync($mode, $args, function ($m) use (&$log) { $log[] = $m; });
    echo json_encode(['ok' => true, 'log' => $log], JSON_UNESCAPED_UNICODE);
} catch (Throwable $e) {
    http_response_code(500);
    echo json_encode(['ok' => false, 'error' => $e->getMessage(), 'log' => $log], JSON_UNESCAPED_UNICODE);
}
