<?php
/**
 * Panelin kendi veritabanına yazan işlemler: reklam gideri kaydet/sil, panel ayarları.
 * Sentos'a HİÇBİR istek göndermez (Sentos yalnızca sync.php üzerinden, yalnızca GET ile okunur).
 */
define('PANEL', 1);
require __DIR__ . '/lib/bootstrap.php';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');

function out($code, array $data) { http_response_code($code); echo json_encode($data, JSON_UNESCAPED_UNICODE); exit; }

if ($_SERVER['REQUEST_METHOD'] !== 'POST') { out(405, ['ok' => false, 'error' => 'POST gerekli']); }
if (!logged_in()) { out(401, ['ok' => false, 'error' => 'Oturum süresi doldu, sayfayı yenileyip tekrar giriş yapın.']); }
if (!hash_equals(csrf_token(), (string)($_POST['csrf'] ?? ''))) { out(403, ['ok' => false, 'error' => 'Geçersiz istek, sayfayı yenileyin.']); }
session_write_close();

$db = db();
$action = (string)($_POST['action'] ?? '');
$now = date('Y-m-d H:i:s');

try {
    if ($action === 'ad_save') {
        $id = (int)($_POST['id'] ?? 0);
        $start = (string)($_POST['start_date'] ?? '');
        $end = (string)($_POST['end_date'] ?? '') ?: $start;
        $platform = mb_strtolower(trim((string)($_POST['platform'] ?? '')), 'UTF-8');
        $shop = trim((string)($_POST['shop'] ?? ''));
        if (!valid_date($start) || !valid_date($end) || $start > $end) { out(400, ['ok' => false, 'error' => 'Geçerli bir tarih / dönem girin.']); }
        if ($platform === '' || $shop === '' || mb_strlen($shop) > 255 || mb_strlen($platform) > 50) { out(400, ['ok' => false, 'error' => 'Mağaza seçin.']); }
        $vals = [];
        foreach (PanelData::AD_FIELDS as $f) {
            $v = str_replace([' ', '₺'], '', (string)($_POST[$f] ?? ''));
            if (strpos($v, ',') !== false) { $v = str_replace(['.', ','], ['', '.'], $v); }   // 1.234,56 → 1234.56
            if ($v !== '' && !is_numeric($v)) { out(400, ['ok' => false, 'error' => 'Tutarlar sayı olmalı.']); }
            $vals[$f] = round((float)$v, 2);
            if ($vals[$f] < 0 || $vals[$f] > 1e9) { out(400, ['ok' => false, 'error' => 'Tutar aralık dışı.']); }
        }
        $note = mb_substr(trim((string)($_POST['note'] ?? '')), 0, 500);
        $cols = array_merge(['start_date', 'end_date', 'platform', 'shop'], PanelData::AD_FIELDS, ['note']);
        $params = array_merge([$start, $end, $platform, $shop], array_values($vals), [$note]);
        if ($id > 0) {
            $st = $db->prepare('UPDATE ad_expenses SET ' . implode(', ', array_map(function ($c) { return "$c = ?"; }, $cols)) . ', updated_at = ? WHERE id = ?');
            $st->execute(array_merge($params, [$now, $id]));
        } else {
            $st = $db->prepare('INSERT INTO ad_expenses (' . implode(', ', $cols) . ', created_at, updated_at) VALUES (' . implode(', ', array_fill(0, count($cols) + 2, '?')) . ')');
            $st->execute(array_merge($params, [$now, $now]));
        }
        out(200, ['ok' => true, 'ads' => PanelData::ads($db)]);
    }

    if ($action === 'ad_delete') {
        $id = (int)($_POST['id'] ?? 0);
        if ($id <= 0) { out(400, ['ok' => false, 'error' => 'Kayıt bulunamadı.']); }
        $db->prepare('DELETE FROM ad_expenses WHERE id = ?')->execute([$id]);
        out(200, ['ok' => true, 'ads' => PanelData::ads($db)]);
    }

    if ($action === 'setting_save') {
        $k = (string)($_POST['k'] ?? '');
        if (!in_array($k, PanelData::SETTING_KEYS, true)) { out(400, ['ok' => false, 'error' => 'Geçersiz ayar.']); }
        $v = mb_substr((string)($_POST['v'] ?? ''), 0, 2000);
        $db->prepare('REPLACE INTO panel_settings (k, v) VALUES (?, ?)')->execute([$k, $v]);
        out(200, ['ok' => true]);
    }

    out(400, ['ok' => false, 'error' => 'Geçersiz işlem']);
} catch (Throwable $e) {
    out(500, ['ok' => false, 'error' => 'Kaydedilemedi: ' . $e->getMessage()]);
}

function valid_date($d)
{
    if (!preg_match('/^(\d{4})-(\d{2})-(\d{2})$/', $d, $m)) { return false; }
    return checkdate((int)$m[2], (int)$m[3], (int)$m[1]);
}
