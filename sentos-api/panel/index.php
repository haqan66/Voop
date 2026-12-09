<?php
/**
 * Satış Paneli — giriş + panel.
 * Sentos'a doğrudan istek atmaz; verileri yerel veritabanından gösterir.
 */
define('PANEL', 1);
require __DIR__ . '/lib/bootstrap.php';

header('X-Content-Type-Options: nosniff');
header('Referrer-Policy: same-origin');
header('Cache-Control: no-store');
start_session();

// ---- çıkış
if (isset($_POST['logout']) && hash_equals(csrf_token(), (string)($_POST['csrf'] ?? ''))) {
    $_SESSION = [];
    session_destroy();
    header('Location: index.php');
    exit;
}

// ---- giriş
$error = '';
if (isset($_POST['password'])) {
    $fails = (int)($_SESSION['fails'] ?? 0);
    if ($fails >= 3) { sleep(min(10, $fails)); }   // kaba kuvvet denemelerini yavaşlat
    if (check_password((string)$_POST['password'])) {
        session_regenerate_id(true);
        $_SESSION['ok'] = 1; $_SESSION['t'] = time(); $_SESSION['fails'] = 0;
        header('Location: index.php');
        exit;
    }
    $_SESSION['fails'] = $fails + 1;
    $error = 'Şifre hatalı.';
}

if (!logged_in()) {
    page_login($error);
    exit;
}

// ---- veri yoksa kurulum ekranı
$db = db();
$hasProducts = (int)$db->query('SELECT COUNT(*) FROM products')->fetchColumn();
$hasOrders = (int)$db->query('SELECT COUNT(*) FROM orders')->fetchColumn();
if (!$hasProducts || !$hasOrders) {
    page_setup($hasProducts, $hasOrders);
    exit;
}

// ---- panel
$data = PanelData::build($db, (int)cfg('panel_days'));
$json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_PARTIAL_OUTPUT_ON_ERROR);
$json = str_replace('</', '<\/', $json);
$tpl = file_get_contents(__DIR__ . '/templates/dashboard.html');
$extra = '<form method="post" style="display:inline;margin:0">'
    . '<button class="btn" type="button" id="dbup-btn" title="Sentos\'tan yeni siparişleri, stokları ve fiyatları çeker (yalnızca okuma)" style="padding:2px 10px;font-size:11px;margin:2px 4px 0 0;background:var(--accent);color:#fff;border-color:var(--accent)">Veritabanını güncelle</button>'
    . '<button class="btn" type="button" id="sync-btn" style="padding:2px 8px;font-size:11px;margin:2px 4px 0 0">Gelişmiş</button>'
    . '<input type="hidden" name="csrf" value="' . h(csrf_token()) . '">'
    . '<button class="btn" name="logout" value="1" style="padding:2px 8px;font-size:11px;margin:2px 4px 0 0">Çıkış</button></form>'
    . sync_dialog();
echo str_replace(['/*__DATA__*/null', '/*__CSRF__*/""', '<!--__TOPEXTRA__-->'], [$json, json_encode(csrf_token()), $extra], $tpl);
exit;

// =====================================================================
function sync_dialog()
{
    $csrf = json_encode(csrf_token());
    $today = date('Y-m-d');
    $from = date('Y-m-d', strtotime('-' . (int)cfg('orders_days') . ' days'));
    return <<<HTML
<dialog id="sync-dlg" style="border:1px solid var(--border);border-radius:14px;padding:0;background:var(--surface);color:var(--text);width:min(440px,92vw);text-align:left">
  <form method="dialog" id="sync-form" style="padding:20px;display:flex;flex-direction:column;gap:12px;font-size:13px">
    <div style="font-size:17px;font-weight:650">Sentos'tan veri çek</div>
    <div style="color:var(--text-3);font-size:12px;margin-top:-6px">Sentos'a yalnızca okuma isteği gönderilir; hiçbir veri değiştirilmez.</div>
    <label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="mode" value="update" checked> <span><b>Veritabanını güncelle (önerilen)</b><br><span style="color:var(--text-3)">Tüm ürünlerin stok ve fiyatları, yeni ürünler, son 10 günün siparişleri ve durum değişiklikleri · 1–3 dakika</span></span></label>
    <label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="mode" value="range"> <span><b>Siparişler</b><br><span style="color:var(--text-3)">Seçilen tarih aralığındaki yeni siparişler ve durum değişiklikleri</span></span></label>
    <div id="sync-dates" style="display:flex;gap:8px;padding-left:24px;flex-wrap:wrap">
      <input type="date" name="start" value="$from" max="$today" class="btn"> <input type="date" name="end" value="$today" max="$today" class="btn">
    </div>
    <label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="mode" value="products"> <span><b>Ürünler (tam)</b><br><span style="color:var(--text-3)">Tüm ürünlerin platform entegrasyonları dahil · 5–10 dakika</span></span></label>
    <label style="display:flex;gap:8px;align-items:flex-start"><input type="radio" name="mode" value="full"> <span><b>Hepsi (tam)</b><br><span style="color:var(--text-3)">Ürünler (tam) + son 14 günün siparişleri · 6–12 dakika</span></span></label>
    <pre id="sync-log" hidden style="background:var(--surface-2);border-radius:8px;padding:8px 10px;max-height:180px;overflow:auto;font-size:12px;white-space:pre-wrap;margin:0"></pre>
    <div style="display:flex;gap:8px;justify-content:flex-end">
      <button class="btn" type="button" id="sync-cancel">Kapat</button>
      <button class="btn" type="button" id="sync-go" style="background:var(--accent);color:#fff;border-color:var(--accent)">Veriyi çek</button>
    </div>
  </form>
</dialog>
<script>
document.addEventListener("DOMContentLoaded", function () {
  var dlg = document.getElementById("sync-dlg"), form = document.getElementById("sync-form"), go = document.getElementById("sync-go"),
      log = document.getElementById("sync-log"), dates = document.getElementById("sync-dates"), busy = false;
  document.getElementById("sync-btn").onclick = function () { if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", ""); };
  document.getElementById("sync-cancel").onclick = function () { if (!busy) dlg.close(); };
  dlg.addEventListener("cancel", function (e) { if (busy) e.preventDefault(); });
  form.addEventListener("change", function () { dates.style.opacity = form.mode.value === "range" ? 1 : .4; });
  dates.style.opacity = .4;
  document.getElementById("dbup-btn").onclick = function () {
    if (busy) return;
    form.mode.value = "update"; dates.style.opacity = .4;
    if (dlg.showModal) dlg.showModal(); else dlg.setAttribute("open", "");
    go.onclick();
  };
  go.onclick = function () {
    var f = new FormData(form); f.append("csrf", $csrf);
    busy = true; go.disabled = true; go.textContent = "Çekiliyor…"; log.hidden = false; log.textContent = "Başladı, lütfen bekleyin…";
    fetch("sync.php", { method: "POST", body: f, credentials: "same-origin" })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        log.textContent = (j.log || []).join("\\n") + (j.error ? "\\nHATA: " + j.error : "");
        busy = false;
        if (j.ok) { go.textContent = "Tamam — yenileniyor"; setTimeout(function () { location.reload(); }, 800); }
        else { go.disabled = false; go.textContent = "Tekrar dene"; }
      })
      .catch(function () {
        busy = false; go.disabled = false; go.textContent = "Tekrar dene";
        log.textContent += "\\nBağlantı koptu. İşlem sunucuda devam ediyor olabilir; birkaç dakika sonra sayfayı yenileyin.";
      });
  };
});
</script>
HTML;
}

function page_head($title)
{
    echo '<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        . '<title>' . h($title) . '</title><style>'
        . ':root{color-scheme:light;--bg:#eef0f2;--surface:#fff;--border:#e1e4e8;--text:#111418;--text-2:#4d5560;--accent:#3a8f5c;--bad:#c62828}'
        . '@media (prefers-color-scheme:dark){:root{color-scheme:dark;--bg:#111315;--surface:#1a1c1f;--border:#30343a;--text:#eef0f2;--text-2:#c0c5cc;--accent:#4caf7a;--bad:#ef6b6b}}'
        . '*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--text);font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;padding:16px}'
        . '.box{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:28px;width:100%;max-width:460px}'
        . 'h1{font-size:20px;margin:0 0 4px}p{color:var(--text-2);margin:6px 0 16px}label{display:block;font-size:13px;color:var(--text-2);margin-bottom:6px}'
        . 'input{width:100%;font:inherit;padding:10px 12px;border:1px solid var(--border);border-radius:9px;background:var(--surface);color:var(--text)}'
        . 'button{font:inherit;margin-top:14px;width:100%;padding:10px;border:0;border-radius:9px;background:var(--accent);color:#fff;font-weight:600;cursor:pointer}'
        . 'button[disabled]{opacity:.6}.err{color:var(--bad);font-size:13px;margin-top:10px}.logo{width:34px;height:34px;border-radius:9px;background:var(--accent);color:#fff;display:grid;place-items:center;font-weight:700;margin-bottom:12px}'
        . 'pre{background:var(--bg);border-radius:8px;padding:10px;max-height:260px;overflow:auto;font-size:12px;white-space:pre-wrap}code{font-size:12px}'
        . '</style></head><body>';
}

function page_login($error)
{
    page_head('Giriş — Satış Paneli');
    echo '<form class="box" method="post"><div class="logo">S</div><h1>Satış Paneli</h1><p>Devam etmek için şifrenizi girin.</p>'
        . '<label for="pw">Şifre</label><input id="pw" type="password" name="password" autocomplete="current-password" autofocus required>'
        . '<button type="submit">Giriş yap</button>' . ($error ? '<div class="err">' . h($error) . '</div>' : '') . '</form></body></html>';
}

function page_setup($hasProducts, $hasOrders)
{
    page_head('Kurulum — Satış Paneli');
    $csrf = h(csrf_token());
    echo '<div class="box"><div class="logo">S</div><h1>İlk kurulum</h1>'
        . '<p>Veritabanı henüz boş (' . (int)$hasProducts . ' ürün, ' . (int)$hasOrders . ' sipariş). Aşağıdaki düğme Sentos\'tan <b>yalnızca okuyarak</b> '
        . 'ürünleri ve son ' . (int)cfg('full_days') . ' günün siparişlerini çeker; birkaç dakika sürebilir, sayfayı kapatmayın.</p>'
        . '<button id="go">Verileri çek</button><pre id="log" hidden></pre>'
        . '<p style="margin-top:16px;font-size:12px">Hazır veritabanınız varsa <code>sentos.db</code> dosyasını depolama klasörüne yükleyip sayfayı yenileyin. Daha eski siparişler, panel açıldıktan sonra sağ üstteki <b>Veri çek</b> düğmesiyle tarih aralığı seçilerek çekilebilir.</p></div>'
        . '<script>document.getElementById("go").onclick=function(){var b=this,l=document.getElementById("log");b.disabled=true;b.textContent="Çekiliyor… (birkaç dakika)";l.hidden=false;l.textContent="Başladı…";'
        . 'var f=new FormData();f.append("csrf","' . $csrf . '");f.append("mode","full");'
        . 'fetch("sync.php",{method:"POST",body:f,credentials:"same-origin"}).then(function(r){return r.json()}).then(function(j){l.textContent=(j.log||[]).join("\n")+(j.error?"\nHATA: "+j.error:"");if(j.ok){location.reload()}else{b.disabled=false;b.textContent="Tekrar dene"}})'
        . '.catch(function(){l.textContent+="\nBağlantı koptu; işlem sunucuda sürüyor olabilir. Birkaç dakika sonra sayfayı yenileyin.";b.disabled=false;b.textContent="Tekrar dene"})}</script></body></html>';
}
