/* Barkod Kontrol — barkod eşleştirme uygulaması (telefon + web)
 * Akış: sabit Excel ürün listesini oku → barkod okut → listede var mı kontrol et
 *   → yoksa ürün adıyla ara → bulunursa barkodu "Yeni Barkod" sütununa ekle
 *   → bulunmazsa "Bulunamadı" işaretle ve yeni ürün olarak kaydet.
 * Ortak çalışma: her işlem bir "olay"dır. Olaylar aynı sitedeki api.php üzerinden
 * tüm cihazlara dağıtılır; ekran durumu olaylardan hesaplanır.
 */
(function () {
  'use strict';

  const DEFAULT_FILE = 'data/urun-listesi.xlsx';
  const SHEET_NEW = 'Yeni Ürünler';
  const SHEET_LOG = 'Tarama Geçmişi';
  const SHEET_EDIT = 'Düzenlenenler';
  const SHEET_COUNTS = 'Sayım Girişleri';
  const COL_NEW = 'Yeni Barkod';
  const COL_STATUS = 'Kontrol Durumu';
  const COL_DATE = 'Kontrol Tarihi';
  const COL_BY = 'Kontrol Eden';
  const COL_COUNT = 'Stok Adedi';
  // stok sayımındaki isteğe bağlı paket alanları (hepsi isteğe bağlı):
  //   pal = palet adedi, kpp = koli adedi (palet yazıldıysa bir paletteki koli), upk = koli içi adet
  const PACK = [
    { k: 'pal', id: 'packPal' },
    { k: 'kpp', id: 'packKpp' },
    { k: 'upk', id: 'packUpk' },
  ];
  // Excel'de ürün başına özet sütunlar: toplam palet, toplam koli, koli içi adet
  const EXCEL_PACK = [
    { k: 'pal', col: 'Palet Adedi', old: [] },
    { k: 'koli', col: 'Koli Adedi', old: ['Paletteki Koli Adedi'] },
    { k: 'upk', col: 'Koli İçi Adet', old: ['Kolideki Ürün Adedi'] },
  ];
  const POLL_MS = 4000; // ortak listeyi yoklama aralığı
  const SAME_CODE_COOLDOWN = 2500; // aynı barkodu tekrar saymamak için (ms)

  const S = { // durum etiketleri (Excel'e de bu metinler yazılır)
    MATCH: 'Eşleşti',
    NEWBC: 'Yeni Barkod Eklendi',
    NOTFOUND: 'Bulunamadı',
    NEWPROD: 'Yeni Ürün',
    NOMATCH: 'Eşleşmedi',
    NEWPROD_EDIT: 'Yeni Ürün Güncellendi',
    UNDO: 'Barkod Geri Alındı',
    DELETED: 'Kayıt Silindi',
  };

  // ------------------------------------------------------------------
  // Yardımcılar
  // ------------------------------------------------------------------
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nowIso = () => new Date().toISOString();
  const fmtDate = (iso) => {
    if (!iso) return '';
    const d = new Date(iso);
    const p = (n) => String(n).padStart(2, '0');
    return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  };
  const fmtTime = (iso) => {
    const d = new Date(iso);
    return d.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
  };

  /** Türkçe karakterleri sadeleştirip arama için normalleştirir. */
  function normText(s) {
    return String(s ?? '')
      .toLocaleLowerCase('tr')
      .replace(/ı/g, 'i').replace(/ş/g, 's').replace(/ğ/g, 'g')
      .replace(/ü/g, 'u').replace(/ö/g, 'o').replace(/ç/g, 'c')
      .normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  /** Barkod metnini temizler (boşluk vb. atar). */
  function cleanCode(v) {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'number' ? (Number.isInteger(v) ? String(v) : v.toFixed(0)) : String(v);
    return s.replace(/\s+/g, '').trim().toUpperCase();
  }

  /** Eşleştirme anahtarı: sadece rakamsa baştaki sıfırlar atılır (UPC-A ↔ EAN-13 uyumu). */
  function codeKey(v) {
    const s = cleanCode(v);
    if (!s) return '';
    if (/^\d+$/.test(s)) return s.replace(/^0+(?=\d)/, '');
    return s;
  }

  /** "8681812443401-1" veya "8681812443036T" gibi kodlar için temel barkod. */
  function baseKey(v) {
    const s = cleanCode(v);
    const m = s.match(/^0*(\d{8,14})(?:[-_./][A-Z0-9]{1,3}|[A-Z]{1,2})$/);
    return m ? m[1] : '';
  }

  /** Bir hücredeki birden fazla barkodu ayırır. */
  function splitCodes(v) {
    if (v === null || v === undefined || v === '') return [];
    if (typeof v === 'number') return [cleanCode(v)];
    return String(v).split(/[,;\n/|]+/).map(cleanCode).filter(Boolean);
  }

  function uniq(arr) { return [...new Set(arr)]; }

  // ------------------------------------------------------------------
  // Kalıcı depolama (IndexedDB)
  // ------------------------------------------------------------------
  const DB = (() => {
    let dbp = null;
    function open() {
      if (dbp) return dbp;
      dbp = new Promise((res, rej) => {
        const r = indexedDB.open('barkod-kontrol', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      return dbp;
    }
    async function op(mode, fn) {
      const db = await open();
      return new Promise((res, rej) => {
        const tx = db.transaction('kv', mode);
        const req = fn(tx.objectStore('kv'));
        tx.oncomplete = () => res(req && req.result);
        tx.onerror = () => rej(tx.error);
      });
    }
    return {
      get: (k) => op('readonly', (s) => s.get(k)).catch(() => undefined),
      set: (k, v) => op('readwrite', (s) => s.put(v, k)).catch((e) => console.warn('DB yazılamadı', e)),
      del: (k) => op('readwrite', (s) => s.delete(k)).catch(() => {}),
    };
  })();

  // ------------------------------------------------------------------
  // Uygulama durumu
  // ------------------------------------------------------------------
  let fileBuf = null;          // sabit Excel ürün listesi (ArrayBuffer)
  let book = null;             // ayrıştırılmış ürün listesi
  let index = new Map();       // barkod anahtarı → eşleşmeler
  let baseIndex = new Map();   // temel barkod → eşleşmeler

  // Her işlem bir olaydır: { id, t, by, dev, type, code, ... }
  //   scan        okutma (res: Eşleşti / Eşleşmedi, rows: eşleşen satırlar)
  //   newbc       ürüne yeni barkod eklendi (r, code)
  //   undo_newbc  eklenen yeni barkod geri alındı
  //   notfound    barkod bulunamadı olarak işaretlendi (pid)
  //   newprod     yeni ürün eklendi / güncellendi (pid, code, name, brand, note)
  //   del_newprod yeni ürün / bulunamadı kaydı silindi
  //   count       stok sayımı girişi (r veya pid, qty, mode: 'add' → toplama eklenir;
  //               mode'suz eski kayıtlar önceki girişlerin yerine geçer)
  //   count_entry_del  tek bir sayım girişi silindi (target: girişin olay id'si)
  //   count_del   ürünün tüm sayım girişleri silindi
  //   edit        ürün bilgileri düzenlendi (fields: [{ c: sütun, h: başlık, n: kaçıncı aynı başlık, v: yeni değer }])
  //   edit_reset  üründeki düzenlemeler geri alındı
  let events = new Map();      // id → olay (bu cihazın ve ekibin tüm olayları)
  let outbox = new Set();      // ortak listeye henüz gönderilmemiş olay id'leri
  let meta = { lastExport: '', epoch: '', cursor: 0 };
  let state = emptyState();    // olaylardan hesaplanan görünüm

  function emptyState() {
    return {
      added: {},       // { satırNo: [barkod, ...] }  eklenen yeni barkodlar
      checked: {},     // { satırNo: { s: durum, t: tarih, by: kişi } }
      newProducts: [], // [{ id, barcode, name, brand, note, status, t, by }]
      log: [],         // [{ t, code, result, name, by }]
      counts: {},      // { satırNo | 'n:<yeni ürün id>': { q: toplam, t, by, entries: [{ id, q, pal, kpp, upk, t, by }] } }
      edits: {},       // { satırNo: { sütunNo: { v: yeni değer, t, by } } }  ürün düzenlemeleri
      dirty: 0,        // son dışa aktarımdan beri gelen değişiklik sayısı
    };
  }

  function rid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 10); }
  const DEV_ID = (() => {
    try {
      let d = localStorage.getItem('bk-dev');
      if (!d) { d = rid(); localStorage.setItem('bk-dev', d); }
      return d;
    } catch (e) { return rid(); }
  })();
  function userName() { try { return localStorage.getItem('bk-user') || ''; } catch (e) { return ''; } }

  /** Olayları zaman sırasıyla uygulayıp ekran durumunu yeniden hesaplar. */
  function replay() {
    const st = emptyState();
    const list = [...events.values()].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : a.id < b.id ? -1 : 1));
    const findNp = (pid, code) => (pid && st.newProducts.find((n) => n.id === pid))
      || (code ? st.newProducts.find((n) => codeKey(n.barcode) === codeKey(code)) : null);
    for (const ev of list) {
      const by = ev.by || '';
      const log = (result, name) => st.log.push({ t: ev.t, code: ev.code || '', result, name: name ?? ev.name ?? '', by });
      switch (ev.type) {
        case 'scan':
          log(ev.res);
          if (ev.res === S.MATCH) evRows(ev).forEach((r) => { st.checked[r] = { s: ev.via === 'new' ? S.NEWBC : S.MATCH, t: ev.t, by }; });
          break;
        case 'newbc': {
          const r = evRows(ev)[0];
          if (r !== undefined) {
            st.added[r] = uniq([...(st.added[r] || []), ev.code]);
            st.checked[r] = { s: S.NEWBC, t: ev.t, by };
          }
          log(S.NEWBC);
          break;
        }
        case 'undo_newbc': {
          let r = evRows(ev)[0];
          if (r === undefined) { // eski kayıt: barkodu taşıyan ürünü bul
            const hit = Object.entries(st.added).find(([, codes]) => codes.includes(ev.code));
            r = hit ? +hit[0] : undefined;
          }
          if (r !== undefined) {
            const left = (st.added[r] || []).filter((c) => c !== ev.code);
            if (left.length) st.added[r] = left;
            else {
              delete st.added[r];
              if (st.checked[r] && st.checked[r].s === S.NEWBC) delete st.checked[r];
            }
          }
          log(S.UNDO);
          break;
        }
        case 'notfound':
          if (!findNp(null, ev.code)) st.newProducts.push({ id: ev.pid || ev.id, barcode: ev.code, name: '', brand: '', note: '', status: S.NOTFOUND, t: ev.t, by });
          log(S.NOTFOUND, '');
          break;
        case 'newprod': {
          let n = findNp(ev.pid, ev.prev || ev.code);
          const edit = !!(n && n.status === S.NEWPROD);
          if (!n) { n = { id: ev.pid || ev.id, t: ev.t }; st.newProducts.push(n); }
          Object.assign(n, { barcode: ev.code, name: ev.name || '', brand: ev.brand || '', note: ev.note || '', status: S.NEWPROD, by });
          log(edit ? S.NEWPROD_EDIT : S.NEWPROD);
          break;
        }
        case 'del_newprod': {
          const n = findNp(ev.pid, ev.code);
          if (n) st.newProducts = st.newProducts.filter((x) => x !== n);
          log(S.DELETED);
          break;
        }
        case 'count': {
          const key = countKey(ev);
          let c = null;
          if (key !== null) {
            const entry = { id: ev.id, q: Number(ev.qty), t: ev.t, by };
            PACK.forEach((f) => { if (ev[f.k] !== undefined && ev[f.k] !== null && ev[f.k] !== '') entry[f.k] = Number(ev[f.k]); });
            c = st.counts[key];
            if (!c || ev.mode !== 'add') c = st.counts[key] = { entries: [] }; // eski kayıtlar: değeri değiştirir
            c.entries.push(entry);
            finalizeCount(c);
          }
          log(ev.mode === 'add' && c ? `Sayım: +${fmtQty(ev.qty)} → ${fmtQty(c.q)}` : `Sayım: ${fmtQty(ev.qty)}`);
          break;
        }
        case 'count_entry_del': {
          const key = countKey(ev);
          const c = key !== null ? st.counts[key] : null;
          if (c) {
            c.entries = c.entries.filter((e) => e.id !== ev.target);
            if (c.entries.length) finalizeCount(c); else delete st.counts[key];
          }
          log('Sayım girişi silindi');
          break;
        }
        case 'count_del': {
          const key = countKey(ev);
          if (key !== null) delete st.counts[key];
          log('Sayım silindi');
          break;
        }
        case 'edit': {
          const r = evRows(ev)[0];
          if (r !== undefined) {
            const e = st.edits[r] || (st.edits[r] = {});
            (ev.fields || []).forEach((f) => { const c = resolveCol(f); if (c >= 0) e[c] = { v: String(f.v ?? ''), t: ev.t, by }; });
          }
          log('Düzenlendi');
          break;
        }
        case 'edit_reset': {
          const r = evRows(ev)[0];
          if (r !== undefined) delete st.edits[r];
          log('Düzenleme geri alındı');
          break;
        }
        default: break;
      }
    }
    applyEdits(st);
    // Ekipten biri aynı barkodu bir ürüne eklediyse "Bulunamadı" kaydı düşer
    const addedKeys = new Set(Object.values(st.added).flat().map(codeKey));
    st.newProducts = st.newProducts.filter((n) => !(n.status === S.NOTFOUND && addedKeys.has(codeKey(n.barcode))));
    st.dirty = meta.lastExport ? list.filter((e) => e.t > meta.lastExport).length : list.length;
    state = st;
  }

  function rowByKey(k) {
    const p = book && book.byKey.get(String(k));
    return p ? p.r : null;
  }

  /** Olayın ilgili olduğu ürünlerin bu listedeki satırları. Yeni olaylar ürün anahtarı (pk) taşır;
   *  önceki sürümün olayları (satır numarasıyla) stok kodu veya barkoddan eşleştirilir. */
  function evRows(ev) {
    if (!book) return [];
    if (ev.pks) return ev.pks.map(rowByKey).filter((r) => r !== null);
    if (ev.pk) { const r = rowByKey(ev.pk); return r === null ? [] : [r]; }
    if (ev.pid) return [];
    if (ev.stok) { const r = rowByKey('k:' + String(ev.stok).trim()); if (r !== null) return [r]; }
    if (ev.code && (ev.type === 'scan' || ev.type === 'count_del')) return (book.byCode.get(codeKey(ev.code)) || []).slice(0, ev.type === 'scan' ? 9 : 1);
    return [];
  }

  function countKey(ev) {
    if (ev.pid && !ev.pk) return 'n:' + ev.pid;
    const rows = evRows(ev);
    return rows.length ? String(rows[0]) : null;
  }
  function fmtQty(q) { return Number(q).toLocaleString('tr-TR', { maximumFractionDigits: 3 }); }
  const fmtV = (v) => (Array.isArray(v) ? v.map(fmtQty).join(' / ') : fmtQty(v));
  /** Girişin toplam kolisi: palet yazıldıysa palet × koli, yoksa koli. */
  function entryKoli(e) { return e.kpp === undefined ? undefined : (e.pal !== undefined ? e.pal * e.kpp : e.kpp); }
  /** Tek giriş: "1 palet · 10 koli/palet · 5 adet/koli" — palet yoksa "10 koli · 5 adet/koli" */
  function packText(e) {
    if (!e) return '';
    const hasPal = e.pal !== undefined;
    return [hasPal && `${fmtQty(e.pal)} palet`,
      e.kpp !== undefined && `${fmtQty(e.kpp)} ${hasPal ? 'koli/palet' : 'koli'}`,
      e.upk !== undefined && `${fmtV(e.upk)} adet/koli`].filter(Boolean).join(' · ');
  }
  /** Ürünün tüm girişlerinin özeti: "2 palet · 25 koli · 5 adet/koli" */
  function packSummary(c) {
    if (!c) return '';
    return [c.pal !== undefined && `${fmtQty(c.pal)} palet`,
      c.koli !== undefined && `${fmtQty(c.koli)} koli`,
      c.upk !== undefined && `${fmtV(c.upk)} adet/koli`].filter(Boolean).join(' · ');
  }

  /** Sayım girişlerinden toplamı ve özet palet bilgisini hesaplar. */
  function finalizeCount(c) {
    const es = c.entries;
    c.q = es.reduce((a, e) => a + Number(e.q || 0), 0);
    c.t = es[es.length - 1].t;
    c.by = es[es.length - 1].by;
    const sum = (vals) => vals.reduce((a, v) => a + v, 0);
    const pals = es.filter((e) => e.pal !== undefined).map((e) => e.pal);
    const kolis = es.map(entryKoli).filter((v) => v !== undefined);
    const upks = uniq(es.filter((e) => e.upk !== undefined).map((e) => e.upk));
    if (pals.length) c.pal = sum(pals); else delete c.pal;         // paletler toplanır
    if (kolis.length) c.koli = sum(kolis); else delete c.koli;     // toplam koli
    if (upks.length) c.upk = upks.length === 1 ? upks[0] : upks; else delete c.upk; // farklıysa "5 / 6"
    delete c.kpp;
  }

  function persist() {
    DB.set('events', [...events.values()]);
    DB.set('outbox', [...outbox]);
    DB.set('meta', meta);
  }

  /** Yeni bir işlemi kaydeder, ekranı günceller ve ortak listeye gönderir. */
  function commit(partial) {
    const ev = Object.assign({ id: rid(), t: nowIso(), by: userName(), dev: DEV_ID }, partial);
    events.set(ev.id, ev);
    outbox.add(ev.id);
    persist();
    afterEvents();
    Sync.soon();
    return ev;
  }

  /** Ekipten gelen olayları birleştirir (aynı olay iki kez sayılmaz). */
  function merge(list) {
    let changed = false;
    for (const ev of list || []) {
      if (!ev || !ev.id) continue;
      outbox.delete(ev.id);
      if (!events.has(ev.id)) { events.set(ev.id, ev); changed = true; }
    }
    if (changed) afterEvents();
    return changed;
  }

  function afterEvents() {
    replay();
    rebuildIndex();
    renderAfterChange();
    renderDirty();
  }

  // ------------------------------------------------------------------
  // Excel okuma
  // ------------------------------------------------------------------
  function findHeader(rows) {
    for (let i = 0; i < Math.min(rows.length, 15); i++) {
      const n = (rows[i] || []).map(normText);
      if (n.includes('urun adi') && n.some((h) => h === 'barkod' || h === 'barcode')) return i;
    }
    return -1;
  }

  function parseWorkbook(buf) {
    const wb = XLSX.read(buf, { type: 'array' });
    let sheetName = null, rows = null, h = -1;
    for (const name of wb.SheetNames) {
      if (name === SHEET_NEW || name === SHEET_LOG || name === SHEET_EDIT || name === SHEET_COUNTS) continue;
      const r = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: true, defval: null, blankrows: true });
      const hi = findHeader(r);
      if (hi >= 0) { sheetName = name; rows = r; h = hi; break; }
    }
    if (!sheetName) throw new Error('Excel içinde "Barkod" ve "Ürün Adı" sütunları bulunan bir sayfa bulunamadı.');

    const header = rows[h].map((x) => (x == null ? '' : String(x).trim()));
    const nh = header.map(normText);
    const idx = (name) => nh.indexOf(normText(name));
    const all = (name) => nh.reduce((a, v, i) => (v === normText(name) ? a.concat(i) : a), []);

    const cols = {
      barcodes: all('Barkod').concat(all('Barcode')),
      name: idx('Ürün Adı'),
      brand: idx('Marka'),
      code: idx('Satıcı Stok Kodu'),
      other: idx('Diğer Ürün Kodları'),
      cat: idx('Trendyol Ana Kategori'),
      sub: idx('Trendyol Alt Kategori'),
      qty: idx('Miktar'),
      unit: idx('Birim'),
      newbc: idx(COL_NEW),
      status: idx(COL_STATUS),
      date: idx(COL_DATE),
      by: idx(COL_BY),
      count: idx(COL_COUNT),
      ...Object.fromEntries(EXCEL_PACK.map((f) => ['p_' + f.k, [f.col, ...f.old].map(idx).find((i) => i >= 0) ?? -1])),
    };

    const products = [];
    for (let i = h + 1; i < rows.length; i++) {
      const r = rows[i] || [];
      const name = r[cols.name];
      const codes = uniq(cols.barcodes.flatMap((c) => splitCodes(r[c])));
      if ((name == null || String(name).trim() === '') && codes.length === 0) continue;
      const get = (c) => (c >= 0 && r[c] != null ? String(r[c]).trim() : '');
      const f = deriveFields(r, cols);
      products.push(Object.assign({
        r: i,
        cells: r, // Excel satırının ham değerleri (düzenleme için)
        orig: f,
        fileNew: cols.newbc >= 0 ? splitCodes(r[cols.newbc]) : [],
        fileStatus: get(cols.status),
        fileDate: get(cols.date),
      }, f));
    }

    // Daha önce dışa aktarılmış dosyadaki "Yeni Ürünler" ve "Tarama Geçmişi" sayfalarını geri oku
    const newProducts = [];
    if (wb.Sheets[SHEET_NEW]) {
      const r = XLSX.utils.sheet_to_json(wb.Sheets[SHEET_NEW], { raw: false, defval: '' });
      r.forEach((o, k) => {
        const bc = cleanCode(o['Barkod']);
        if (!bc && !o['Ürün Adı']) return;
        newProducts.push({
          id: 'f' + k + '_' + Date.now().toString(36),
          barcode: bc, name: String(o['Ürün Adı'] || '').trim(), brand: String(o['Marka'] || '').trim(),
          note: String(o['Not'] || '').trim(), status: String(o['Durum'] || S.NEWPROD).trim(), t: '', tText: String(o['Tarih'] || ''),
        });
      });
    }
    const log = [];
    if (wb.Sheets[SHEET_LOG]) {
      const r = XLSX.utils.sheet_to_json(wb.Sheets[SHEET_LOG], { raw: false, defval: '' });
      r.forEach((o) => log.push({ t: '', tText: String(o['Tarih'] || ''), code: cleanCode(o['Okunan Barkod']), result: String(o['Sonuç'] || ''), name: String(o['Ürün Adı'] || '') }));
    }

    const brands = uniq(products.map((p) => p.brand).filter(Boolean)).sort((a, b) => a.localeCompare(b, 'tr'));

    // Kayıtlar ürüne Satıcı Stok Kodu ile bağlanır: liste sıralansa / ürün eklenip çıkarılsa da doğru ürüne düşer.
    // Stok kodu boş ya da tekrarlıysa barkod (o da yoksa satır) kullanılır.
    const codeCount = new Map();
    products.forEach((p) => { if (p.code) codeCount.set(p.code, (codeCount.get(p.code) || 0) + 1); });
    let weakKeys = 0;
    products.forEach((p) => {
      if (p.code && codeCount.get(p.code) === 1) p.key = 'k:' + p.code;
      else { weakKeys++; p.key = p.codes[0] ? 'b:' + codeKey(p.codes[0]) + ':' + p.r : 'r:' + p.r; }
    });
    const byKey = new Map(products.map((p) => [p.key, p]));
    const byCode = new Map(); // ana barkod → satırlar (eski kayıtları eşleştirmek için)
    products.forEach((p) => p.codes.forEach((c) => { const k = codeKey(c); byCode.set(k, (byCode.get(k) || []).concat(p.r)); }));
    return { sheetName, headerRow: h, header, cols, products, byRow: new Map(products.map((p) => [p.r, p])), byKey, byCode, weakKeys, brands, newProducts, log };
  }

  /** Excel satırından ekranda kullanılan alanları üretir (düzenlenmiş değerlerle de çağrılır). */
  function deriveFields(r, cols) {
    const get = (c) => (c >= 0 && r[c] != null ? String(r[c]).trim() : '');
    const f = {
      name: get(cols.name),
      brand: get(cols.brand),
      code: get(cols.code),
      other: get(cols.other),
      cat: [get(cols.cat), get(cols.sub)].filter(Boolean).join(' › '),
      qty: [get(cols.qty), get(cols.unit)].filter(Boolean).join(' '),
      codes: uniq(cols.barcodes.flatMap((c) => splitCodes(r[c]))),
    };
    f.hay = normText([f.name, f.brand, f.code, f.other, f.cat].join(' '));
    f.nName = normText(f.name);
    return f;
  }

  // ------------------------------------------------------------------
  // Ürün düzenleme
  // ------------------------------------------------------------------
  /** Hücre değerinin metin hali (karşılaştırma ve form için). */
  const cellText = (v) => (v === null || v === undefined ? '' : String(v).trim());

  /** Düzenlenebilir sütunlar: Excel'deki tüm başlıklar (programın yazdığı sütunlar hariç). */
  function editableCols() {
    if (!book) return [];
    const skip = new Set([book.cols.newbc, book.cols.status, book.cols.date, book.cols.by, book.cols.count,
      ...EXCEL_PACK.map((f) => book.cols['p_' + f.k])].filter((c) => c >= 0));
    const seen = {};
    const out = [];
    book.header.forEach((h, c) => {
      if (!h || skip.has(c)) return;
      const k = normText(h);
      seen[k] = (seen[k] || 0) + 1;
      out.push({ c, h, n: seen[k], label: seen[k] > 1 ? `${h} (${seen[k]})` : h });
    });
    return out;
  }

  /** Olaydaki sütunu bu listedeki sütuna eşler (liste değişse de başlık adından bulunur). */
  function resolveCol(f) {
    if (!book) return -1;
    if (normText(book.header[f.c]) === normText(f.h)) return f.c;
    let n = 0;
    for (let c = 0; c < book.header.length; c++) {
      if (normText(book.header[c]) === normText(f.h) && ++n === (f.n || 1)) return c;
    }
    return -1;
  }

  /** Düzenlemeleri ürünlere uygular (orijinalden farklı olanlar). */
  function applyEdits(st) {
    if (!book) return;
    for (const p of book.products) {
      const ed = st.edits[p.r];
      const diff = ed ? Object.keys(ed).filter((c) => ed[c].v !== cellText(p.cells[c])) : [];
      if (diff.length) {
        const cells = p.cells.slice();
        diff.forEach((c) => { cells[c] = ed[c].v; });
        Object.assign(p, deriveFields(cells, book.cols));
        p.edited = diff.map(Number);
      } else if (p.edited) {
        Object.assign(p, p.orig);
        p.edited = null;
      }
    }
  }

  /** Ürünün düzenlenmiş hali (hücre değerleri). */
  function currentCells(p) {
    const cells = p.cells.slice();
    const ed = state.edits[p.r] || {};
    Object.keys(ed).forEach((c) => { cells[c] = ed[c].v; });
    return cells;
  }

  let editRow = null;

  function openEdit(r) {
    const p = book.byRow.get(r);
    if (!p) return;
    editRow = r;
    const cells = currentCells(p);
    const ed = state.edits[r] || {};
    $('sheetHead').className = 'sheet-head info';
    $('sheetKicker').textContent = 'Ürünü düzenle';
    $('sheetTitle').textContent = p.orig.code || p.code || '—';
    $('editFields').innerHTML = editableCols().map((col) => {
      const orig = cellText(p.cells[col.c]);
      const cur = cellText(cells[col.c]);
      const changed = ed[col.c] && cur !== orig;
      const wide = col.c === book.cols.name;
      return `<label class="field${wide ? ' wide' : ''}">
        <span>${esc(col.label)}${changed ? ' <em class="tag info">düzenlendi</em>' : ''}</span>
        <input type="text" data-c="${col.c}" value="${esc(cur)}" autocomplete="off" spellcheck="false">
        ${changed ? `<small class="muted">Orijinal: ${esc(orig) || '(boş)'} · ${esc(ed[col.c].by || '')} ${fmtDate(ed[col.c].t)}</small>` : ''}
      </label>`;
    }).join('');
    $('editReset').hidden = !p.edited;
    openSheet('edit');
    const first = $('editFields').querySelector('input');
    if (first && !isTouch()) first.focus();
  }

  async function saveEdit(e) {
    e.preventDefault();
    const p = book.byRow.get(editRow);
    if (!p) { closeSheet(false); return; }
    const cells = currentCells(p);
    const cols = editableCols();
    const fields = [];
    $('editFields').querySelectorAll('input[data-c]').forEach((inp) => {
      const c = +inp.dataset.c;
      const v = inp.value.trim();
      if (v !== cellText(cells[c])) {
        const col = cols.find((x) => x.c === c);
        fields.push({ c, h: col.h, n: col.n, v });
      }
    });
    if (!fields.length) { toast('Değişiklik yok'); openDetail(editRow); return; }
    if (fields.some((f) => f.c === book.cols.name && !f.v)) { toast('Ürün adı boş bırakılamaz'); return; }
    // barkod başka bir üründe kayıtlı mı?
    for (const f of fields.filter((x) => book.cols.barcodes.includes(x.c) && x.v)) {
      const other = splitCodes(f.v).flatMap(lookup).find((h) => !(h.kind === 'p' && h.ref === p.r));
      if (other) {
        const nm = other.kind === 'p' ? book.byRow.get(other.ref).name : (state.newProducts.find((x) => x.id === other.ref) || {}).name;
        const ok = await confirmBox('Barkod başka üründe kayıtlı', `<p><span class="mono">${esc(f.v)}</span> şu üründe de kayıtlı:</p><p><b>${esc(nm || '')}</b></p><p>Yine de kaydedilsin mi?</p>`, 'Kaydet');
        if (!ok) return;
        break;
      }
    }
    commit({ type: 'edit', r: p.r, pk: p.key, stok: p.orig.code, name: p.name, code: p.codes[0] || '', fields });
    toast('Ürün güncellendi');
    openDetail(p.r);
  }

  async function resetEdit() {
    const p = book.byRow.get(editRow);
    if (!p) return;
    const ok = await confirmBox('Orijinal değerlere dönülsün mü?', `<p><b>${esc(p.name)}</b></p><p>Bu üründeki tüm düzenlemeler geri alınır.</p>`, 'Geri al', true);
    if (!ok) return;
    commit({ type: 'edit_reset', r: p.r, pk: p.key, stok: p.orig.code, name: p.orig.name, code: p.orig.codes[0] || '' });
    toast('Düzenlemeler geri alındı');
    openDetail(p.r);
  }

  // ------------------------------------------------------------------
  // Barkod kopyalama
  // ------------------------------------------------------------------
  const COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>';
  const copyBtn = (v) => (v ? `<button type="button" class="copy-btn" data-copy="${esc(v)}" title="Kopyala" aria-label="Barkodu kopyala">${COPY_ICON}</button>` : '');
  const codeWithCopy = (v) => (v ? `<span class="code-copy"><span class="mono">${esc(v)}</span>${copyBtn(v)}</span>` : '');

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err) { ok = false; }
      ta.remove();
      return ok;
    }
  }

  // ------------------------------------------------------------------
  // Barkod indeksi
  // ------------------------------------------------------------------
  function productCodes(p) {
    return {
      main: p.codes,
      extra: uniq([...p.fileNew, ...(state.added[p.r] || [])]),
    };
  }

  function rebuildIndex() {
    index = new Map();
    baseIndex = new Map();
    const put = (map, key, entry) => {
      if (!key) return;
      const arr = map.get(key) || [];
      if (!arr.some((e) => e.kind === entry.kind && e.ref === entry.ref)) arr.push(entry);
      map.set(key, arr);
    };
    if (!book) return;
    for (const p of book.products) {
      const { main, extra } = productCodes(p);
      main.forEach((c) => { put(index, codeKey(c), { kind: 'p', ref: p.r, via: 'main' }); put(baseIndex, baseKey(c), { kind: 'p', ref: p.r, via: 'main' }); });
      extra.forEach((c) => { put(index, codeKey(c), { kind: 'p', ref: p.r, via: 'new' }); put(baseIndex, baseKey(c), { kind: 'p', ref: p.r, via: 'new' }); });
    }
    for (const n of state.newProducts) {
      if (n.status === S.NEWPROD && n.barcode) put(index, codeKey(n.barcode), { kind: 'n', ref: n.id, via: 'newprod' });
    }
  }

  function lookup(code) {
    const k = codeKey(code);
    if (!k) return [];
    let hits = index.get(k);
    if (!hits || !hits.length) {
      // okunan barkod "XXXX" ama listede "XXXX-1" / "XXXXT" gibi kayıtlı olabilir (veya tersi)
      hits = baseIndex.get(k) || (baseKey(code) ? index.get(baseKey(code)) : null) || [];
    }
    return hits;
  }

  // ------------------------------------------------------------------
  // İsimle arama
  // ------------------------------------------------------------------
  /** Kelime içinde arar; 1-2 harfli kelimeler (ör. "c", "d3") sadece kelime başında eşleşir. */
  function tokenPos(hay, t, from = 0) {
    let i = hay.indexOf(t, from);
    if (t.length > 2) return i;
    while (i > 0 && hay[i - 1] !== ' ') i = hay.indexOf(t, i + 1);
    return i;
  }

  function searchProducts(q, limit = 60) {
    const nq = normText(q);
    if (!nq) return { exact: [], similar: [] };
    const toks = nq.split(' ').filter(Boolean);
    const qKey = codeKey(q);
    const exact = [], similar = [];
    for (const p of book.products) {
      let hit = 0, score = 0;
      for (const t of toks) {
        const pos = tokenPos(p.hay, t);
        if (pos >= 0) {
          hit++;
          score += (pos === 0 || p.hay[pos - 1] === ' ') ? 3 : 1;
        }
      }
      if (qKey && /^\d{4,}$/.test(qKey) && p.codes.concat(productCodes(p).extra).some((c) => codeKey(c).includes(qKey))) { hit = toks.length; score += 5; }
      if (!hit) continue;
      if (p.nName.startsWith(nq)) score += 4;
      if (p.nName.includes(nq)) score += 2;
      const item = { p, score: score - p.name.length / 400, hit };
      if (hit === toks.length) exact.push(item); else if (toks.length > 1 && hit >= Math.ceil(toks.length / 2)) similar.push(item);
    }
    exact.sort((a, b) => b.score - a.score);
    similar.sort((a, b) => b.hit - a.hit || b.score - a.score);
    return { exact: exact.slice(0, limit).map((x) => x.p), similar: similar.slice(0, 20).map((x) => x.p) };
  }

  function highlight(text, q) {
    const toks = normText(q).split(' ').filter((t) => t.length > 0);
    if (!toks.length) return esc(text);
    // normalleştirilmiş metindeki konumları orijinal metne taşı (karakter sayısı korunuyor)
    const src = String(text);
    const norm = [...src].map((ch) => normText(ch) || ' ').map((c) => c[0]).join('');
    const marks = new Array(src.length).fill(false);
    for (const t of toks) {
      let i = 0;
      while ((i = tokenPos(norm, t, i)) >= 0) { for (let k = i; k < i + t.length; k++) marks[k] = true; i += t.length; }
    }
    let out = '', open = false;
    [...src].forEach((ch, i) => {
      if (marks[i] && !open) { out += '<mark>'; open = true; }
      if (!marks[i] && open) { out += '</mark>'; open = false; }
      out += esc(ch);
    });
    if (open) out += '</mark>';
    return out;
  }

  // ------------------------------------------------------------------
  // Ses / titreşim geri bildirimi
  // ------------------------------------------------------------------
  let audioCtx = null;
  function beep(kind) {
    try {
      audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
      const seq = kind === 'ok' ? [[1320, 0, 0.12]] : kind === 'info' ? [[990, 0, 0.1], [1320, 0.12, 0.1]] : [[300, 0, 0.16], [220, 0.2, 0.22]];
      seq.forEach(([f, at, dur]) => {
        const o = audioCtx.createOscillator(), g = audioCtx.createGain();
        o.type = kind === 'bad' ? 'square' : 'sine';
        o.frequency.value = f;
        g.gain.setValueAtTime(0.0001, audioCtx.currentTime + at);
        g.gain.exponentialRampToValueAtTime(0.25, audioCtx.currentTime + at + 0.01);
        g.gain.exponentialRampToValueAtTime(0.0001, audioCtx.currentTime + at + dur);
        o.connect(g).connect(audioCtx.destination);
        o.start(audioCtx.currentTime + at);
        o.stop(audioCtx.currentTime + at + dur + 0.02);
      });
    } catch (e) { /* ses desteklenmiyor */ }
    if (navigator.vibrate) navigator.vibrate(kind === 'ok' ? 60 : kind === 'info' ? [40, 60, 40] : [180, 80, 180]);
  }

  // ------------------------------------------------------------------
  // Kamera
  // ------------------------------------------------------------------
  let scanner = null;
  let camState = 'off'; // off | starting | on | paused
  let lastCode = '', lastAt = 0;
  let torchOn = false;

  function scannerFormats() {
    const F = window.Html5QrcodeSupportedFormats;
    return [F.EAN_13, F.EAN_8, F.UPC_A, F.UPC_E, F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.CODABAR, F.QR_CODE].filter((x) => x !== undefined);
  }

  let cameras = [];
  const isWide = () => window.matchMedia('(min-width: 1024px)').matches;
  const isTouch = () => window.matchMedia('(pointer: coarse)').matches;

  function savedCameraId() { try { return localStorage.getItem('bk-camid') || ''; } catch (e) { return ''; } }

  async function startCamera() {
    if (camState === 'on' || camState === 'starting') return;
    if (!window.Html5Qrcode) { $('camMsg').textContent = 'Tarayıcı kütüphanesi yüklenemedi.'; return; }
    if (!window.isSecureContext) {
      $('camMsg').textContent = 'Kamera için sayfa HTTPS üzerinden açılmalıdır. Barkodu aşağıya elle girebilirsiniz.';
      return;
    }
    camState = 'starting';
    $('btnStartCam').disabled = true;
    $('camMsg').textContent = 'Kamera açılıyor…';
    try {
      scanner = scanner || new Html5Qrcode('reader', {
        formatsToSupport: scannerFormats(),
        experimentalFeatures: { useBarCodeDetectorIfSupported: true },
        verbose: false,
      });
      const camId = savedCameraId();
      const camCfg = camId ? { deviceId: { exact: camId } } : { facingMode: 'environment' };
      const scanCfg = {
          fps: 15,
          qrbox: (w, h) => {
            const width = Math.floor(w * 0.86);
            const height = Math.floor(Math.min(h * 0.6, w * 0.5));
            return { width: Math.max(width, 50), height: Math.max(height, 50) };
          },
          aspectRatio: 4 / 3,
          disableFlip: true,
      };
      try {
        await scanner.start(camCfg, scanCfg, onScan, () => {});
      } catch (err) {
        if (!camId) throw err;
        // kayıtlı kamera artık yoksa varsayılana dön
        try { localStorage.removeItem('bk-camid'); } catch (e) {}
        await scanner.start({ facingMode: 'environment' }, scanCfg, onScan, () => {});
      }
      camState = 'on';
      $('cameraIdle').hidden = true;
      $('cameraTools').hidden = false;
      document.querySelector('.camera-wrap').classList.add('running');
      addScanline();
      // kütüphanenin "Scanner paused" yazısını Türkçeleştir
      [...$('reader').querySelectorAll('div')].forEach((d) => { if (d.textContent === 'Scanner paused') d.textContent = 'Kamera duraklatıldı'; });
      setupTorch();
      setupCameraSwitch();
      try { localStorage.setItem('bk-cam', '1'); } catch (e) {}
    } catch (err) {
      camState = 'off';
      console.warn(err);
      const msg = String(err && (err.name || err.message || err));
      $('camMsg').textContent = /NotAllowed|Permission/i.test(msg)
        ? 'Kamera izni verilmedi. Tarayıcı ayarlarından kameraya izin verin.'
        : 'Kamera açılamadı: ' + msg;
    } finally {
      $('btnStartCam').disabled = false;
    }
  }

  async function stopCamera() {
    if (!scanner || camState === 'off') return;
    try { await scanner.stop(); } catch (e) {}
    camState = 'off';
    torchOn = false;
    $('cameraIdle').hidden = false;
    $('cameraTools').hidden = true;
    document.querySelector('.camera-wrap').classList.remove('running');
    $('camMsg').textContent = '';
    try { localStorage.setItem('bk-cam', '0'); } catch (e) {}
  }

  function pauseCamera() {
    if (scanner && camState === 'on') { try { scanner.pause(true); camState = 'paused'; } catch (e) {} }
  }
  function resumeCamera() {
    if (scanner && camState === 'paused') { try { scanner.resume(); camState = 'on'; } catch (e) {} }
  }

  function addScanline() {
    if (!document.querySelector('#reader .scanline')) {
      const l = document.createElement('div');
      l.className = 'scanline';
      $('reader').appendChild(l);
    }
  }

  async function setupCameraSwitch() {
    try { cameras = await Html5Qrcode.getCameras(); } catch (e) { cameras = []; }
    $('btnSwitchCam').hidden = cameras.length < 2;
  }

  async function switchCamera() {
    if (cameras.length < 2 || !scanner) return;
    let cur = '';
    try { cur = scanner.getRunningTrackSettings().deviceId || ''; } catch (e) {}
    const i = cameras.findIndex((c) => c.id === cur);
    const next = cameras[(i + 1) % cameras.length];
    try { localStorage.setItem('bk-camid', next.id); } catch (e) {}
    await stopCamera();
    await startCamera();
    toast(next.label || 'Kamera değiştirildi');
  }

  function setupTorch() {
    const btn = $('btnTorch');
    btn.hidden = true;
    try {
      const caps = scanner.getRunningTrackCapabilities && scanner.getRunningTrackCapabilities();
      if (caps && caps.torch) btn.hidden = false;
    } catch (e) {}
  }

  async function toggleTorch() {
    try {
      torchOn = !torchOn;
      await scanner.applyVideoConstraints({ advanced: [{ torch: torchOn }] });
      $('btnTorch').classList.toggle('on', torchOn);
    } catch (e) { torchOn = false; toast('Fener açılamadı'); }
  }

  function onScan(text) {
    const code = cleanCode(text);
    if (!code) return;
    const t = Date.now();
    // Aynı barkod kamerada durduğu sürece tekrar sayılmaz; çekilip tekrar okutulursa sayılır
    if (code === lastCode && t - lastAt < SAME_CODE_COOLDOWN) { lastAt = t; return; }
    lastCode = code; lastAt = t;
    if (activeTab() === 'count') countFind(code);
    else handleCode(code);
  }

  // ------------------------------------------------------------------
  // Barkod kontrolü
  // ------------------------------------------------------------------
  function handleCode(code) {
    if (!book) { toast('Önce ürün listesi yüklenmeli'); return; }
    if (!userName()) { showWelcome(); return; }
    const hits = lookup(code);
    if (hits.length) {
      const first = hits[0];
      if (first.kind === 'p') {
        const p = book.byRow.get(first.ref);
        const viaNew = hits.every((h) => h.via === 'new');
        const rows = hits.filter((h) => h.kind === 'p').map((h) => h.ref);
        commit({ type: 'scan', code, res: S.MATCH, rows, pks: rows.map((r) => book.byRow.get(r).key), via: viaNew ? 'new' : 'main', name: p.name, stok: p.code, brand: p.brand });
        const extra = hits.length > 1 ? `<div class="small">⚠ Bu barkod listede ${hits.length} üründe kayıtlı</div>` : '';
        showResult('ok', 'EŞLEŞİYOR ✓', p.name,
          `${codeWithCopy(code)} · Stok: ${esc(p.code)}${p.brand ? ' · ' + esc(p.brand) : ''}${viaNew ? ' · <b>Yeni Barkod ile</b>' : ''}${extra}`);
        beep('ok');
      } else {
        const n = state.newProducts.find((x) => x.id === first.ref);
        commit({ type: 'scan', code, res: S.MATCH, rows: [], pid: first.ref, name: n ? n.name : '' });
        showResult('info', 'YENİ ÜRÜN LİSTESİNDE', n ? n.name : '', `${esc(code)} · Daha önce yeni ürün olarak eklendi`);
        beep('info');
      }
      return;
    }
    // Eşleşme yok → isimle arama paneli
    showResult('bad', 'EŞLEŞME YOK ✗', '', `${esc(code)} · Ürünü adıyla arayın`);
    beep('bad');
    openNoMatch(code);
  }

  function showResult(kind, title, name, metaHtml) {
    const card = $('resultCard');
    card.className = 'result ' + kind;
    void card.offsetWidth;
    card.classList.add('flash');
    const icons = {
      ok: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
      bad: '<path d="M6 6l12 12M18 6 6 18"/>',
      info: '<path d="M12 5v14M5 12h14"/>',
      idle: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 8v8M10 8v8M13 8v8M17 8v8"/>',
      warn: '<path d="M12 8v5M12 16.5v.01M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/>',
    };
    $('resultIcon').innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[kind] || icons.info}</svg>`;
    $('resultTitle').textContent = title;
    $('resultName').textContent = name || '';
    $('resultMeta').innerHTML = metaHtml || '';
  }

  // ------------------------------------------------------------------
  // Eşleşme yok paneli
  // ------------------------------------------------------------------
  let sheetCode = '';
  let sheetMode = ''; // nomatch | newprod | detail
  let editingNewId = null;

  function openSheet(mode) {
    sheetMode = mode;
    $('sheet').hidden = false;
    document.body.style.overflow = 'hidden';
    $('stepSearch').hidden = mode !== 'nomatch';
    $('footSearch').hidden = mode !== 'nomatch';
    $('stepNew').hidden = mode !== 'newprod';
    $('stepDetail').hidden = mode !== 'detail';
    $('stepEdit').hidden = mode !== 'edit';
  }

  function closeSheet(logNoMatch = true) {
    if (sheetMode === 'nomatch' && logNoMatch && sheetCode) {
      commit({ type: 'scan', code: sheetCode, res: S.NOMATCH });
    }
    $('sheet').hidden = true;
    document.body.style.overflow = '';
    sheetMode = '';
    sheetCode = '';
    editingNewId = null;
    $('nameSearch').blur();
    resumeCamera();
    focusScan();
  }

  /** Bilgisayarda imleci barkod kutusuna getirir (el barkod okuyucusu ile seri okutma için). */
  function focusScan() {
    if (isTouch()) return;
    setTimeout(() => {
      if (sheetMode || !$('confirm').hidden || !$('welcome').hidden) return;
      const el = scanInputFor(activeTab());
      if (el && document.activeElement !== el) el.focus({ preventScroll: true });
    }, 0);
  }

  function activeTab() {
    const t = document.querySelector('.tab.active');
    return t ? t.id.replace('tab-', '') : '';
  }

  /** Sekmenin barkod okutma kutusu (Tara: barkod kutusu, Sayım: ürün kutusu ya da açıksa adet kutusu). */
  function scanInputFor(tab) {
    if (tab === 'scan') return $('manualInput');
    if (tab === 'count') return $('countCard').hidden ? $('countInput') : $('qtyInput');
    return null;
  }

  function openNoMatch(code) {
    pauseCamera();
    sheetCode = code;
    const prev = state.newProducts.find((n) => codeKey(n.barcode) === codeKey(code));
    $('sheetHead').className = 'sheet-head';
    $('sheetKicker').textContent = 'Eşleşme yok';
    $('sheetTitle').textContent = code;
    $('searchHint').innerHTML = (prev && prev.status === S.NOTFOUND
      ? '<b>Bu barkod daha önce “Bulunamadı” olarak işaretlendi.</b> '
      : '') + 'Ürünü adıyla arayın. Bulduğunuz ürüne dokunun, okutulan barkod <b>Yeni Barkod</b> olarak eklenir.';
    $('nameSearch').value = '';
    renderSearchResults('');
    openSheet('nomatch');
    $('nameSearch').focus();
  }

  function renderSearchResults(q) {
    const ul = $('searchResults');
    if (!normText(q)) {
      ul.innerHTML = '<li class="empty">Aramak için ürün adından birkaç harf yazın.<br>Örn: <b>vitamin c</b>, <b>ocean d3</b>, <b>serum 30</b></li>';
      return;
    }
    const { exact, similar } = searchProducts(q);
    if (!exact.length && !similar.length) {
      ul.innerHTML = `<li class="empty">“${esc(q)}” ile eşleşen ürün yok.<br>Farklı bir kelime deneyin veya aşağıdan <b>Bulunamadı</b> işaretleyin.</li>`;
      return;
    }
    const li = (p) => {
      const { main, extra } = productCodes(p);
      return `<li class="item" data-r="${p.r}">
        <div class="item-main">
          <div class="item-title">${highlight(p.name, q)}</div>
          <div class="item-sub"><span>${esc(p.brand)}</span><span>Stok: ${esc(p.code)}</span>
          <span class="mono">${main.length ? esc(main.join(', ')) : '<span class="tag muted">Barkodsuz</span>'}</span>
          ${extra.length ? `<span class="tag info">Yeni: ${esc(extra.join(', '))}</span>` : ''}</div>
        </div>
        <div class="item-side"><span class="tag ok">Seç</span></div>
      </li>`;
    };
    let html = exact.map(li).join('');
    if (similar.length) html += `<li class="section-title">Benzer ürünler</li>` + similar.map(li).join('');
    ul.innerHTML = html;
  }

  function assignBarcode(r, code, fromSheet) {
    const p = book.byRow.get(r);
    const { extra } = productCodes(p);
    const existing = extra.length ? `<p class="small muted">Bu üründe zaten yeni barkod var: <span class="mono">${esc(extra.join(', '))}</span>. Yeni barkod yanına eklenecek.</p>` : '';
    confirmBox('Yeni barkod eklensin mi?',
      `<p><b>${esc(p.name)}</b></p><p>Yeni Barkod: <span class="mono">${esc(code)}</span></p>${existing}`,
      'Ekle').then((ok) => {
      if (!ok) return;
      // (daha önce "bulunamadı" işaretlendiyse o kayıt otomatik düşer)
      commit({ type: 'newbc', r, pk: p.key, code, name: p.name, stok: p.code, brand: p.brand });
      showResult('ok', 'YENİ BARKOD EKLENDİ ✓', p.name, `${esc(code)} → Yeni Barkod sütununa yazıldı`);
      beep('ok');
      toast('Yeni barkod eklendi');
      if (fromSheet) closeSheet(false);
      else openDetail(r);
    });
  }

  function markNotFound() {
    const code = sheetCode;
    const q = $('nameSearch').value.trim();
    let n = state.newProducts.find((x) => codeKey(x.barcode) === codeKey(code));
    if (!n) {
      commit({ type: 'notfound', code, pid: 'n' + rid() });
      n = state.newProducts.find((x) => codeKey(x.barcode) === codeKey(code));
      if (!n) { closeSheet(false); return; }
    }
    showResult('warn', 'BULUNAMADI', '', `${esc(code)} · Yeni ürün olarak ekleyebilirsiniz`);
    openNewProductForm(n, q);
  }

  function openNewProductForm(n, nameGuess) {
    editingNewId = n.id;
    sheetCode = n.barcode;
    $('sheetHead').className = 'sheet-head warn';
    $('sheetKicker').textContent = n.status === S.NEWPROD ? 'Yeni ürünü düzenle' : 'Bulunamadı · Yeni ürün ekle';
    $('sheetTitle').textContent = n.barcode;
    $('notFoundNotice').hidden = n.status === S.NEWPROD;
    $('npName').value = n.name || (nameGuess ? nameGuess.toLocaleUpperCase('tr') : '');
    $('npBarcode').value = n.barcode;
    $('npBrand').value = n.brand || '';
    $('npNote').value = n.note || '';
    $('btnKeepNotFound').textContent = n.status === S.NEWPROD ? 'Vazgeç' : 'Sadece “Bulunamadı” olarak bırak';
    openSheet('newprod');
    $('npName').focus();
  }

  function saveNewProduct(e) {
    e.preventDefault();
    const n = state.newProducts.find((x) => x.id === editingNewId);
    if (!n) { closeSheet(false); return; }
    const name = $('npName').value.trim();
    const bc = cleanCode($('npBarcode').value);
    if (!name || !bc) { toast('Ürün adı ve barkod gerekli'); return; }
    const clash = lookup(bc).filter((h) => !(h.kind === 'n' && h.ref === n.id));
    if (clash.length) {
      const c = clash[0];
      const cname = c.kind === 'p' ? book.byRow.get(c.ref).name : (state.newProducts.find((x) => x.id === c.ref) || {}).name;
      toast('Bu barkod zaten kayıtlı: ' + cname);
      return;
    }
    const wasNew = n.status === S.NEWPROD;
    commit({ type: 'newprod', pid: n.id, prev: n.barcode, code: bc, name, brand: $('npBrand').value.trim(), note: $('npNote').value.trim() });
    showResult('info', wasNew ? 'YENİ ÜRÜN GÜNCELLENDİ' : 'YENİ ÜRÜN EKLENDİ', name, `${esc(bc)} · “${SHEET_NEW}” sayfasına yazılacak`);
    if (!wasNew) beep('info');
    toast(wasNew ? 'Yeni ürün güncellendi' : 'Yeni ürün eklendi');
    closeSheet(false);
  }

  // ------------------------------------------------------------------
  // Ürün detayı (Ürünler sekmesinden)
  // ------------------------------------------------------------------
  function openDetail(r) {
    const p = book.byRow.get(r);
    if (!p) return;
    const { main, extra } = productCodes(p);
    const chk = state.checked[r];
    $('sheetHead').className = 'sheet-head info';
    $('sheetKicker').textContent = 'Ürün detayı';
    $('sheetTitle').textContent = p.code || '—';
    $('stepDetail').innerHTML = `
      <p class="detail-name">${esc(p.name)}${p.edited ? ' <span class="tag info">Düzenlendi</span>' : ''}</p>
      <dl class="kv">
        <dt>Marka</dt><dd>${esc(p.brand) || '—'}</dd>
        <dt>Stok kodu</dt><dd>${esc(p.code) || '—'}</dd>
        ${p.other ? `<dt>Diğer kod</dt><dd>${esc(p.other)}</dd>` : ''}
        <dt>Barkod</dt><dd>${main.length ? main.map(codeWithCopy).join(' ') : '<span class="tag muted">Yok</span>'}</dd>
        <dt>Yeni barkod</dt><dd>${extra.length ? extra.map(codeWithCopy).join(' ') : '—'}</dd>
        ${p.cat ? `<dt>Kategori</dt><dd>${esc(p.cat)}</dd>` : ''}
        ${p.qty ? `<dt>Miktar</dt><dd>${esc(p.qty)}</dd>` : ''}
        <dt>Stok adedi</dt><dd>${state.counts[r] ? `<b>${fmtQty(state.counts[r].q)}</b>${state.counts[r].entries.length > 1 ? ` <span class="tag muted">${state.counts[r].entries.length} giriş</span>` : ''}${packSummary(state.counts[r]) ? ` <span class="small">(${esc(packSummary(state.counts[r]))})</span>` : ''} <span class="muted small">${fmtDate(state.counts[r].t)}${state.counts[r].by ? ' · ' + esc(state.counts[r].by) : ''}</span>` : '<span class="tag muted">Sayılmadı</span>'}</dd>
        <dt>Kontrol</dt><dd>${chk ? `<span class="tag ${chk.s === S.MATCH ? 'ok' : 'info'}">${esc(chk.s)}</span> <span class="muted small">${fmtDate(chk.t)}${chk.by ? ' · ' + esc(chk.by) : ''}</span>` : (p.fileStatus ? `<span class="tag muted">${esc(p.fileStatus)}</span> <span class="muted small">${esc(p.fileDate)}</span>` : '<span class="tag muted">Kontrol edilmedi</span>')}</dd>
      </dl>
      <button type="button" class="btn btn-secondary btn-block" id="detailEdit">
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4ZM14 6l4 4"/></svg>
        Ürünü Düzenle
      </button>
      <form id="detailForm" class="manual" autocomplete="off">
        <input id="detailCode" type="text" inputmode="numeric" placeholder="Bu ürüne yeni barkod ekle" aria-label="Yeni barkod">
        <button class="btn btn-primary" type="submit">Ekle</button>
      </form>`;
    $('detailEdit').addEventListener('click', () => openEdit(r));
    $('detailForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = cleanCode($('detailCode').value);
      if (!code) return;
      const hits = lookup(code);
      if (hits.length) {
        const h = hits[0];
        const nm = h.kind === 'p' ? book.byRow.get(h.ref).name : (state.newProducts.find((x) => x.id === h.ref) || {}).name;
        toast(h.kind === 'p' && h.ref === r ? 'Bu barkod zaten bu ürüne ait' : 'Bu barkod başka üründe kayıtlı: ' + nm);
        return;
      }
      assignBarcode(r, code, false);
    });
    openSheet('detail');
  }

  // ------------------------------------------------------------------
  // Stok sayımı
  // ------------------------------------------------------------------
  let countTarget = null; // { kind: 'p', r } | { kind: 'n', pid }

  /** Kamera, Tara ve Sayım sekmelerinde ortak: açık sekmeye taşınır. */
  function moveCamera(tab) {
    // bilgisayarda el okuyucuyla sayarken kapalı kamera kutusu Sayım ekranında yer kaplamasın
    if (tab === 'count' && !isTouch() && camState === 'off') tab = 'scan';
    const cam = document.querySelector('.camera-wrap');
    const slot = tab === 'count' ? $('countCamSlot') : (tab === 'scan' ? $('tab-scan').querySelector('.scan-main') : null);
    if (!cam || !slot || cam.parentElement === slot) return;
    slot.insertBefore(cam, slot.firstChild);
    const v = cam.querySelector('video');
    if (v && v.paused && camState === 'on') v.play().catch(() => {});
  }

  function countInfo(t) {
    if (!t) return null;
    if (t.kind === 'p') {
      const p = book.byRow.get(t.r);
      if (!p) return null;
      const { main, extra } = productCodes(p);
      return { key: String(t.r), name: p.name, brand: p.brand, stok: p.code, code: main[0] || extra[0] || '', codes: main.concat(extra) };
    }
    const n = state.newProducts.find((x) => x.id === t.pid);
    if (!n) return null;
    return { key: 'n:' + n.id, name: n.name || '(isimsiz)', brand: n.brand, stok: '', code: n.barcode, codes: [n.barcode], isNew: true };
  }

  /** Barkod veya ürün adıyla ürünü bulur. */
  function countFind(text) {
    const raw = String(text || '').trim();
    if (!raw) return;
    if (!userName()) { showWelcome(); return; }
    const code = cleanCode(raw);
    const hits = lookup(code);
    if (hits.length) {
      $('countInput').value = '';
      $('countResults').innerHTML = '';
      const h = hits[0];
      selectCount(h.kind === 'p' ? { kind: 'p', r: h.ref } : { kind: 'n', pid: h.ref });
      if (hits.length > 1) toast(`Bu barkod listede ${hits.length} üründe kayıtlı; ilki seçildi`);
      return;
    }
    if (/^[0-9A-Z-]{6,}$/.test(code) && /\d{6,}/.test(code)) {
      // bilinmeyen barkod: adla arama
      $('countInput').value = '';
      countMessage('bad', `<b>${esc(code)}</b> listede yok. Ürün adını yazıp listeden seçin.`);
      beep('bad');
      $('countResults').innerHTML = '';
      focusScan();
      return;
    }
    // ürün adıyla: tek ürün çıkarsa doğrudan seç, yoksa listeden seçilir
    const { exact } = searchProducts(raw, 2);
    if (exact.length === 1) { $('countInput').value = ''; selectCount({ kind: 'p', r: exact[0].r }); return; }
    renderCountResults(raw);
  }

  function countMessage(kind, html) {
    const m = $('countMsg');
    if (!html) { m.hidden = true; return; }
    m.className = 'count-msg ' + kind;
    m.innerHTML = html;
    m.hidden = false;
  }

  function renderCountResults(q) {
    const ul = $('countResults');
    if (normText(q).length < 2) { ul.innerHTML = ''; return; }
    const { exact, similar } = searchProducts(q, 40);
    const items = exact.concat(similar.slice(0, 10));
    countMessage('', '');
    ul.innerHTML = items.length ? items.map((p) => {
      const c = state.counts[p.r];
      const { main } = productCodes(p);
      return `<li class="item" data-r="${p.r}">
        <div class="item-main">
          <div class="item-title">${highlight(p.name, q)}</div>
          <div class="item-sub"><span>${esc(p.brand)}</span><span>Stok: ${esc(p.code)}</span><span class="mono">${esc(main[0] || '')}</span></div>
        </div>
        <div class="item-side">${c ? `<span class="tag ok">${fmtQty(c.q)}</span>` : '<span class="tag muted">Sayılmadı</span>'}</div>
      </li>`;
    }).join('') : `<li class="empty">“${esc(q)}” ile eşleşen ürün yok.</li>`;
  }

  function selectCount(target) {
    const info = countInfo(target);
    if (!info) return;
    countTarget = target;
    const prev = state.counts[info.key];
    $('countName').textContent = info.name;
    $('countMeta').innerHTML = [info.brand && esc(info.brand), info.stok && 'Stok kodu: ' + esc(info.stok), info.code && codeWithCopy(info.code), info.isNew && '<span class="tag info">Yeni ürün</span>']
      .filter(Boolean).join(' · ');
    renderCountPrev();
    $('qtyInput').value = '';
    PACK.forEach((f) => { $(f.id).value = ''; });
    updatePackHint();
    $('countCard').hidden = false;
    $('countResults').innerHTML = '';
    countMessage('', '');
    pauseCamera();
    beep('info');
    $('qtyInput').focus();
  }

  /** Kartın üstündeki "Daha önce eklenen" kutusu: toplam ve tüm girişler. */
  function renderCountPrev() {
    const info = countInfo(countTarget);
    const prev = info ? state.counts[info.key] : null;
    const box = $('countPrev');
    box.className = 'count-prev' + (prev ? ' has' : '');
    if (!prev) { box.innerHTML = '<span class="muted">Bu ürün henüz sayılmadı.</span>'; return; }
    const n = prev.entries.length;
    const trash = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';
    box.innerHTML = `
      <div class="prev-line">${n > 1 ? 'Daha önce eklenen toplam adet' : 'Daha önce eklenen adet'}: <b>${fmtQty(prev.q)}</b>${n > 1 ? ` <span class="small">(${n} giriş)</span>` : ''}</div>
      ${packSummary(prev) && n > 1 ? `<div class="prev-pack">Toplam: ${esc(packSummary(prev))}</div>` : ''}
      <ul class="prev-entries${n === 1 ? ' single' : ''}">${prev.entries.slice().reverse().map((e) => `
        <li>
          <span class="pe-q">${fmtQty(e.q)}</span>
          <span class="pe-main">${packText(e) ? `<b>${esc(packText(e))}</b><br>` : ''}<span class="muted">${fmtDate(e.t)}${e.by ? ' · ' + esc(e.by) : ''}</span></span>
          <button type="button" class="del-btn" data-pedel="${esc(e.id)}" aria-label="Girişi sil" title="Bu girişi sil">${trash}</button>
        </li>`).join('')}
      </ul>
      <div class="muted small">Yeni yazılan adet toplama <b>eklenir</b>. Yanlış girişi çöp kutusuyla silebilirsiniz.</div>`;
  }

  function closeCountCard() {
    countTarget = null;
    $('countCard').hidden = true;
    $('qtyInput').value = '';
    if (activeTab() === 'count') resumeCamera();
    // imleç hemen barkod kutusuna: hemen ardından okutulan barkodun ilk rakamı kaybolmasın
    if (!isTouch() && activeTab() === 'count' && !sheetMode && $('confirm').hidden) $('countInput').focus({ preventScroll: true });
    focusScan();
  }

  function saveQty(e) {
    e.preventDefault();
    const raw = $('qtyInput').value.trim().replace(/\s+/g, '');
    // Adet kutusuna barkod okutulduysa: o ürüne geç
    if (/^\d{8,}$/.test(raw)) { $('qtyInput').value = ''; countFind(raw); return; }
    const v = raw.replace(',', '.');
    if (!/^\d+(\.\d+)?$/.test(v)) { toast('Geçerli bir stok adedi yazın'); $('qtyInput').select(); return; }
    // isteğe bağlı palet / koli bilgileri
    const pack = {};
    for (const f of PACK) {
      const pv = $(f.id).value.trim().replace(/\s+/g, '').replace(',', '.');
      if (!pv) continue;
      if (!/^\d+(\.\d+)?$/.test(pv)) { toast('Geçerli bir sayı yazın'); $(f.id).select(); return; }
      pack[f.k] = Number(pv);
    }
    const info = countInfo(countTarget);
    if (!info) { closeCountCard(); return; }
    const qty = Number(v);
    commit(Object.assign({ type: 'count', mode: 'add', qty, code: info.code, name: info.name, stok: info.stok, brand: info.brand }, pack,
      countTarget.kind === 'p' ? { r: countTarget.r, pk: book.byRow.get(countTarget.r).key } : { pid: countTarget.pid }));
    const pt = packText(pack);
    const tot = state.counts[info.key];
    const many = tot && tot.entries.length > 1;
    countMessage('ok', `✓ <b>${esc(info.name)}</b> — ${many ? '+' : ''}<b>${fmtQty(qty)}</b>${pt ? ' (' + esc(pt) + ')' : ''} kaydedildi${many ? ` · toplam stok adedi <b>${fmtQty(tot.q)}</b> (${tot.entries.length} giriş)` : ''}`);
    beep('ok');
    closeCountCard();
  }

  /** Palet × koli × ürün dolduysa hesaplanan toplamı bilgi olarak gösterir. */
  function updatePackHint() {
    const val = (id) => { const v = ($(id).value || '').trim().replace(',', '.'); return v && Number(v) > 0 ? Number(v) : null; };
    const pal = val('packPal'), kpp = val('packKpp'), upk = val('packUpk');
    $('packKppLabel').textContent = pal ? 'Bir paletteki koli adedi' : 'Koli adedi';
    let hint = 'Hepsi isteğe bağlı. Palet yazmadan sadece koli adedi ve koli içi adet girebilirsiniz.';
    if (pal && kpp && upk) hint = `Palet × koli × koli içi = ${fmtQty(pal * kpp * upk)}`;
    else if (kpp && upk) hint = `Koli × koli içi = ${fmtQty(kpp * upk)}`;
    else if (pal && kpp) hint = `Toplam koli = ${fmtQty(pal * kpp)}`;
    $('packHint').textContent = hint;
  }

  function renderCount() {
    if (!book) return;
    const entries = Object.entries(state.counts);
    const counted = entries.filter(([k]) => !k.startsWith('n:')).length;
    const total = entries.reduce((a, [, c]) => a + Number(c.q || 0), 0);
    $('countStats').innerHTML = `
      <div class="stat ok"><b>${counted}</b><span>Sayılan ürün</span></div>
      <div class="stat"><b>${book.products.length - counted}</b><span>Sayılmayan</span></div>
      <div class="stat info"><b>${fmtQty(total)}</b><span>Toplam adet</span></div>
      <div class="stat"><b>${uniq(entries.map(([, c]) => c.by).filter(Boolean)).length}</b><span>Sayan kişi</span></div>`;
    const recent = entries.sort((a, b) => (a[1].t < b[1].t ? 1 : -1)).slice(0, isWide() ? 40 : 20);
    const trash = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';
    $('countList').innerHTML = recent.length ? recent.map(([key, c]) => {
      const info = countInfo(key.startsWith('n:') ? { kind: 'n', pid: key.slice(2) } : { kind: 'p', r: +key });
      if (!info) return '';
      return `<li class="item" data-ckey="${esc(key)}">
        <div class="item-main">
          <div class="item-title">${esc(info.name)}</div>
          <div class="item-sub">${codeWithCopy(info.code)}<span>${fmtTime(c.t)}</span>${byTag(c.by)}${c.entries.length > 1 ? `<span class="tag muted">${c.entries.length} giriş</span>` : ''}${packSummary(c) ? `<span>${esc(packSummary(c))}</span>` : ''}</div>
        </div>
        <span class="count-qty">${fmtQty(c.q)}</span>
        <button class="del-btn" data-cdel="${esc(key)}" aria-label="Sayımı sil">${trash}</button>
      </li>`;
    }).join('') : '<li class="empty">Henüz sayım yok. Ürünün barkodunu okutun veya adını yazın, stok adedini girin.</li>';
  }

  function bindCount() {
    $('countForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const v = $('countInput').value;
      countFind(v);
    });
    let ct = null;
    $('countInput').addEventListener('input', (e) => {
      clearTimeout(ct);
      const v = e.target.value;
      if (/^\d+$/.test(v.trim())) { $('countResults').innerHTML = ''; return; } // barkod yazılıyor
      ct = setTimeout(() => renderCountResults(v), 120);
    });
    $('countInput').addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); if (e.target.value.trim()) countFind(e.target.value); }
    });
    $('qtyForm').addEventListener('submit', saveQty);
    $('qtyInput').addEventListener('keydown', (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCountCard(); }
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault();
        // okuyucu barkod okuttuysa (Tab sonlu) o ürüne geç; değilse palet alanına
        if (/^\d{8,}$/.test(e.target.value.trim())) $('qtyForm').requestSubmit();
        else $('packPal').focus();
      }
    });
    $('qtyCancel').addEventListener('click', closeCountCard);
    $('countPrev').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-pedel]');
      if (!b || !countTarget) return;
      const info = countInfo(countTarget);
      const c = info && state.counts[info.key];
      const entry = c && c.entries.find((x) => x.id === b.dataset.pedel);
      if (!entry) return;
      const ok = await confirmBox('Bu giriş silinsin mi?',
        `<p><b>${esc(info.name)}</b></p><p>${fmtQty(entry.q)} adet${packText(entry) ? ' · ' + esc(packText(entry)) : ''}<br><span class="muted small">${fmtDate(entry.t)} · ${esc(entry.by || '')}</span></p>`, 'Sil', true);
      if (!ok) return;
      commit(Object.assign({ type: 'count_entry_del', target: entry.id, code: info.code, name: info.name, stok: info.stok },
        countTarget.kind === 'p' ? { r: countTarget.r, pk: book.byRow.get(countTarget.r).key } : { pid: countTarget.pid }));
      renderCountPrev();
      toast('Giriş silindi');
      $('qtyInput').focus();
    });
    // Tab sırası: adet → palet → koli → ürün → Kaydet (Shift+Tab geri)
    const order = ['qtyInput', ...PACK.map((f) => f.id)];
    PACK.forEach((f, i) => {
      $(f.id).addEventListener('input', updatePackHint);
      $(f.id).addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeCountCard(); }
        if (e.key === 'Tab') {
          const next = order[i + 1 + (e.shiftKey ? -1 : 1)];
          e.preventDefault();
          if (next) $(next).focus();
          else $('qtyForm').querySelector('button[type=submit]').focus();
        }
      });
    });
    $('countResults').addEventListener('click', (e) => {
      const li = e.target.closest('[data-r]');
      if (li) { $('countInput').value = ''; selectCount({ kind: 'p', r: +li.dataset.r }); }
    });
    $('countList').addEventListener('click', async (e) => {
      const del = e.target.closest('[data-cdel]');
      if (del) {
        const key = del.dataset.cdel;
        const info = countInfo(key.startsWith('n:') ? { kind: 'n', pid: key.slice(2) } : { kind: 'p', r: +key });
        const c = state.counts[key];
        if (!info || !c) return;
        if (!(await confirmBox('Sayım silinsin mi?', `<p><b>${esc(info.name)}</b></p><p>Stok adedi: <b>${fmtQty(c.q)}</b>${c.entries.length > 1 ? ` — <b>${c.entries.length} girişin tamamı</b> silinir` : ''}</p>`, 'Sil', true))) return;
        commit(Object.assign({ type: 'count_del', code: info.code, name: info.name, stok: info.stok }, key.startsWith('n:') ? { pid: key.slice(2) } : { r: +key, pk: book.byRow.get(+key).key }));
        toast('Sayım silindi');
        return;
      }
      const li = e.target.closest('[data-ckey]');
      if (li) {
        const key = li.dataset.ckey;
        selectCount(key.startsWith('n:') ? { kind: 'n', pid: key.slice(2) } : { kind: 'p', r: +key });
      }
    });
  }

  // ------------------------------------------------------------------
  // Onay kutusu ve bildirim
  // ------------------------------------------------------------------
  function confirmBox(title, html, yesText = 'Tamam', danger = false, focusId = '') {
    return new Promise((resolve) => {
      $('confirmTitle').textContent = title;
      $('confirmText').innerHTML = html;
      const yes = $('confirmYes'), no = $('confirmNo');
      yes.textContent = yesText;
      yes.className = 'btn grow ' + (danger ? 'btn-warn' : 'btn-primary');
      $('confirm').hidden = false;
      const done = (v) => { $('confirm').hidden = true; yes.onclick = no.onclick = null; resolve(v); focusScan(); };
      yes.onclick = () => done(true);
      no.onclick = () => done(false);
      setTimeout(() => (focusId && $(focusId) ? $(focusId) : yes).focus(), 50);
      if (focusId && $(focusId)) $(focusId).onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); done(true); } };
    });
  }

  let toastTimer = null;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
  }

  // ------------------------------------------------------------------
  // Ekran çizimleri
  // ------------------------------------------------------------------
  function counts() {
    return {
      match: state.log.filter((l) => l.result === S.MATCH).length,
      newbc: Object.values(state.added).reduce((a, v) => a + v.length, 0),
      notfound: state.newProducts.filter((n) => n.status === S.NOTFOUND).length,
      newprod: state.newProducts.filter((n) => n.status === S.NEWPROD).length,
      checked: book ? book.products.filter((p) => state.checked[p.r]).length : 0,
    };
  }

  function renderStats() {
    const c = counts();
    $('stats').innerHTML = `
      <div class="stat ok"><b>${c.match}</b><span>Eşleşen okutma</span></div>
      <div class="stat info"><b>${c.newbc}</b><span>Yeni barkod</span></div>
      <div class="stat warn"><b>${c.notfound}</b><span>Bulunamadı</span></div>
      <div class="stat"><b>${c.newprod}</b><span>Yeni ürün</span></div>`;
  }

  const RESULT_CLASS = { [S.MATCH]: 'ok', [S.NEWBC]: 'info', [S.NOTFOUND]: 'warn', [S.NEWPROD]: 'info', [S.NEWPROD_EDIT]: 'info', [S.NOMATCH]: 'bad', [S.UNDO]: 'muted', [S.DELETED]: 'muted' };
  const resultClass = (r) => RESULT_CLASS[r] || (/^Sayım/.test(r || '') ? 'info' : 'muted');
  const byTag = (by) => (by && Sync.url ? `<span class="who">${esc(by)}</span>` : '');

  function renderRecent() {
    const items = state.log.slice(-(isWide() ? 12 : 8)).reverse();
    $('recentList').innerHTML = items.length ? items.map((l) => `
      <li class="item" data-code="${esc(l.code)}">
        <span class="dot ${resultClass(l.result)}"></span>
        <div class="item-main">
          <div class="item-title">${esc(l.name || l.code)}</div>
          <div class="item-sub"><span class="mono">${esc(l.code)}</span><span>${fmtTime(l.t)}</span>${byTag(l.by)}</div>
        </div>
        <span class="tag ${resultClass(l.result)}">${esc(l.result)}</span>
      </li>`).join('') : '<li class="empty">Henüz okutma yok. Kamerayı başlatıp barkodu okutun.</li>';
  }

  let listFilter = 'all', listLimit = 100;
  let sortKey = '', sortDir = 1;

  function sortValue(p, key) {
    const { main, extra } = productCodes(p);
    const chk = state.checked[p.r];
    switch (key) {
      case 'code': return Number(p.code) || p.code;
      case 'name': return p.name;
      case 'brand': return p.brand;
      case 'barcode': return main[0] || '';
      case 'newbc': return extra[0] || '';
      case 'status': return chk ? (chk.s === S.MATCH ? 1 : 2) : 0;
      case 'count': return state.counts[p.r] ? Number(state.counts[p.r].q) : -1;
      default: return p.r;
    }
  }

  function renderTable(items, q) {
    $('productList').hidden = true;
    $('productTableWrap').hidden = false;
    if (sortKey) {
      items = items.slice().sort((a, b) => {
        const x = sortValue(a, sortKey), y = sortValue(b, sortKey);
        const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'tr', { numeric: true });
        return c * sortDir;
      });
    }
    document.querySelectorAll('#productTable th[data-sort]').forEach((th) => {
      th.classList.toggle('sorted', th.dataset.sort === sortKey);
      th.classList.toggle('desc', th.dataset.sort === sortKey && sortDir < 0);
    });
    const hl = normText(q);
    const shown = items; // masaüstünde tüm liste tek tabloda (kaydırılabilir)
    $('productTable').tBodies[0].innerHTML = shown.length ? shown.map((p) => {
      const { main, extra } = productCodes(p);
      const chk = state.checked[p.r];
      const cls = chk ? (chk.s === S.MATCH ? 'ok' : 'info') : 'none';
      return `<tr data-r="${p.r}">
        <td class="c-dot"><span class="dot ${cls}"></span></td>
        <td class="mono">${esc(p.code)}</td>
        <td class="c-name">${hl ? highlight(p.name, q) : esc(p.name)}${p.edited ? ' <span class="tag info" title="Düzenlendi">✎</span>' : ''}</td>
        <td>${esc(p.brand)}</td>
        <td class="mono">${main.length ? esc(main.join(', ')) : '<span class="tag muted">Yok</span>'}</td>
        <td class="mono">${extra.length ? `<span class="tag info">${esc(extra.join(', '))}</span>` : ''}</td>
        <td class="c-status">${chk ? `<span class="tag ${cls}">${esc(chk.s)}</span> <span class="muted small">${fmtDate(chk.t)}</span> ${byTag(chk.by)}` : '<span class="muted small">—</span>'}</td>
        <td class="c-num">${state.counts[p.r] ? `<b>${fmtQty(state.counts[p.r].q)}</b>` : '<span class="muted small">—</span>'}</td>
      </tr>`;
    }).join('') : '<tr><td colspan="8" class="empty">Sonuç yok</td></tr>';
    $('listMore').hidden = true;
  }

  function renderList() {
    if (!book) return;
    const q = $('listSearch').value;
    let items = normText(q) ? searchProducts(q, 100000).exact : book.products.slice();
    items = items.filter((p) => {
      const { main, extra } = productCodes(p);
      switch (listFilter) {
        case 'checked': return !!state.checked[p.r];
        case 'unchecked': return !state.checked[p.r];
        case 'newbc': return extra.length > 0;
        case 'nobc': return main.length === 0 && extra.length === 0;
        case 'edited': return !!p.edited;
        default: return true;
      }
    });
    $('listCount').textContent = `${items.length} ürün`;
    if (isWide()) { renderTable(items, q); return; }
    $('productList').hidden = false;
    $('productTableWrap').hidden = true;
    const shown = items.slice(0, listLimit);
    $('productList').innerHTML = shown.length ? shown.map((p) => {
      const { main, extra } = productCodes(p);
      const chk = state.checked[p.r];
      const tag = chk ? `<span class="tag ${chk.s === S.MATCH ? 'ok' : 'info'}">${chk.s === S.MATCH ? '✓' : 'Yeni'}</span>` : '';
      return `<li class="item" data-r="${p.r}">
        <span class="dot ${chk ? (chk.s === S.MATCH ? 'ok' : 'info') : 'none'}"></span>
        <div class="item-main">
          <div class="item-title">${normText(q) ? highlight(p.name, q) : esc(p.name)}${p.edited ? ' <span class="tag info">✎</span>' : ''}</div>
          <div class="item-sub"><span>${esc(p.brand)}</span><span class="mono">${main.length ? esc(main[0]) : 'Barkodsuz'}</span>${extra.length ? `<span class="tag info">+${extra.length} yeni</span>` : ''}${state.counts[p.r] ? `<span class="tag ok">Stok: ${fmtQty(state.counts[p.r].q)}</span>` : ''}</div>
        </div>
        <div class="item-side">${tag}</div>
      </li>`;
    }).join('') : '<li class="empty">Sonuç yok</li>';
    $('listMore').hidden = items.length <= listLimit;
  }

  let logFilter = 'all';
  function renderLog() {
    const ul = $('logList');
    let html = '';
    const trash = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M10 11v6M14 11v6M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2l1-12M9 7V4h6v3"/></svg>';
    if (logFilter === 'all' || logFilter === 'newbc') {
      const rows = Object.entries(state.added).flatMap(([r, codes]) => codes.map((c) => ({ r: +r, c })));
      if (logFilter === 'newbc' || rows.length) html += `<li class="section-title">Eklenen yeni barkodlar (${rows.length})</li>`;
      html += rows.map(({ r, c }) => {
        const p = book && book.byRow.get(r);
        return `<li class="item" data-r="${r}">
          <span class="dot info"></span>
          <div class="item-main"><div class="item-title">${esc(p ? p.name : 'Satır ' + (r + 1))}</div>
          <div class="item-sub"><span>Yeni Barkod:</span><span class="mono">${esc(c)}</span></div></div>
          <button class="del-btn" data-undo-bc="${r}|${esc(c)}" aria-label="Geri al">${trash}</button>
        </li>`;
      }).join('');
      if (logFilter === 'newbc' && !rows.length) html += '<li class="empty">Henüz yeni barkod eklenmedi.</li>';
    }
    if (logFilter === 'all' || logFilter === 'newprod') {
      const rows = state.newProducts;
      if (logFilter === 'newprod' || rows.length) html += `<li class="section-title">Yeni ürünler / Bulunamayanlar (${rows.length})</li>`;
      html += rows.slice().reverse().map((n) => `
        <li class="item" data-new="${n.id}">
          <span class="dot ${n.status === S.NEWPROD ? 'info' : 'warn'}"></span>
          <div class="item-main"><div class="item-title">${esc(n.name || '(isimsiz)')}</div>
          <div class="item-sub"><span class="mono">${esc(n.barcode)}</span>${n.brand ? `<span>${esc(n.brand)}</span>` : ''}<span class="tag ${n.status === S.NEWPROD ? 'info' : 'warn'}">${esc(n.status)}</span>${byTag(n.by)}</div></div>
          <button class="del-btn" data-del-new="${n.id}" aria-label="Sil">${trash}</button>
        </li>`).join('');
      if (logFilter === 'newprod' && !rows.length) html += '<li class="empty">Kayıt yok.</li>';
    }
    if (logFilter === 'all' || logFilter === 'scan') {
      const rows = state.log.slice().reverse();
      const lim = logFilter === 'scan' ? 300 : 30;
      html += `<li class="section-title">Tarama geçmişi (${rows.length})</li>`;
      html += rows.slice(0, lim).map((l) => `
        <li class="item" data-code="${esc(l.code)}">
          <span class="dot ${resultClass(l.result)}"></span>
          <div class="item-main"><div class="item-title">${esc(l.name || l.code)}</div>
          <div class="item-sub"><span class="mono">${esc(l.code)}</span><span>${fmtDate(l.t)}</span>${byTag(l.by)}</div></div>
          <span class="tag ${resultClass(l.result)}">${esc(l.result)}</span>
        </li>`).join('');
      if (!rows.length) html += '<li class="empty">Tarama geçmişi boş.</li>';
      else if (rows.length > lim) html += `<li class="empty">… ve ${rows.length - lim} kayıt daha (Excel çıktısında hepsi var)</li>`;
    }
    ul.innerHTML = html;
  }

  function renderDirty() {
    const b = $('dirtyBadge');
    b.textContent = state.dirty > 99 ? '99+' : String(state.dirty);
    b.hidden = !state.dirty;
  }

  function renderFileInfo() {
    if (!book) return;
    const c = counts();
    $('fileInfo').textContent = `${book.products.length} ürün · ${c.checked} kontrol edildi${userName() ? ' · ' + userName() : ''}`;
    $('brandList').innerHTML = book.brands.map((b) => `<option value="${esc(b)}">`).join('');
  }

  function renderAfterChange() {
    renderStats();
    renderRecent();
    renderFileInfo();
    if ($('tab-list').classList.contains('active')) renderList();
    if ($('tab-log').classList.contains('active')) renderLog();
    renderCount();
    if (countTarget && !$('countCard').hidden) renderCountPrev();
  }

  // ------------------------------------------------------------------
  // Excel'e yazma
  // ------------------------------------------------------------------
  function codeCell(v) {
    const s = String(v);
    if (/^[1-9]\d{0,14}$/.test(s)) return { t: 'n', v: Number(s), z: '0' };
    return { t: 's', v: s };
  }

  function buildWorkbook() {
    const wb = XLSX.read(fileBuf, { type: 'array', cellStyles: true });
    const ws = wb.Sheets[book.sheetName];
    const range = XLSX.utils.decode_range(ws['!ref']);
    const hr = book.headerRow;
    let lastCol = Math.max(range.e.c, book.header.length - 1);
    const ensureCol = (idx, title) => {
      if (idx >= 0) return idx;
      lastCol += 1;
      ws[XLSX.utils.encode_cell({ r: hr, c: lastCol })] = { t: 's', v: title };
      return lastCol;
    };
    const cNew = ensureCol(book.cols.newbc, COL_NEW);
    const cStat = ensureCol(book.cols.status, COL_STATUS);
    const cDate = ensureCol(book.cols.date, COL_DATE);
    const cBy = ensureCol(book.cols.by, COL_BY);
    const cCount = ensureCol(book.cols.count, COL_COUNT);
    const cPack = EXCEL_PACK.map((f) => {
      const c = ensureCol(book.cols['p_' + f.k], f.col);
      ws[XLSX.utils.encode_cell({ r: hr, c })] = { t: 's', v: f.col }; // eski sütun adı varsa yenisiyle değiştir
      return c;
    });

    for (const p of book.products) {
      const added = state.added[p.r] || [];
      if (added.length) {
        const all = uniq([...p.fileNew, ...added]);
        ws[XLSX.utils.encode_cell({ r: p.r, c: cNew })] = all.length === 1 ? codeCell(all[0]) : { t: 's', v: all.join(', ') };
      }
      const chk = state.checked[p.r];
      if (chk) {
        ws[XLSX.utils.encode_cell({ r: p.r, c: cStat })] = { t: 's', v: chk.s };
        ws[XLSX.utils.encode_cell({ r: p.r, c: cDate })] = { t: 's', v: fmtDate(chk.t) };
        if (chk.by) ws[XLSX.utils.encode_cell({ r: p.r, c: cBy })] = { t: 's', v: chk.by };
      }
      const cnt = state.counts[p.r];
      if (cnt) {
        ws[XLSX.utils.encode_cell({ r: p.r, c: cCount })] = { t: 'n', v: Number(cnt.q) };
        EXCEL_PACK.forEach((f, i) => { if (cnt[f.k] !== undefined) ws[XLSX.utils.encode_cell({ r: p.r, c: cPack[i] })] = packCell(cnt[f.k]); });
      }
      // düzenlenen hücreler
      (p.edited || []).forEach((c) => {
        const v = state.edits[p.r][c].v;
        const addr = XLSX.utils.encode_cell({ r: p.r, c });
        const old = ws[addr];
        const num = v.replace(',', '.');
        if (v === '') delete ws[addr];
        else if (/^-?\d{1,15}(\.\d+)?$/.test(num) && !/^-?0\d/.test(num)) {
          ws[addr] = { t: 'n', v: Number(num) };
          if (old && old.z) ws[addr].z = old.z;
          else if (/^\d{7,}$/.test(num)) ws[addr].z = '0'; // barkod gibi uzun sayılar bilimsel gösterime dönmesin
        } else ws[addr] = { t: 's', v };
      });
    }
    range.e.c = Math.max(range.e.c, lastCol);
    ws['!ref'] = XLSX.utils.encode_range(range);
    const cols = ws['!cols'] || [];
    [cNew, cStat, cDate, cBy, cCount, ...cPack].forEach((c, i) => { if (!cols[c] || !cols[c].wch) cols[c] = { wch: [18, 20, 17, 16, 12, 12, 12, 14][i] }; });
    ws['!cols'] = cols;
    ws['!autofilter'] = ws['!autofilter'] || { ref: XLSX.utils.encode_range({ s: { r: hr, c: range.s.c }, e: { r: range.e.r, c: range.e.c } }) };

    // Yeni Ürünler sayfası
    const npRows = [['Barkod', 'Ürün Adı', 'Marka', 'Durum', 'Not', 'Tarih', 'Ekleyen', COL_COUNT, ...EXCEL_PACK.map((f) => f.col)]];
    state.newProducts.forEach((n) => {
      const cnt = state.counts['n:' + n.id];
      npRows.push([n.barcode, n.name, n.brand, n.status, n.note, fmtDate(n.t), n.by || '', cnt ? Number(cnt.q) : '',
        ...EXCEL_PACK.map((f) => (cnt && cnt[f.k] !== undefined ? (Array.isArray(cnt[f.k]) ? cnt[f.k].join(' / ') : Number(cnt[f.k])) : ''))]);
    });
    const wsNew = XLSX.utils.aoa_to_sheet(npRows);
    for (let i = 1; i < npRows.length; i++) wsNew[XLSX.utils.encode_cell({ r: i, c: 0 })] = codeCell(npRows[i][0]);
    wsNew['!cols'] = [{ wch: 16 }, { wch: 50 }, { wch: 16 }, { wch: 14 }, { wch: 24 }, { wch: 17 }, { wch: 16 }, { wch: 12 }, { wch: 12 }, { wch: 20 }, { wch: 20 }];
    putSheet(wb, SHEET_NEW, wsNew);

    // Tarama Geçmişi sayfası
    const lgRows = [['Tarih', 'Okunan Barkod', 'Sonuç', 'Ürün Adı', 'Kişi']];
    state.log.forEach((l) => lgRows.push([fmtDate(l.t), l.code, l.result, l.name, l.by || '']));
    const wsLog = XLSX.utils.aoa_to_sheet(lgRows);
    for (let i = 1; i < lgRows.length; i++) wsLog[XLSX.utils.encode_cell({ r: i, c: 1 })] = codeCell(lgRows[i][1]);
    wsLog['!cols'] = [{ wch: 17 }, { wch: 16 }, { wch: 22 }, { wch: 50 }, { wch: 16 }];
    putSheet(wb, SHEET_LOG, wsLog);

    // Düzenlenenler sayfası: orijinal → yeni değer
    const edRows = [['Satıcı Stok Kodu', 'Ürün Adı', 'Alan', 'Eski Değer', 'Yeni Değer', 'Düzenleyen', 'Tarih']];
    const colLabel = Object.fromEntries(editableCols().map((x) => [x.c, x.label]));
    for (const p of book.products) {
      (p.edited || []).forEach((c) => {
        const e = state.edits[p.r][c];
        edRows.push([p.orig.code, p.name, colLabel[c] || book.header[c] || `Sütun ${c + 1}`, cellText(p.cells[c]), e.v, e.by || '', fmtDate(e.t)]);
      });
    }
    const wsEd = XLSX.utils.aoa_to_sheet(edRows);
    wsEd['!cols'] = [{ wch: 16 }, { wch: 50 }, { wch: 22 }, { wch: 30 }, { wch: 30 }, { wch: 16 }, { wch: 17 }];
    putSheet(wb, SHEET_EDIT, wsEd);

    // Sayım Girişleri: aynı ürün için yapılan her sayım ayrı satırda
    const ceRows = [['Satıcı Stok Kodu', 'Barkod', 'Ürün Adı', 'Adet', 'Palet Adedi', 'Paletteki Koli Adedi', 'Koli Adedi', 'Koli İçi Adet', 'Sayan', 'Tarih', 'Ürünün Toplam Stok Adedi']];
    Object.entries(state.counts)
      .map(([key, c]) => ({ key, c, info: countInfo(key.startsWith('n:') ? { kind: 'n', pid: key.slice(2) } : { kind: 'p', r: +key }) }))
      .filter((x) => x.info)
      .sort((a, b) => a.info.name.localeCompare(b.info.name, 'tr'))
      .forEach(({ c, info }) => c.entries.forEach((e) => ceRows.push([info.stok || '', info.code || '', info.name, Number(e.q),
        e.pal !== undefined ? e.pal : '', e.pal !== undefined && e.kpp !== undefined ? e.kpp : '', entryKoli(e) ?? '', e.upk !== undefined ? e.upk : '',
        e.by || '', fmtDate(e.t), Number(c.q)])));
    const wsCe = XLSX.utils.aoa_to_sheet(ceRows);
    for (let i = 1; i < ceRows.length; i++) {
      if (ceRows[i][0]) wsCe[XLSX.utils.encode_cell({ r: i, c: 0 })] = codeCell(ceRows[i][0]);
      if (ceRows[i][1]) wsCe[XLSX.utils.encode_cell({ r: i, c: 1 })] = codeCell(ceRows[i][1]);
    }
    wsCe['!cols'] = [{ wch: 16 }, { wch: 16 }, { wch: 46 }, { wch: 10 }, { wch: 12 }, { wch: 20 }, { wch: 12 }, { wch: 14 }, { wch: 14 }, { wch: 17 }, { wch: 24 }];
    putSheet(wb, SHEET_COUNTS, wsCe);

    return XLSX.write(wb, { bookType: 'xlsx', type: 'array', compression: true });
  }

  /** Palet özet hücresi: tek değer sayı, farklı değerler "10 / 12" metni. */
  function packCell(v) {
    return Array.isArray(v) ? { t: 's', v: v.join(' / ') } : { t: 'n', v: Number(v) };
  }

  function putSheet(wb, name, ws) {
    if (wb.Sheets[name]) wb.Sheets[name] = ws;
    else XLSX.utils.book_append_sheet(wb, ws, name);
  }

  function exportName() {
    const d = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const base = 'Barkod-Kontrol';
    return `${base}_kontrol_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}.xlsx`;
  }

  function exportBlob() {
    const out = buildWorkbook();
    return new File([out], exportName(), { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }

  function afterExport() {
    meta.lastExport = nowIso();
    state.dirty = 0;
    persist();
    renderDirty();
  }

  async function doDownload() {
    if (!book) return;
    try {
      const f = exportBlob();
      const url = URL.createObjectURL(f);
      const a = document.createElement('a');
      a.href = url; a.download = f.name;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      afterExport();
      toast('Excel indirildi: ' + f.name);
    } catch (e) { console.error(e); toast('Excel oluşturulamadı: ' + e.message); }
  }

  async function doShare() {
    if (!book) return;
    try {
      const f = exportBlob();
      if (navigator.canShare && navigator.canShare({ files: [f] })) {
        await navigator.share({ files: [f], title: 'Barkod Kontrol', text: 'Barkod kontrol sonuçları' });
        afterExport();
      } else {
        doDownload();
      }
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      console.error(e); toast('Paylaşılamadı: ' + e.message);
    }
  }

  // ------------------------------------------------------------------
  // Ürün listesi (sabit) ve sıfırlama
  // ------------------------------------------------------------------
  // Kullanılan ürün listesi: varsayılan (sitedeki data/urun-listesi.xlsx), sunucuya yüklenen (ekibin ortak listesi)
  // ya da bu cihaza yüklenen (sunucu yokken).
  const LIST_DEFAULT = { source: 'default', version: '', name: 'urun-listesi.xlsx', by: '', t: '' };
  let listMeta = Object.assign({}, LIST_DEFAULT);
  let listFetching = false;

  /** Yeni ürün listesini devreye alır; kayıtlar stok koduna göre yeniden eşleşir. */
  function applyList(buf, metaInfo, save = true) {
    const parsed = parseWorkbook(buf); // geçersizse hata fırlatır, mevcut liste korunur
    book = parsed;
    fileBuf = buf;
    listMeta = Object.assign({}, LIST_DEFAULT, metaInfo);
    if (save) {
      if (listMeta.source === 'default') { DB.del('listFile'); DB.del('listMeta'); }
      else { DB.set('listFile', buf); DB.set('listMeta', listMeta); }
    }
    if (countTarget) closeCountCard();
    if (sheetMode === 'detail') closeSheet(false);
    replay();
    rebuildIndex();
    renderAfterChange();
    renderDirty();
    renderSettings();
    if (activeTab() === 'list') renderList();
  }

  function toBase64(buf) {
    const u8 = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
    return btoa(bin);
  }

  /** Ayarlar → Excel Yükle */
  async function onListFile(file) {
    if (!file) return;
    if (!/\.(xlsx|xls)$/i.test(file.name)) { toast('Lütfen bir Excel dosyası (.xlsx) seçin'); return; }
    let buf, parsed;
    try {
      buf = await file.arrayBuffer();
      parsed = parseWorkbook(buf);
    } catch (e) {
      await confirmBox('Excel okunamadı', `<p>${esc(e.message)}</p><p class="small muted">Ürünlerin olduğu sayfada “Barkod” ve “Ürün Adı” başlıkları olmalı.</p>`, 'Tamam');
      return;
    }
    const oldKeys = new Set(book ? book.products.map((p) => p.key) : []);
    const newKeys = new Set(parsed.products.map((p) => p.key));
    const added = [...newKeys].filter((k) => !oldKeys.has(k)).length;
    const removed = [...oldKeys].filter((k) => !newKeys.has(k)).length;
    const withBc = parsed.products.filter((p) => p.codes.length).length;
    const ok = await confirmBox('Ürün listesi güncellensin mi?',
      `<p><b>${esc(file.name)}</b><br>${parsed.products.length} ürün okundu (${withBc} barkodlu) · sayfa: ${esc(parsed.sheetName)}</p>
       <p>Mevcut listeye göre <b>${added}</b> yeni, <b>${removed}</b> çıkarılan ürün.</p>
       <p class="small muted">Yapılmış kontrol ve sayımlar Satıcı Stok Kodu’na göre ilgili ürünlerde kalır.${Sync.url ? ' Liste ekipteki herkese gönderilir.' : ''}</p>
       ${parsed.weakKeys ? `<p class="small" style="color:var(--warn)">⚠ ${parsed.weakKeys} üründe Satıcı Stok Kodu boş veya tekrarlı; bu ürünler barkoduyla eşleştirilir.</p>` : ''}`,
      'Yükle');
    if (!ok) return;
    if (Sync.url) {
      try {
        const j = await Sync.call('POST', { action: 'list', name: file.name, by: userName(), data: toBase64(buf) });
        if (!j.ok) throw new Error(j.error || 'Sunucu hatası');
        applyList(buf, Object.assign({ source: 'server' }, j.list));
      } catch (e) { toast('Liste yüklenemedi: ' + e.message); return; }
    } else {
      applyList(buf, { source: 'local', name: file.name, by: userName(), t: nowIso(), version: 'local-' + rid() });
    }
    toast(`Ürün listesi güncellendi: ${book.products.length} ürün`);
  }

  async function resetList() {
    const ok = await confirmBox('Varsayılan listeye dönülsün mü?',
      `<p>Yüklenen liste kaldırılır, sitedeki varsayılan ürün listesi kullanılır.${Sync.url ? ' Ekipteki herkes için geçerlidir.' : ''}</p>`, 'Varsayılana dön', true);
    if (!ok) return;
    try {
      if (Sync.url) {
        const j = await Sync.call('POST', { action: 'list_reset' });
        if (!j.ok) throw new Error(j.error || 'Sunucu hatası');
      }
      applyList(await defaultFile(), LIST_DEFAULT);
      toast('Varsayılan ürün listesine dönüldü');
    } catch (e) { toast('Olmadı: ' + e.message); }
  }

  /** Sunucudaki ortak liste değiştiyse indirip devreye alır. */
  async function syncList(remote) {
    const rv = (remote && remote.version) || '';
    const lv = listMeta.source === 'server' ? listMeta.version : '';
    if (rv === lv || listFetching) return;
    if (!rv) {
      if (listMeta.source !== 'server') return; // sunucuda liste yok: bu cihazdaki liste kalır
      applyList(await defaultFile(), LIST_DEFAULT);
      toast('Ürün listesi varsayılana döndü');
      return;
    }
    listFetching = true;
    try {
      const u = new URL(Sync.url);
      u.searchParams.set('liste', '1');
      u.searchParams.set('v', rv);
      const res = await fetch(u, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      applyList(await res.arrayBuffer(), Object.assign({ source: 'server' }, remote));
      toast(`Ürün listesi güncellendi${remote.by ? ' (' + remote.by + ')' : ''}: ${book.products.length} ürün`);
    } catch (e) {
      console.warn('Ürün listesi alınamadı', e);
    } finally { listFetching = false; }
  }

  function renderSettings() {
    if (!book) return;
    const withBc = book.products.filter((p) => p.codes.length).length;
    const src = listMeta.source === 'server' ? 'Ekibin ortak listesi (sunucuya yüklendi)'
      : listMeta.source === 'local' ? 'Bu cihaza yüklendi' : 'Varsayılan liste';
    $('listInfo').innerHTML = `<b>${esc(listMeta.name || 'urun-listesi.xlsx')}</b><br>
      ${book.products.length} ürün · ${withBc} barkodlu · sayfa: ${esc(book.sheetName)}<br>
      <span class="muted">${src}${listMeta.by ? ' · ' + esc(listMeta.by) : ''}${listMeta.t ? ' · ' + fmtDate(listMeta.t) : ''}</span>`;
    $('listReset').hidden = listMeta.source === 'default';
  }

  async function resetAll() {
    if (Sync.url) {
      const ok = await confirmBox('Yeni sayım başlatılsın mı?',
        '<p>Ekipteki <b>herkesin</b> kayıtları temizlenir ve tüm cihazlar sıfırlanır. Mevcut kayıtlar sunucuda <b>veri/arsiv</b> klasörüne yedeklenir.</p><p class="small muted">Önce “Excel İndir” ile çıktı almanız önerilir.</p>', 'Yeni sayım başlat', true);
      if (!ok) return;
      try {
        const j = await Sync.call('POST', { action: 'reset' });
        if (!j.ok) throw new Error(j.error || 'Sunucu hatası');
        await newEpoch(j.epoch);
        toast('Yeni sayım başlatıldı');
      } catch (e) { toast('Sıfırlanamadı: ' + e.message); }
      return;
    }
    const ok = await confirmBox('Kayıtlar sıfırlansın mı?',
      '<p>Eklenen yeni barkodlar, yeni ürünler ve tarama geçmişi silinir. Ürün listesi değişmez.</p>', 'Sıfırla', true);
    if (!ok) return;
    events.clear();
    outbox.clear();
    meta.lastExport = '';
    persist();
    afterEvents();
    showResult('idle', 'Barkodu kameraya gösterin', '', '');
    toast('Kayıtlar sıfırlandı');
  }

  // ------------------------------------------------------------------
  // Ortak çalışma: aynı sitedeki api.php üzerinden eşitleme
  // (site api.php olmadan açılırsa — ör. çift tıklayarak — tek cihaz çalışır)
  // ------------------------------------------------------------------
  const Sync = {
    url: '',
    ready: false,       // sunucu yoklandı mı
    unsupported: false, // api.php yok / PHP çalışmıyor
    busy: false,
    status: 'off', // off | ok | error
    error: '',
    lastOk: 0,
    timer: null,
    soonTimer: null,

    async init() {
      if (!/^https?:$/.test(location.protocol)) { renderSync(); return; }
      this.url = new URL('api.php', location.href).href;
      // Önce yokla: sunucuda api.php yoksa (veya PHP çalışmıyorsa) ve daha önce hiç bağlanılmadıysa tek cihaz
      try { await this.call('GET', null, { since: 0 }); } catch (e) { /* aşağıda karar verilir */ }
      if (this.unsupported && !meta.epoch) {
        this.url = '';
        this.status = 'off';
        renderSync();
        return;
      }
      this.ready = true;
      await this.now();
      document.addEventListener('visibilitychange', () => { if (!document.hidden) this.now(); });
      window.addEventListener('online', () => this.now());
      this.loop();
    },

    loop() {
      clearTimeout(this.timer);
      this.timer = setTimeout(async () => {
        if (!document.hidden) await this.now();
        this.loop();
      }, POLL_MS);
    },

    soon() {
      clearTimeout(this.soonTimer);
      this.soonTimer = setTimeout(() => this.now(), 200);
    },

    async call(method, body, params) {
      const u = new URL(this.url);
      Object.entries(params || {}).forEach(([k, v]) => u.searchParams.set(k, v));
      u.searchParams.set('_', Date.now());
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 20000);
      try {
        const opts = { signal: ctrl.signal, cache: 'no-store' };
        if (method === 'POST') Object.assign(opts, { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
        const res = await fetch(u, opts);
        const txt = await res.text();
        try { return JSON.parse(txt); } catch (e) {
          this.unsupported = true; // api.php yok ya da PHP çalışmıyor
          throw new Error(res.status === 404 ? 'api.php bulunamadı' : 'Sunucu PHP yanıtı vermedi (' + res.status + ')');
        }
      } catch (e) {
        if (e.name === 'AbortError') throw new Error('Zaman aşımı');
        if (e instanceof TypeError) throw new Error('İnternet / bağlantı yok');
        throw e;
      } finally { clearTimeout(to); }
    },

    async now() {
      if (!this.url || !this.ready || this.busy) { renderSync(); return; }
      this.busy = true;
      try {
        // 1) bekleyen kayıtları gönder
        const ids = [...outbox].slice(0, 200);
        if (ids.length) {
          const evs = ids.map((id) => events.get(id)).filter(Boolean);
          const j = await this.call('POST', { epoch: meta.epoch, events: evs });
          if (j.error === 'epoch') await newEpoch(j.epoch);
          else if (!j.ok) throw new Error(j.error || 'Sunucu hatası');
          else { ids.forEach((id) => outbox.delete(id)); persist(); }
        }
        // 2) ekibin yeni kayıtlarını al
        let last = null;
        for (let guard = 0; guard < 50; guard++) {
          const j = await this.call('GET', null, { since: meta.cursor });
          last = j;
          if (!j.ok) throw new Error(j.error || 'Sunucu hatası');
          if (meta.epoch && j.epoch !== meta.epoch) { await newEpoch(j.epoch); continue; }
          meta.epoch = j.epoch;
          if (j.next < meta.cursor) { meta.cursor = 0; continue; }
          merge(j.events);
          meta.cursor = j.next;
          persist();
          if (!j.more) break;
        }
        if (last && 'list' in last) await syncList(last.list);
        this.status = 'ok';
        this.error = '';
        this.lastOk = Date.now();
      } catch (e) {
        this.status = 'error';
        this.error = e.message || String(e);
      } finally {
        this.busy = false;
        renderSync();
      }
    },
  };

  /** Yeni sayım başlatıldı: bu cihazdaki kayıtlar sıfırlanır. */
  async function newEpoch(epoch) {
    const had = events.size > 0;
    events.clear();
    outbox.clear();
    meta = { lastExport: '', epoch, cursor: 0 };
    persist();
    afterEvents();
    if (had) toast('Yeni sayım başlatıldı — kayıtlar sıfırlandı');
  }

  function teamMembers(sinceMs) {
    const from = new Date(Date.now() - sinceMs).toISOString();
    return uniq([...events.values()].filter((e) => e.t >= from && e.by).map((e) => e.by));
  }

  function renderSync() {
    const pill = $('syncPill');
    const pending = outbox.size;
    let cls = 'off', text = 'Tek cihaz', detail = 'Kayıtlar yalnızca bu cihazda tutulur (sunucuya bağlı değil).';
    if (Sync.url) {
      const active = teamMembers(15 * 60 * 1000);
      const today = teamMembers(24 * 60 * 60 * 1000);
      if (Sync.status === 'error') {
        cls = 'err';
        text = pending ? `Bağlantı yok · ${pending} bekliyor` : 'Bağlantı yok';
        detail = `Sunucuya ulaşılamıyor: ${esc(Sync.error)}. Okutmaya devam edebilirsiniz; ${pending ? `<b>${pending}</b> kayıt` : 'kayıtlar'} bağlantı gelince otomatik gönderilir.`;
      } else if (Sync.status === 'ok') {
        cls = pending ? 'wait' : 'ok';
        text = pending ? `Gönderiliyor · ${pending}` : `Ortak · ${Math.max(1, active.length)} kişi`;
        detail = `<b>Bağlı.</b> Son eşitleme ${new Date(Sync.lastOk).toLocaleTimeString('tr-TR')}. `
          + (today.length ? `Bugün okutanlar: ${today.map(esc).join(', ')}.` : 'Henüz okutma yok.');
      } else {
        cls = 'wait'; text = 'Bağlanıyor…'; detail = 'Sunucuya bağlanılıyor…';
      }
    }
    pill.className = 'sync-pill ' + cls;
    $('syncText').textContent = text;
    $('syncDetail').innerHTML = detail;
    $('btnReset').textContent = Sync.url ? 'Yeni Sayım Başlat' : 'Kayıtları Sıfırla';
    if (document.activeElement !== $('userName')) $('userName').value = userName();
  }

  /** Açılış ekranı: siteye giren kişi adını yazıp okutmaya başlar. */
  function showWelcome() {
    const today = Sync.url ? teamMembers(24 * 60 * 60 * 1000) : [];
    $('welcomeInfo').textContent = Sync.url
      ? (today.length ? `Ortak sayım · bugün okutanlar: ${today.join(', ')}` : 'Ortak sayım · okutmalar ekipteki herkese anında yansır')
      : '';
    $('welcomeName').value = userName();
    $('welcome').hidden = false;
    pauseCamera();
    setTimeout(() => $('welcomeName').focus(), 50);
  }

  function onWelcome(e) {
    e.preventDefault();
    const v = $('welcomeName').value.trim().replace(/\s+/g, ' ');
    if (!v) { $('welcomeName').focus(); return; }
    if (/^[\d\s-]{4,}$/.test(v)) {
      // ad kutusuna barkod okutulmuş
      $('welcomeName').value = '';
      $('welcomeInfo').textContent = 'Önce adınızı yazın, sonra barkod okutun.';
      $('welcomeName').focus();
      return;
    }
    try { localStorage.setItem('bk-user', v); } catch (err) {}
    $('welcome').hidden = true;
    renderSync();
    renderFileInfo();
    toast(`Hoş geldiniz, ${v}`);
    focusScan();
    if (camState === 'paused') resumeCamera();
    else if (camState === 'off' && wantCamera()) startCamera();
  }

  function wantCamera() {
    let want = isTouch() ? '1' : '0';
    try { want = localStorage.getItem('bk-cam') ?? want; } catch (e) {}
    return want === '1' && window.isSecureContext;
  }

  // ------------------------------------------------------------------
  // Olaylar
  // ------------------------------------------------------------------
  function switchTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
    document.querySelectorAll('.tabbtn').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
    if (name === 'list') renderList();
    if (name === 'log') renderLog();
    moveCamera(name);
    if (name === 'scan' || (name === 'count' && $('countCard').hidden)) resumeCamera(); else pauseCamera();
    if (name === 'count') renderCount();
    if (name === 'settings') renderSettings();
    focusScan();
    window.scrollTo(0, 0);
  }

  function bind() {
    document.querySelectorAll('.tabbtn').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));
    $('btnStartCam').addEventListener('click', startCamera);
    $('btnStopCam').addEventListener('click', stopCamera);
    $('btnSwitchCam').addEventListener('click', switchCamera);
    $('btnTorch').addEventListener('click', toggleTorch);

    $('manualForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const code = cleanCode($('manualInput').value);
      if (!code) return;
      $('manualInput').value = '';
      if (isTouch()) $('manualInput').blur(); // telefonda klavyeyi kapat; bilgisayarda imleç kutuda kalır
      lastCode = code; lastAt = Date.now();
      handleCode(code);
      focusScan();
    });
    // El okuyucuları barkodun sonuna Tab ekleyebilir: Tab = Kontrol, imleç kutudan çıkmaz
    $('manualInput').addEventListener('keydown', (e) => {
      if (e.key !== 'Tab' || e.shiftKey) return;
      e.preventDefault();
      if ($('manualInput').value.trim()) $('manualForm').requestSubmit();
    });
    // Bilgisayarda barkod kutusu her zaman hazır: boş bir yere tıklanınca imleç geri döner
    document.addEventListener('focusout', (e) => {
      if (!/^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;
      setTimeout(() => {
        const a = document.activeElement;
        if (a && a !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return;
        if (a && a.tagName === 'BUTTON' && a.closest('#countCard')) return; // Kaydet / Vazgeç'e Tab ile geçildi
        focusScan();
      }, 0);
    });
    bindCount();

    // Eşleşme yok paneli
    let st = null;
    $('nameSearch').addEventListener('input', (e) => { clearTimeout(st); st = setTimeout(() => renderSearchResults(e.target.value), 80); });
    $('nameSearch').addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.shiftKey && /^\d{8,14}$/.test(cleanCode(e.target.value))) {
        e.preventDefault();
        e.target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
        return;
      }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      // Arama kutusuna barkod okutulduysa (USB okuyucu) bunu yeni bir okutma say
      const v = cleanCode(e.target.value);
      if (/^\d{8,14}$/.test(v)) { closeSheet(true); lastCode = v; lastAt = Date.now(); handleCode(v); return; }
      e.target.blur();
    });
    $('searchResults').addEventListener('click', (e) => {
      const li = e.target.closest('[data-r]');
      if (li) assignBarcode(+li.dataset.r, sheetCode, true);
    });
    $('btnNotFound').addEventListener('click', markNotFound);
    $('stepNew').addEventListener('submit', saveNewProduct);
    $('btnKeepNotFound').addEventListener('click', () => {
      const n = state.newProducts.find((x) => x.id === editingNewId);
      if (n && n.status === S.NOTFOUND) toast('“Bulunamadı” olarak kaydedildi');
      closeSheet(false);
    });
    $('sheetClose').addEventListener('click', () => closeSheet(true));
    $('sheet').addEventListener('click', (e) => { if (e.target === $('sheet')) closeSheet(true); });

    // Ürünler sekmesi
    let lt = null;
    $('listSearch').addEventListener('input', () => { clearTimeout(lt); lt = setTimeout(() => { listLimit = 100; renderList(); }, 100); });
    $('listFilters').addEventListener('click', (e) => {
      const c = e.target.closest('.chip'); if (!c) return;
      listFilter = c.dataset.f; listLimit = 100;
      $('listFilters').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
      renderList();
    });
    $('listMore').addEventListener('click', () => { listLimit += 200; renderList(); });
    $('productList').addEventListener('click', (e) => { const li = e.target.closest('[data-r]'); if (li) openDetail(+li.dataset.r); });
    $('productTable').addEventListener('click', (e) => {
      const th = e.target.closest('th[data-sort]');
      if (th) {
        if (sortKey === th.dataset.sort) { if (sortDir > 0) sortDir = -1; else { sortKey = ''; sortDir = 1; } }
        else { sortKey = th.dataset.sort; sortDir = 1; }
        renderList();
        return;
      }
      const tr = e.target.closest('tr[data-r]');
      if (tr) openDetail(+tr.dataset.r);
    });
    window.matchMedia('(min-width: 1024px)').addEventListener('change', () => { if ($('tab-list').classList.contains('active')) renderList(); });

    // Kayıtlar sekmesi
    $('logFilters').addEventListener('click', (e) => {
      const c = e.target.closest('.chip'); if (!c) return;
      logFilter = c.dataset.f;
      $('logFilters').querySelectorAll('.chip').forEach((x) => x.classList.toggle('active', x === c));
      renderLog();
    });
    $('logList').addEventListener('click', async (e) => {
      const undo = e.target.closest('[data-undo-bc]');
      if (undo) {
        const [r, code] = undo.dataset.undoBc.split('|');
        const p = book.byRow.get(+r);
        if (!(await confirmBox('Yeni barkod geri alınsın mı?', `<p><b>${esc(p ? p.name : '')}</b></p><p class="mono">${esc(code)}</p>`, 'Geri al', true))) return;
        commit({ type: 'undo_newbc', r: +r, pk: p ? p.key : undefined, code, name: p ? p.name : '', stok: p ? p.code : '' });
        toast('Geri alındı');
        return;
      }
      const del = e.target.closest('[data-del-new]');
      if (del) {
        const n = state.newProducts.find((x) => x.id === del.dataset.delNew);
        if (!n || !(await confirmBox('Kayıt silinsin mi?', `<p><b>${esc(n.name || '(isimsiz)')}</b></p><p class="mono">${esc(n.barcode)}</p>`, 'Sil', true))) return;
        commit({ type: 'del_newprod', pid: n.id, code: n.barcode, name: n.name });
        toast('Silindi');
        return;
      }
      const nn = e.target.closest('[data-new]');
      if (nn) { const n = state.newProducts.find((x) => x.id === nn.dataset.new); if (n) openNewProductForm(n, ''); return; }
      const pr = e.target.closest('[data-r]');
      if (pr) openDetail(+pr.dataset.r);
    });

    $('btnDownload').addEventListener('click', doDownload);
    $('btnShare').addEventListener('click', doShare);
    $('btnExportTop').addEventListener('click', () => (isWide() ? doDownload() : switchTab('log')));
    bindKeyboard();
    $('btnReset').addEventListener('click', resetAll);
    $('welcomeForm').addEventListener('submit', onWelcome);
    $('stepEdit').addEventListener('submit', saveEdit);
    $('editCancel').addEventListener('click', () => openDetail(editRow));
    $('editReset').addEventListener('click', resetEdit);
    // Kopyalama düğmeleri (yakalama aşamasında: satıra tıklama sayılmasın)
    document.addEventListener('click', async (e) => {
      const b = e.target.closest && e.target.closest('[data-copy]');
      if (!b) return;
      e.preventDefault();
      e.stopPropagation();
      const ok = await copyText(b.dataset.copy);
      b.classList.toggle('done', ok);
      setTimeout(() => b.classList.remove('done'), 1200);
      toast(ok ? `Kopyalandı: ${b.dataset.copy}` : 'Kopyalanamadı');
      focusScan();
    }, true);
    $('listFile').addEventListener('change', (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ''; onListFile(f); });
    $('listReset').addEventListener('click', resetList);
    const lc = $('listCard');
    ['dragenter', 'dragover'].forEach((t) => lc.addEventListener(t, (e) => { e.preventDefault(); lc.classList.add('drop'); }));
    ['dragleave', 'drop'].forEach((t) => lc.addEventListener(t, () => lc.classList.remove('drop')));
    lc.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer.files && e.dataTransfer.files[0]; onListFile(f); });
    // sayfanın başka yerine bırakılan dosya tarayıcıda açılmasın
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('drop', (e) => e.preventDefault());
    $('syncPill').addEventListener('click', () => switchTab('settings'));
    $('userName').addEventListener('change', (e) => {
      const v = e.target.value.trim();
      if (!v || /^[\d\s-]{4,}$/.test(v)) { e.target.value = userName(); return; }
      try { localStorage.setItem('bk-user', v); } catch (err) {}
      renderSync();
      renderFileInfo();
      toast('Adınız güncellendi');
    });

    try {
      const probe = new File([''], 'a.xlsx', { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      $('btnShare').hidden = !(navigator.canShare && navigator.canShare({ files: [probe] }));
    } catch (e) { /* paylaşım desteklenmiyor */ }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) pauseCamera();
      else if (!sheetMode && $('tab-scan').classList.contains('active')) resumeCamera();
    });
  }

  // ------------------------------------------------------------------
  // Başlangıç
  // ------------------------------------------------------------------
  /** Varsayılan ürün listesi: sunucudan, olmazsa (file:// ile açıldığında) gömülü kopyadan. */
  async function defaultFile() {
    if (location.protocol !== 'file:') {
      try {
        const res = await fetch(DEFAULT_FILE, { cache: 'no-cache' });
        if (res.ok) return await res.arrayBuffer();
      } catch (e) { /* gömülü kopyaya geç */ }
    }
    if (!window.DEFAULT_XLSX_B64) throw new Error('Varsayılan ürün listesi bulunamadı');
    const bin = atob(window.DEFAULT_XLSX_B64);
    const u8 = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
    return u8.buffer;
  }

  /** Önceki sürümün (olay öncesi) kayıtlarını olaylara çevirir. */
  function migrateOldState(old) {
    const add = (ev) => { ev.id = rid(); ev.dev = DEV_ID; ev.by = ev.by || ''; events.set(ev.id, ev); outbox.add(ev.id); };
    (old.log || []).forEach((l) => {
      if (l.result !== S.MATCH && l.result !== S.NOMATCH) return;
      const rows = typeof l.ref === 'number' ? [l.ref] : [];
      add({ type: 'scan', t: l.t || nowIso(), code: l.code, res: l.result, rows, name: l.name || '' });
    });
    Object.entries(old.added || {}).forEach(([r, codes]) => codes.forEach((code) => {
      const chk = (old.checked || {})[r];
      add({ type: 'newbc', t: (chk && chk.t) || nowIso(), r: +r, code });
    }));
    (old.newProducts || []).forEach((n) => {
      add({ type: 'notfound', t: n.t || nowIso(), code: n.barcode, pid: n.id });
      if (n.status === S.NEWPROD) add({ type: 'newprod', t: n.t || nowIso(), pid: n.id, code: n.barcode, name: n.name, brand: n.brand, note: n.note });
    });
  }

  async function init() {
    bind();
    try {
      const [evs, ob, mt, old] = await Promise.all([DB.get('events'), DB.get('outbox'), DB.get('meta'), DB.get('state')]);
      (evs || []).forEach((e) => events.set(e.id, e));
      (ob || []).forEach((id) => outbox.add(id));
      if (mt) meta = Object.assign(meta, mt);
      if (!evs && old) { migrateOldState(old); meta.lastExport = ''; persist(); }
      if (old) { DB.del('state'); DB.del('file'); }
    } catch (e) { console.warn('Kayıtlar okunamadı', e); }
    try {
      const [lf, lm] = await Promise.all([DB.get('listFile'), DB.get('listMeta')]);
      if (lf && lm) {
        try { applyList(lf, lm, false); } catch (e) { console.warn('Kayıtlı liste açılamadı', e); }
      }
      if (!book) applyList(await defaultFile(), LIST_DEFAULT, false);
    } catch (e) {
      console.error(e);
      $('fileInfo').textContent = 'Ürün listesi yüklenemedi';
      showResult('warn', 'Ürün listesi yüklenemedi', '', esc(e.message));
    }
    replay();
    rebuildIndex();
    renderAfterChange();
    renderDirty();
    Sync.init();

    if (!isTouch()) $('camMsg').textContent = 'Bilgisayar kamerasını açın veya USB barkod okuyucuyla okutun.';
    if (!window.isSecureContext) $('camMsg').textContent = 'Kamera için sayfa HTTPS üzerinden açılmalıdır.';
    if (!userName()) showWelcome();          // önce ad, sonra okutma
    else if (wantCamera()) startCamera();
    focusScan();

    if ('serviceWorker' in navigator && location.protocol === 'https:') {
      navigator.serviceWorker.register('sw.js').catch(() => {});
    }
  }

  // ------------------------------------------------------------------
  // Masaüstü: USB / el barkod okuyucu, kısayollar
  // ------------------------------------------------------------------
  function bindKeyboard() {
    // Barkod okuyucular klavye gibi çok hızlı yazar ve sonunda Enter gönderir.
    let buf = '', last = 0;
    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (!$('welcome').hidden) return;
      if (!$('confirm').hidden) { if (e.key === 'Escape') $('confirmNo').click(); return; }
      if (e.key === 'Escape' && sheetMode) { closeSheet(true); return; }
      const t = e.target;
      const inField = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
      if (inField) return;
      if (e.key === '/' && !sheetMode) {
        e.preventDefault();
        const target = $('tab-list').classList.contains('active') ? $('listSearch') : $('manualInput');
        target.focus();
        return;
      }
      // Tara / Sayım ekranında yazılan / okutulan her karakter doğrudan kutuya gider
      if (!isTouch() && !sheetMode && e.key.length === 1 && scanInputFor(activeTab())) {
        e.preventDefault();
        const el = scanInputFor(activeTab());
        el.focus({ preventScroll: true });
        el.value += e.key;
        return;
      }
      const now = performance.now();
      if (e.key === 'Enter') {
        const code = cleanCode(buf);
        buf = '';
        if (code.length >= 4 && now - last < 300) {
          e.preventDefault();
          if (sheetMode && sheetMode !== 'nomatch') return;
          if (sheetMode === 'nomatch') closeSheet(true);
          if (!$('tab-scan').classList.contains('active')) switchTab('scan');
          lastCode = code; lastAt = Date.now();
          handleCode(code);
        }
        return;
      }
      if (e.key.length === 1) {
        if (now - last > 120) buf = '';
        buf += e.key;
        last = now;
      }
    });
  }



  // test/hata ayıklama için
  window.BarkodKontrol = { handleCode, lookup, searchProducts, get state() { return state; }, get book() { return book; }, get events() { return events; }, get outbox() { return outbox; }, Sync, buildWorkbook };

  init();
})();
