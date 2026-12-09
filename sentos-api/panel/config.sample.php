<?php
// Bu dosyayı config.php adıyla kopyalayıp düzenleyin. config.php'yi kimseyle paylaşmayın.
return [
    // Sentos paneli > Hesabım > API Bilgileri
    'api_url'    => 'https://FIRMA.sentos.com.tr/api',
    'api_key'    => 'API ANAHTARINIZ',
    'api_secret' => 'API ŞİFRENİZ',

    // Veritabanı (MySQL / MariaDB). Bu bölüm silinirse SQLite dosyası (storage/sentos.db) kullanılır.
    'db' => [
        'driver' => 'mysql',
        'host'   => 'localhost',
        'port'   => 3306,
        'name'   => 'VERITABANI_ADI',
        'user'   => 'VERITABANI_KULLANICISI',
        'pass'   => 'VERITABANI_SIFRESI',
    ],

    // Panele giriş şifresi (en az 10 karakter önerilir)
    'panel_password' => 'BURAYA-GUCLU-BIR-SIFRE',
    // İsterseniz düz şifre yerine hash kullanın: php -r "echo password_hash('sifre', PASSWORD_DEFAULT);"
    // 'panel_password_hash' => '$2y$10$...',

    // Ürün resimleri (ve SQLite kullanılırsa veritabanı) klasörü. Mümkünse web kökü (public_html) DIŞINDA bir yol verin:
    // 'storage_dir' => '/home/KULLANICI/sentos-storage',
    // 'storage_dir' => __DIR__ . '/storage',

    'timezone'    => 'Europe/Istanbul',
    'orders_days' => 3,    // "Veri çek" penceresinde sipariş aralığının varsayılan başlangıcı (bugünden geriye gün)
    'full_days'   => 14,   // "Hepsi" seçeneğinde geriye kaç günün siparişi çekilir
    'panel_days'  => 400,  // panelde gösterilecek en eski sipariş (gün)
];
