<?php
if (!defined('PANEL')) { http_response_code(404); exit; }

/**
 * Sentos API istemcisi — YALNIZCA OKUMA (GET).
 * Bilerek POST/PUT/DELETE yapacak bir yöntem içermez; her istek CURLOPT_HTTPGET ile gönderilir.
 */
class SentosClient
{
    private $base;
    private $host;
    private $auth;

    public function __construct($apiUrl, $key, $secret)
    {
        if (!$apiUrl || !$key || !$secret) {
            throw new RuntimeException('config.php içinde api_url, api_key ve api_secret tanımlanmalı.');
        }
        $this->base = rtrim($apiUrl, '/');
        $this->host = parse_url($this->base, PHP_URL_HOST);
        $this->auth = $key . ':' . $secret;
    }

    private function request($url, $json = true)
    {
        $last = '';
        for ($attempt = 0; $attempt < 6; $attempt++) {
            $ch = curl_init($url);
            $opts = [
                CURLOPT_HTTPGET        => true,          // yalnızca GET
                CURLOPT_CUSTOMREQUEST  => 'GET',
                CURLOPT_RETURNTRANSFER => true,
                CURLOPT_FOLLOWLOCATION => false,
                CURLOPT_CONNECTTIMEOUT => 20,
                CURLOPT_TIMEOUT        => 180,
                CURLOPT_HTTPHEADER     => $json ? ['Content-Type: application/json', 'Accept: application/json'] : [],
            ];
            if (parse_url($url, PHP_URL_HOST) === $this->host) {   // kimlik bilgisi yalnızca Sentos'a gider
                $opts[CURLOPT_HTTPAUTH] = CURLAUTH_BASIC;
                $opts[CURLOPT_USERPWD] = $this->auth;
            }
            curl_setopt_array($ch, $opts);
            $body = curl_exec($ch);
            $code = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
            $err = curl_error($ch);
            curl_close($ch);
            if ($body !== false && $code === 200) { return $body; }
            $last = $err ?: ("HTTP $code " . mb_substr((string)$body, 0, 200));
            if ($code && !in_array($code, [429, 500, 502, 503, 504], true)) { break; }
            sleep(min(60, 10 * ($attempt + 1)));
        }
        throw new RuntimeException("Sentos isteği başarısız: $url — $last");
    }

    public function get($path, array $params = [])
    {
        $params = array_filter($params, function ($v) { return $v !== null; });
        $url = $this->base . $path . ($params ? '?' . http_build_query($params) : '');
        $data = json_decode($this->request($url), true);
        if ($data === null && json_last_error() !== JSON_ERROR_NONE) {
            throw new RuntimeException("Sentos geçersiz JSON döndürdü: $path");
        }
        return $data;
    }

    /** Sayfalı uç noktayı dolaşır; her kayıt için $fn çağrılır. */
    public function each($path, array $params, callable $fn, $size = 100)
    {
        $page = 1; $n = 0;
        while (true) {
            $d = $this->get($path, $params + ['page' => $page, 'size' => $size]);
            $rows = isset($d['data']) ? $d['data'] : [];
            foreach ($rows as $r) { $fn($r); $n++; }
            $total = isset($d['total_pages']) ? (int)$d['total_pages'] : 1;
            if ($page >= $total || !$rows) { break; }
            $page++;
        }
        return $n;
    }

    public function download($url)
    {
        return $this->request($url, false);
    }
}
