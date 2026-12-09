<?php
/** Ürün resimlerini yalnızca giriş yapmış kullanıcıya sunar. */
define('PANEL', 1);
require __DIR__ . '/lib/bootstrap.php';

if (!logged_in()) { http_response_code(401); exit; }
session_write_close();

$f = (string)($_GET['f'] ?? '');
if (!preg_match('/^\d+(_t)?\.(jpe?g|png|webp|gif)$/', $f)) { http_response_code(404); exit; }
$path = storage_path('images/' . $f);
if (!is_file($path)) { http_response_code(404); exit; }

$types = ['jpg' => 'image/jpeg', 'jpeg' => 'image/jpeg', 'png' => 'image/png', 'webp' => 'image/webp', 'gif' => 'image/gif'];
header('Content-Type: ' . $types[strtolower(pathinfo($f, PATHINFO_EXTENSION))]);
header('Content-Length: ' . filesize($path));
header('Cache-Control: private, max-age=2592000');
header('X-Content-Type-Options: nosniff');
readfile($path);
