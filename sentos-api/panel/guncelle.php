<?php
/**
 * Veritabanını güncelle — tek tık.
 * Tabloları kontrol eder (eksikse oluşturur), Sentos'tan YALNIZCA OKUYARAK (GET) stok/fiyat/yeni ürün
 * ve son siparişleri çeker. Sentos'a hiçbir veri gönderilmez, güncellenmez, silinmez.
 * Adres: https://alanadiniz.com/panel/guncelle.php  (giriş gerekir)
 */
define('PANEL', 1);
require __DIR__ . '/lib/bootstrap.php';

header('X-Content-Type-Options: nosniff');
header('Cache-Control: no-store');
require_login();

$db = db();   // bağlanırken eksik tablolar oluşturulur
$last = $db->query('SELECT MAX(finished_at) FROM sync_log')->fetchColumn();
$counts = [
    'Ürün' => (int)$db->query('SELECT COUNT(*) FROM products')->fetchColumn(),
    'Sipariş' => (int)$db->query('SELECT COUNT(*) FROM orders')->fetchColumn(),
    'Reklam kaydı' => (int)$db->query('SELECT COUNT(*) FROM ad_expenses')->fetchColumn(),
];
$csrf = json_encode(csrf_token());
?><!doctype html>
<html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Veritabanını güncelle</title>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap">
<style>
:root{color-scheme:light;--bg:#f5f6fa;--surface:#fff;--border:#e1e4e8;--text:#232d42;--text-2:#4d5560;--accent:#3a57e8;--bad:#c62828;--good:#0b8a3e}
@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#151824;--surface:#222738;--border:#30343a;--text:#eef0f2;--text-2:#c0c5cc;--accent:#5b74f0;--bad:#ef6b6b;--good:#3fbf73}}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:14px/1.5 Inter,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:16px}
.box{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:28px;width:100%;max-width:520px}
h1{font-size:20px;margin:0 0 6px}p{color:var(--text-2);margin:6px 0 14px}
.stats{display:flex;gap:18px;flex-wrap:wrap;margin:12px 0 4px;font-size:13px;color:var(--text-2)}.stats b{color:var(--text);font-size:16px;display:block}
button{font:inherit;width:100%;padding:14px;border:0;border-radius:10px;background:var(--accent);color:#fff;font-weight:650;font-size:16px;cursor:pointer;margin-top:12px}
button[disabled]{opacity:.65;cursor:default}
pre{background:var(--bg);border-radius:8px;padding:10px;max-height:300px;overflow:auto;font-size:12px;white-space:pre-wrap;margin:14px 0 0}
a{color:var(--accent)}.ok{color:var(--good);font-weight:600}.err{color:var(--bad);font-weight:600}
</style></head><body>
<div class="box">
  <h1>Veritabanını güncelle</h1>
  <p>Tek tıkla: tabloları kontrol eder, tüm ürünlerin <b>stok ve fiyatlarını</b>, yeni ürünleri ve <b>son 10 günün siparişlerini</b> (durum değişiklikleri dahil) Sentos'tan çeker. Sentos'a yalnızca okuma isteği gönderilir.</p>
  <div class="stats">
    <?php foreach ($counts as $k => $v): ?><div><b><?= number_format($v, 0, ',', '.') ?></b><?= h($k) ?></div><?php endforeach; ?>
    <div><b><?= h($last ? str_replace('T', ' ', substr($last, 0, 16)) : '–') ?></b>Son güncelleme</div>
  </div>
  <button id="go">Veritabanını güncelle</button>
  <pre id="log" hidden></pre>
  <p id="done" style="margin:14px 0 0"><a href="index.php">← Panele dön</a></p>
</div>
<script>
document.getElementById("go").onclick = function () {
  var b = this, l = document.getElementById("log"), f = new FormData();
  f.append("csrf", <?= $csrf ?>); f.append("mode", "update");
  b.disabled = true; b.textContent = "Güncelleniyor… (1–3 dakika, sayfayı kapatmayın)"; l.hidden = false; l.textContent = "Başladı…";
  fetch("sync.php", { method: "POST", body: f, credentials: "same-origin" })
    .then(function (r) { return r.json(); })
    .then(function (j) {
      l.textContent = (j.log || []).join("\n") + (j.error ? "\nHATA: " + j.error : "");
      if (j.ok) { b.textContent = "Güncellendi ✓"; document.getElementById("done").innerHTML = '<span class="ok">Veritabanı güncel.</span> <a href="index.php">Panele git →</a>'; }
      else { b.disabled = false; b.textContent = "Tekrar dene"; }
    })
    .catch(function () { b.disabled = false; b.textContent = "Tekrar dene"; l.textContent += "\nBağlantı koptu; işlem sunucuda sürüyor olabilir. Birkaç dakika sonra panele dönün."; });
};
</script>
</body></html>
