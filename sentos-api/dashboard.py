#!/usr/bin/env python3
"""
Yerel veritabanından (sentos.db) tek dosyalık web paneli üretir.
Sentos'a hiçbir istek atmaz; yalnızca veritabanını okur.

    python3 dashboard.py                 # -> data/panel.html
    python3 dashboard.py --out yol.html  # başka bir yere
"""
import base64, io, json, os, sqlite3, sys
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))


def thumb(path, size=96):
    """Ürün resmini küçük JPEG'e çevirip data URI olarak döndürür (Pillow yoksa None)."""
    if not path or not os.path.exists(path):
        return None
    try:
        from PIL import Image
        im = Image.open(path).convert("RGB")
        im.thumbnail((size, size))
        buf = io.BytesIO()
        im.save(buf, "JPEG", quality=78, optimize=True)
        return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode()
    except Exception:
        return None


def build(db_path, image_dir):
    db = sqlite3.connect(db_path)
    q = lambda sql, *a: db.execute(sql, a).fetchall()

    warehouses = q("SELECT id, name FROM warehouses ORDER BY id")
    wh_index = {w[0]: i for i, w in enumerate(warehouses)}
    stores = {(p, s): n for p, s, n in q("SELECT platform, store_id, name FROM platform_stores")}

    products, pidx = [], {}
    for (pid, sku, barcode, name, brand, cat, sale, buy, vat, img_url, img_file) in q("""
            SELECT p.id, p.sku, p.barcode, p.name, p.brand, c.name, p.sale_price, p.purchase_price, p.vat_rate,
                   p.image_url, p.image_file
            FROM products p LEFT JOIN categories c ON c.id = p.category_id ORDER BY p.name"""):
        stock = [0] * len(warehouses)
        for wid, st in q("SELECT warehouse_id, stock FROM product_stocks WHERE product_id = ?", pid):
            if wid in wh_index:
                stock[wh_index[wid]] = st
        plats = {}
        for plat, store_id, active in q("SELECT platform, store_id, active FROM product_platforms WHERE product_id = ?", pid):
            if active:
                plats.setdefault(plat, []).append(stores.get((plat, store_id)) or f"Mağaza {store_id}")
        pidx[pid] = len(products)
        products.append({
            "id": pid, "sku": sku or "", "barcode": barcode or "", "name": name or "", "brand": (brand or "").strip() or "(Markasız)",
            "category": cat or "", "sale": sale, "buy": buy, "vat": vat or 0, "stock": stock, "platforms": plats,
            "img": thumb(os.path.join(image_dir, img_file) if img_file else None) or img_url,
        })

    shops, sidx = [], {}
    orders, oidx = [], {}
    for (oid, odate, source, shop, status, total, ship, cur, cust, order_no, city) in q("""
            SELECT id, order_date, source, shop, status, total, shipping_total, currency, customer_name, order_id, city
            FROM orders ORDER BY order_date"""):
        plat = (source or "-").strip().lower()
        key = (plat, shop or "-")
        if key not in sidx:
            sidx[key] = len(shops); shops.append([plat, shop or "-"])
        oidx[oid] = len(orders)
        # [tarih-saat, mağaza idx, durum, toplam, kargo, para birimi, müşteri, platform sipariş no, il]
        orders.append([odate, sidx[key], status, total or 0, ship or 0, cur or "TL", cust or "", order_no or "", city or ""])

    lines = []
    extra = {}  # ürün kartı olmayan satırlar için sahte ürünler
    for (oid, product_id, sku, name, qty, amount, cur, vat, lstatus) in q("""
            SELECT order_id, product_id, sku, name, quantity, amount, currency, vat_rate, status FROM order_lines"""):
        if product_id in pidx:
            pi = pidx[product_id]
        else:
            k = (sku or "", name or "")
            if k not in extra:
                extra[k] = len(products)
                products.append({"id": None, "sku": sku or "", "barcode": "", "name": name or "", "brand": "(Eşleşmeyen ürün)",
                                 "category": "", "sale": None, "buy": None, "vat": vat or 0, "stock": None, "platforms": {}, "img": None})
            pi = extra[k]
        o = orders[oidx[oid]]
        cancelled = 1 if (o[2] == 6 or lstatus == "rejected") else 0
        tl = 1 if (cur or o[5] or "TL").upper() in ("TL", "TRY") else 0
        # [sipariş idx, ürün idx, adet, tutar, iptal, TL mi, kdv]
        lines.append([oidx[oid], pi, qty or 0, round(amount or 0, 2), cancelled, tl, vat or 0])

    rng = q("SELECT MIN(order_date), MAX(order_date) FROM orders")[0]
    last_sync = q("SELECT MAX(finished_at) FROM sync_log")[0][0]
    return {
        "generated": datetime.now().strftime("%Y-%m-%d %H:%M"),
        "lastSync": last_sync, "range": rng,
        "warehouses": [w[1] for w in warehouses],
        "products": products, "shops": shops, "orders": orders, "lines": lines,
    }


def main():
    out = os.path.join(HERE, "data", "panel.html")
    if "--out" in sys.argv and sys.argv[0].endswith("dashboard.py"):
        out = sys.argv[sys.argv.index("--out") + 1]
    db_path = os.environ.get("SENTOS_DB") or os.path.join(HERE, "data", "sentos.db")
    image_dir = os.environ.get("SENTOS_IMAGE_DIR") or os.path.join(HERE, "data", "images")
    data = build(db_path, image_dir)
    with open(os.path.join(HERE, "panel", "templates", "dashboard.html"), encoding="utf-8") as f:
        html = f.read()
    payload = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    html = html.replace("/*__DATA__*/null", payload).replace("<!--__TOPEXTRA__-->", "")
    os.makedirs(os.path.dirname(os.path.abspath(out)), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        f.write(html)
    print(f"Panel: {out} ({len(html) // 1024} KB) — {len(data['products'])} ürün, {len(data['orders'])} sipariş, {len(data['lines'])} satır")


if __name__ == "__main__":
    main()
