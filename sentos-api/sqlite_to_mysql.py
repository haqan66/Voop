#!/usr/bin/env python3
"""
SQLite veritabanını (sentos.db) MySQL/MariaDB'ye aktarılabilir bir .sql dosyasına çevirir.
Tablo yapısı panel/lib/Database.php içindeki MySQL şemasından alınır.

    python3 sqlite_to_mysql.py data/sentos.db sentos_mysql.sql

Çıkan dosya phpMyAdmin > İçe Aktar ile yüklenebilir (mevcut tablolar silinip yeniden oluşturulur).
"""
import os, re, sqlite3, sys

HERE = os.path.dirname(os.path.abspath(__file__))
TABLES = ["warehouses", "categories", "platform_stores", "products", "product_stocks", "product_platforms",
          "product_platform_prices", "orders", "order_lines", "sync_log"]


def mysql_schema():
    php = open(os.path.join(HERE, "panel", "lib", "Database.php"), encoding="utf-8").read()
    m = re.search(r"SCHEMA_MYSQL = <<<'SQL'\n(.*?)\nSQL;", php, re.S)
    return m.group(1).strip()


def lit(v):
    if v is None:
        return "NULL"
    if isinstance(v, (int, float)):
        return repr(v) if isinstance(v, float) else str(v)
    s = str(v)
    s = (s.replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n").replace("\r", "\\r")
          .replace("\x00", "\\0").replace("\x1a", "\\Z"))
    return "'" + s + "'"


def main():
    src, out = sys.argv[1], sys.argv[2]
    db = sqlite3.connect(src)
    with open(out, "w", encoding="utf-8") as f:
        f.write("-- Satış Paneli veritabanı (Sentos verisi)\n-- phpMyAdmin > İçe Aktar ile yükleyin.\n\n")
        f.write("SET NAMES utf8mb4;\nSET FOREIGN_KEY_CHECKS = 0;\nSET SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';\n\n")
        for t in reversed(TABLES):
            f.write(f"DROP TABLE IF EXISTS `{t}`;\n")
        f.write("\n" + mysql_schema().rstrip(";") + ";\n\n")
        total = 0
        for t in TABLES:
            cols = [r[1] for r in db.execute(f"PRAGMA table_info({t})")]
            rows = db.execute(f"SELECT {', '.join(cols)} FROM {t}").fetchall()
            total += len(rows)
            for i in range(0, len(rows), 200):
                chunk = rows[i:i + 200]
                f.write(f"INSERT INTO `{t}` ({', '.join('`' + c + '`' for c in cols)}) VALUES\n")
                f.write(",\n".join("(" + ", ".join(lit(v) for v in r) + ")" for r in chunk) + ";\n")
            f.write("\n")
        f.write("SET FOREIGN_KEY_CHECKS = 1;\n")
    print(f"{out}: {total} satır, {os.path.getsize(out) // 1024} KB")


if __name__ == "__main__":
    main()
