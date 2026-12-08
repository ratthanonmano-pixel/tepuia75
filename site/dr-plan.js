/* DRP — แบบ plan helpers for dr.html: turn a PDF page / photo into an upload-ready JPEG, load
 * plan images through a local IndexedDB cache, and the zone editor (polygons on the plan).
 *
 *   DRP.pdfPageCount(file)          -> Promise<n>      (loads pdf.js on first use)
 *   DRP.pdfPageToBlob(file, pageNo) -> Promise<Blob image/jpeg>  longest side 2400px, <= 16M pixels
 *   DRP.closePdf(file)                 frees the parsed PDF
 *   DRP.imageFileToBlob(file)       -> Promise<Blob image/jpeg>  shrunk to the same limits (never enlarged)
 *   DRP.imageSize(blob)             -> Promise<{w,h}>
 *   DRP.maxBytes                       upload limit (4 MB, as Code.gs); JPEGs are re-encoded smaller until they fit
 *   DRP.loadPlanImage(fileId)       -> Promise<HTMLImageElement>  IndexedDB 'dr-cache' key plan:<fileId>,
 *                                      else GDB.files.get (a broken cache entry is dropped and fetched again;
 *                                      IndexedDB steps give up after 3 s, then the network is used)
 *   DRP.cachePut(fileId, blob) / DRP.cacheDel(fileId) / DRP.clearMemory()
 *   DRP.renderProgress(img, plan, rep, prev, task|'*', meta:{project, system, date, cfg?})
 *                                -> Promise<Blob image/jpeg>  the plan with zones painted by % (DRC.areaPct; '*' weighted
 *                                   by meta.cfg.taskWeights when set), % in the
 *                                   middle of each zone, dashed red edge on zones that did not move, header + legend;
 *                                   long side 2000px, quality 0.85. img must come from loadPlanImage (untainted).
 *   DRP.layout(w, h)             -> {cw, ch, ox, oy, s, pw, ph}  where a w×h plan sits in that image
 *   DRP.thumb(blob, max)         -> Promise<Blob image/jpeg>  small preview
 *   DRP.PC / DRP.shownPct(p) / DRP.pctColor(shown)   the zone colour scale: null none, 0 grey, 1–49 orange, 50–99 yellow, 100 green
 *   new DRP.ZoneEditor(el, plan, ctx, onChange(zones))
 *        ctx: {areas(), tasks(), tasksOf(area), saveArea({area, tasks, newTasks}) -> Promise (resolves once the
 *        system's cfg row is written), weighted()? (task weights are set: a new task needs one in ตั้งค่า)}. After closing a zone (or แก้โซน) a sheet names its area (an existing one,
 *        or a new name, prefilled Z<n>) and picks the area's tasks; the zone gets its area only after saveArea.
 *        zones [{area, pts:[[x,y],...]}] with x,y fractions 0–1 of the image, 4 decimals.
 *        One finger: tap = add point (draw mode) / select zone; drag = pan, or move a vertex of
 *        the selected zone. Two fingers: pinch-zoom / pan only — they never add points.
 *        -> {zones(), view(), state(), screenOf(x,y), destroy()}
 *
 * pdf.js: vendored legacy UMD build 3.11.174 (site/vendor/pdfjs, Apache-2.0) — classic scripts, so it
 * loads from GitHub Pages without a bundler and runs on iPadOS Safari 15. isEvalSupported:false
 * (CVE-2024-4367). No cmaps/standard_fonts: plans are vector drawings; non-embedded fonts fall back
 * to system fonts.
 */
(function () {
  'use strict';
  var MAX_SIDE = 2400, MAX_PIXELS = 16000000, JPEG = 'image/jpeg';
  var QUALITIES = [0.85, 0.72, 0.6, 0.48];
  var BASE = ((document.currentScript && document.currentScript.src) || '').replace(/[^/]*$/, '');
  var PDFJS = BASE + 'vendor/pdfjs/';
  var DRP = { maxBytes: 4 * 1024 * 1024 };
  var noop = function () {};
  function thErr(t) { var e = new Error(t); e.code = 'BAD'; return e; }

  /* ---------------- rasterize ---------------- */
  /** scale that keeps the longest side <= 2400px and the area <= 16M pixels (enlarge only if `up`) */
  function fitScale(w, h, up) {
    var s = Math.min(MAX_SIDE / Math.max(w, h), Math.sqrt(MAX_PIXELS / (w * h)));
    return up ? s : Math.min(1, s);
  }
  function canvas(w, h) {
    var c = document.createElement('canvas'); c.width = w; c.height = h;
    var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);   // JPEG: no transparency
    return c;
  }
  function free(c) { if (c) { c.width = 0; c.height = 0; } }      // Safari keeps canvas memory until resized
  function toBlob(c, q) {
    return new Promise(function (res, rej) { c.toBlob(function (b) { if (b) res(b); else rej(thErr('แปลงรูปไม่สำเร็จ')); }, JPEG, q); });
  }
  /** JPEG of the canvas within DRP.maxBytes: lower quality first, then smaller. Frees the canvas. */
  async function encodeFit(c) {
    try {
      for (var round = 0; round < 6; round++) {
        for (var i = 0; i < QUALITIES.length; i++) {
          var b = await toBlob(c, QUALITIES[i]);
          if (b.size <= DRP.maxBytes) return b;
        }
        var n = canvas(Math.max(1, Math.round(c.width * 0.75)), Math.max(1, Math.round(c.height * 0.75)));
        n.getContext('2d').drawImage(c, 0, 0, n.width, n.height);
        free(c); c = n;
      }
      throw thErr('ไฟล์ใหญ่เกิน 4 MB แม้ย่อแล้ว — ลองใช้ไฟล์อื่น');
    } finally { free(c); }
  }
  function decode(blob) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(blob), im = new Image();
      im.onload = function () { res({ img: im, url: u }); };
      im.onerror = function () { URL.revokeObjectURL(u); rej(thErr('เปิดรูปนี้ไม่ได้ — ใช้ไฟล์ JPG, PNG หรือ PDF')); };
      im.src = u;
    });
  }
  DRP.imageFileToBlob = async function (file) {
    var d = await decode(file), im = d.img;
    try {
      var w = im.naturalWidth, h = im.naturalHeight;
      if (!w || !h) throw thErr('เปิดรูปนี้ไม่ได้ — ใช้ไฟล์ JPG, PNG หรือ PDF');
      var s = fitScale(w, h, false), c = canvas(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      return await encodeFit(c);
    } finally { URL.revokeObjectURL(d.url); im.src = ''; }
  };
  DRP.imageSize = async function (blob) {
    var d = await decode(blob);
    URL.revokeObjectURL(d.url);
    return { w: d.img.naturalWidth, h: d.img.naturalHeight };
  };

  /* ---------------- pdf.js (lazy) ---------------- */
  var libP = null, docs = new Map();
  function pdfjs() {
    if (!libP) {
      libP = new Promise(function (res, rej) {
        var s = document.createElement('script');
        s.src = PDFJS + 'pdf.min.js';
        s.onload = function () {
          var L = window.pdfjsLib;
          if (!L) { rej(thErr('โหลดตัวอ่าน PDF ไม่ได้')); return; }
          L.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
          res(L);
        };
        s.onerror = function () { rej(thErr('โหลดตัวอ่าน PDF ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง')); };
        document.head.appendChild(s);
      });
      libP.catch(function () { libP = null; });
    }
    return libP;
  }
  function openPdf(file) {
    var p = docs.get(file);
    if (!p) {
      p = pdfjs().then(function (L) {
        return file.arrayBuffer().then(function (buf) {
          return L.getDocument({ data: new Uint8Array(buf), isEvalSupported: false, verbosity: 0 }).promise;
        }).catch(function (e) {
          if (e && e.name === 'PasswordException') throw thErr('PDF นี้ล็อกรหัสผ่าน — เปิดไม่ได้');
          throw thErr('เปิด PDF นี้ไม่ได้');
        });
      });
      p.catch(function () { docs.delete(file); });
      docs.set(file, p);
    }
    return p;
  }
  DRP.pdfPageCount = function (file) { return openPdf(file).then(function (d) { return d.numPages; }); };
  DRP.pdfPageToBlob = async function (file, pageNo) {
    var doc = await openPdf(file), page = await doc.getPage(pageNo || 1);
    var v1 = page.getViewport({ scale: 1 }), vp = page.getViewport({ scale: fitScale(v1.width, v1.height, true) });
    var c = canvas(Math.max(1, Math.floor(vp.width)), Math.max(1, Math.floor(vp.height)));
    try { await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise; }
    catch (e) { free(c); throw thErr('แปลงหน้า PDF ไม่สำเร็จ'); }
    finally { page.cleanup(); }
    return encodeFit(c);
  };
  DRP.closePdf = function (file) {
    var p = docs.get(file); if (!p) return;
    docs.delete(file);
    p.then(function (d) { d.destroy(); }, noop);
  };

  /* ---------------- plan image cache ---------------- */
  // IndexedDB is only a cache: every step gives up after IDB_MS (iPad Safari can leave open() or a
  // transaction pending forever), and the caller falls back to the network.
  var IDB_MS = 3000, dbP = null, mem = new Map();
  function idb() {
    if (!dbP) {
      var p = dbP = new Promise(function (res, rej) {
        if (!window.indexedDB) { rej(new Error('no indexedDB')); return; }
        var late = false, to = setTimeout(function () { late = true; rej(new Error('indexedDB timeout')); }, IDB_MS);
        var r;
        try { r = indexedDB.open('dr-cache', 1); } catch (e) { clearTimeout(to); rej(e); return; }
        r.onupgradeneeded = function () { r.result.createObjectStore('files'); };
        r.onsuccess = function () {
          var db = r.result;
          if (late) { db.close(); return; }
          clearTimeout(to);
          db.onclose = db.onversionchange = function () { db.close(); if (dbP === p) dbP = null; };
          res(db);
        };
        r.onerror = function () { clearTimeout(to); rej(r.error); };
        r.onblocked = function () { clearTimeout(to); rej(new Error('blocked')); };
      });
      // A failed open is retried next time, except a hung one (it would cost IDB_MS on every plan).
      p.catch(function (e) { if (dbP === p && !(e && e.message === 'indexedDB timeout')) dbP = null; });
    }
    return dbP;
  }
  function tx(mode, fn) {
    var p = idb();
    return p.then(function (db) {
      return new Promise(function (res, rej) {
        var to = setTimeout(function () { fail(new Error('indexedDB timeout')); }, IDB_MS);
        function fail(e) { clearTimeout(to); if (dbP === p) dbP = null; rej(e); }   // reopen next time
        var t, r;
        try { t = db.transaction('files', mode); r = fn(t.objectStore('files')); } catch (e) { fail(e); return; }
        t.oncomplete = function () { clearTimeout(to); res(r && r.result); };
        t.onerror = t.onabort = function () { fail(t.error || new Error('indexedDB error')); };
      });
    });
  }
  var key = function (id) { return 'plan:' + id; };
  DRP.cachePut = function (id, blob) {
    return blob.arrayBuffer().then(function (buf) { return tx('readwrite', function (s) { s.put({ mime: blob.type, buf: buf }, key(id)); }); });
  };
  DRP.cacheDel = function (id) { mem.delete(id); return tx('readwrite', function (s) { s.delete(key(id)); }).catch(noop); };
  /** forget the decoded plans (iPad memory); the next loadPlanImage reads the IndexedDB cache */
  DRP.clearMemory = function () { mem.clear(); };
  /** decoded image; its blob URL is revoked once loaded (the decoded pixels stay with the img) */
  async function decoded(blob) { var d = await decode(blob); URL.revokeObjectURL(d.url); return d.img; }
  async function fetchPlan(id) {
    var hit = null;
    try { hit = await tx('readonly', function (s) { return s.get(key(id)); }); } catch (e) { hit = null; }   // no / hung IndexedDB: just download
    if (hit && hit.buf) {
      try { return await decoded(new Blob([hit.buf], { type: hit.mime || JPEG })); }
      catch (e) { DRP.cacheDel(id); }
    }
    var blob = await GDB.files.get(id);
    var img = await decoded(blob);
    DRP.cachePut(id, blob).catch(noop);
    return img;
  }
  DRP.loadPlanImage = function (id) {
    var p = mem.get(id);
    if (!p) { p = fetchPlan(id); mem.set(id, p); p.catch(function () { if (mem.get(id) === p) mem.delete(id); }); }
    return p;
  };

  /* ---------------- progress rendering (export for LINE) ---------------- */
  var OUT = 2000, HEAD = 210, MIN_W = 1400, OUT_Q = 0.85, FILL_A = 0.45, LABEL_MIN = 0.022;
  var PC = { zero: '#9AA0A6', low: '#F29B38', mid: '#F2D338', done: '#3D9A50', stall: '#E0463C' };
  var FONT = 'Sarabun, "Noto Sans Thai", "Leelawadee UI", Tahoma, sans-serif';
  /** where a w×h plan goes in the exported image: header band on top, long side OUT px */
  DRP.layout = function (w, h) {
    var s = Math.min(OUT / w, (OUT - HEAD) / h), pw = Math.round(w * s), ph = Math.round(h * s), cw = Math.max(pw, MIN_W);
    return { cw: cw, ch: ph + HEAD, ox: Math.round((cw - pw) / 2), oy: HEAD, s: s, pw: pw, ph: ph };
  };
  /** whole-number % shown on a zone: 0, 1–99 (never rounded to 0 or 100), 100 */
  function shownPct(p) { return p === null ? null : p <= 0 ? 0 : p >= 100 ? 100 : Math.min(99, Math.max(1, Math.round(p))); }
  function pctColor(r) { return r === null ? null : r === 0 ? PC.zero : r === 100 ? PC.done : r < 50 ? PC.low : PC.mid; }
  DRP.PC = PC; DRP.shownPct = shownPct; DRP.pctColor = pctColor;   // the one colour scale (ภาพรวม table + legend use it too)
  function centroid(pts) {
    var a = 0, cx = 0, cy = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var f = pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
      a += f; cx += (pts[j][0] + pts[i][0]) * f; cy += (pts[j][1] + pts[i][1]) * f;
    }
    if (Math.abs(a) < 1e-12) {
      pts.forEach(function (p) { cx += p[0]; cy += p[1]; });
      return [cx / pts.length, cy / pts.length];
    }
    return [cx / (3 * a), cy / (3 * a)];
  }
  function fitFont(x, text, weight, size, maxW) {
    x.font = weight + ' ' + size + 'px ' + FONT;
    var w = x.measureText(text).width;
    if (w > maxW) { size = Math.max(12, Math.floor(size * maxW / w)); x.font = weight + ' ' + size + 'px ' + FONT; }
  }
  function rrect(x, l, t, w, h, r) {
    x.beginPath(); x.moveTo(l + r, t); x.arcTo(l + w, t, l + w, t + h, r); x.arcTo(l + w, t + h, l, t + h, r);
    x.arcTo(l, t + h, l, t, r); x.arcTo(l, t, l + w, t, r); x.closePath();
  }
  function fontsReady() {
    if (!document.fonts || !document.fonts.load) return Promise.resolve();
    return Promise.race([document.fonts.load('700 40px Sarabun').catch(noop), new Promise(function (r) { setTimeout(r, 1500); })]);
  }
  function header(x, L, plan, task, meta) {
    var pad = 36, maxW = L.cw - pad * 2, date = /^\d{4}-\d\d-\d\d$/.test(meta.date || '') ? DRC.fmtDate(meta.date) : (meta.date || '');
    x.fillStyle = '#1F1810'; x.fillRect(0, 0, L.cw, HEAD);
    x.textBaseline = 'alphabetic'; x.textAlign = 'left';
    var t1 = [meta.project, meta.system].filter(Boolean).join(' · ');
    fitFont(x, t1, '700', 46, maxW); x.fillStyle = '#FFFFFF'; x.fillText(t1, pad, 62);
    var t2 = [plan.name, date, 'งาน: ' + (task === '*' ? 'ภาพรวม' : task)].filter(Boolean).join(' · ');
    fitFont(x, t2, '500', 36, maxW); x.fillStyle = '#F2E6D8'; x.fillText(t2, pad, 116);
    var items = [[PC.zero, '0%'], [PC.low, '1–49%'], [PC.mid, '50–99%'], [PC.done, '100%'], [null, 'ไม่ขยับ']];
    var sz = 34, gap = 30, lx = pad, ly = 148;
    x.font = '500 30px ' + FONT;
    items.forEach(function (it) {
      x.fillStyle = '#FFFFFF'; x.fillRect(lx, ly, sz, sz);
      if (it[0]) { x.globalAlpha = FILL_A; x.fillStyle = it[0]; x.fillRect(lx, ly, sz, sz); x.globalAlpha = 1; }
      else { x.setLineDash([8, 5]); x.lineWidth = 5; x.strokeStyle = PC.stall; x.strokeRect(lx + 2.5, ly + 2.5, sz - 5, sz - 5); x.setLineDash([]); }
      x.fillStyle = '#F2E6D8'; x.fillText(it[1], lx + sz + 10, ly + sz - 6);
      lx += sz + 10 + x.measureText(it[1]).width + gap;
    });
  }
  /**
   * The plan with every zone painted by its % (task, or '*' = mean of the area's tasks), the % in the
   * middle of each zone, a dashed red edge on zones that did not move since `prev`, and a header band.
   * img must come from DRP.loadPlanImage (same-origin blob URL: the canvas stays exportable).
   * -> Promise<Blob image/jpeg>, long side 2000px, quality 0.85
   */
  DRP.renderProgress = async function (img, plan, rep, prev, task, meta) {
    meta = meta || {}; task = task || '*';
    await fontsReady();
    var w = img.naturalWidth || +plan.w, h = img.naturalHeight || +plan.h;
    if (!w || !h) throw thErr('เปิดรูปแบบไม่ได้');
    var L = DRP.layout(w, h), c = canvas(L.cw, L.ch), x = c.getContext('2d');
    try {
      header(x, L, plan, task, meta);
      x.drawImage(img, L.ox, L.oy, L.pw, L.ph);
      var cur = (rep && rep.prog) || {}, old = (prev && prev.prog) || {};
      var zs = (plan.zones || []).filter(function (z) { return z && z.pts && z.pts.length >= 3; }).map(function (z) {
        var p = DRC.areaPct(cur, z.area, task, meta.cfg), q = prev ? DRC.areaPct(old, z.area, task, meta.cfg) : null;
        var pts = z.pts.map(function (pt) { return [L.ox + pt[0] * L.pw, L.oy + pt[1] * L.ph]; });
        return { pts: pts, r: shownPct(p), stalled: p !== null && q !== null && Math.abs(p - q) < 1e-9 && p < 100 };
      });
      var path = function (pts) { x.beginPath(); pts.forEach(function (p, i) { if (i) x.lineTo(p[0], p[1]); else x.moveTo(p[0], p[1]); }); x.closePath(); };
      zs.forEach(function (z) {
        var col = pctColor(z.r);
        path(z.pts);
        if (col) { x.globalAlpha = FILL_A; x.fillStyle = col; x.fill(); x.globalAlpha = 1; }
        x.lineWidth = 3; x.strokeStyle = col || PC.zero; x.stroke();
      });
      var lw = Math.round(OUT * 0.005);
      zs.forEach(function (z) {
        if (!z.stalled) return;
        path(z.pts); x.lineWidth = lw; x.strokeStyle = PC.stall; x.setLineDash([lw * 3, lw * 2]); x.stroke(); x.setLineDash([]);
      });
      var minH = Math.ceil(LABEL_MIN * Math.max(L.cw, L.ch));            // label size follows the image, not the zone
      zs.forEach(function (z) {
        if (z.r === null) return;
        var t = z.r + '%', fs = Math.round(OUT * 0.034), m;
        for (var k = 0; k < 4; k++) {
          x.font = '700 ' + fs + 'px ' + FONT; m = x.measureText(t);
          var th = (m.actualBoundingBoxAscent || fs * 0.72) + (m.actualBoundingBoxDescent || 0);
          if (th >= minH * 1.08) break;
          fs = Math.ceil(fs * minH * 1.1 / Math.max(1, th));
        }
        var cc = centroid(z.pts), asc = m.actualBoundingBoxAscent || fs * 0.72, dsc = m.actualBoundingBoxDescent || 0;
        var bw = m.width + fs * 0.6, bh = asc + dsc + fs * 0.45;
        rrect(x, cc[0] - bw / 2, cc[1] - bh / 2, bw, bh, bh * 0.3);
        x.fillStyle = 'rgba(255,255,255,0.92)'; x.fill();
        x.lineWidth = 4; x.strokeStyle = z.stalled ? PC.stall : (pctColor(z.r) || PC.zero); x.stroke();
        x.fillStyle = '#1A1410'; x.textAlign = 'center'; x.textBaseline = 'alphabetic';
        x.fillText(t, cc[0], cc[1] + (asc - dsc) / 2);
      });
      return await toBlob(c, OUT_Q);
    } finally { free(c); }
  };
  /** small JPEG preview of an image blob (longest side `max`), for thumbnails */
  DRP.thumb = async function (blob, max) {
    var d = await decode(blob), im = d.img, c = null;
    try {
      var s = Math.min(1, (max || 360) / Math.max(im.naturalWidth, im.naturalHeight));
      c = canvas(Math.max(1, Math.round(im.naturalWidth * s)), Math.max(1, Math.round(im.naturalHeight * s)));
      c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
      return await toBlob(c, 0.8);
    } finally { free(c); URL.revokeObjectURL(d.url); im.src = ''; }
  };

  /* ---------------- zone editor ---------------- */
  var HIT = 22;              // px: half of a 44px touch target
  var SLOP = 10;             // px a finger may move and still be a tap
  var COLORS = ['#4C9BE0', '#E07A4C', '#5DBB63', '#C46BD6', '#E0C04C', '#4CC9C0', '#E05C8A', '#8A9BE0'];
  var r4 = function (v) { return Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function inside(pt, poly) {
    var c = false;
    for (var i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      var a = poly[i], b = poly[j];
      if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }

  function ZoneEditor(el, plan, ctx, onChange) {
    var zones = (plan.zones || []).map(function (z) { return { area: z.area, pts: (z.pts || []).map(function (p) { return [+p[0], +p[1]]; }) }; });
    var W = +plan.w || 0, H = +plan.h || 0, img = null, loaded = false, dead = false;
    var mode = 'view', draft = [], sel = -1, delArm = false, sheet = null;     // sheet: 'new' | 'edit' | null
    var sd = null;              // sheet data: {all: tasks shown, on: ticked, extra: new tasks, picked: area whose tasks are shown, busy}
    var view = { s: 1, tx: 0, ty: 0 }, cw = 0, ch = 0, fitted = false;
    var ptrs = new Map(), g = null, multi = false;

    el.innerHTML = '<div class="ze-bar"></div><div class="ze-stage"><canvas aria-label="แบบ plan"></canvas><div class="ze-load">กำลังโหลดแบบ…</div></div><div class="ze-sheet" hidden></div>';
    var bar = el.querySelector('.ze-bar'), stage = el.querySelector('.ze-stage'), cv = el.querySelector('canvas'),
      ld = el.querySelector('.ze-load'), sh = el.querySelector('.ze-sheet'), g2 = cv.getContext('2d');

    DRP.loadPlanImage(plan.fileId).then(function (im) {
      if (dead) return;
      img = im; loaded = true; ld.hidden = true;
      if (!W || !H) { W = im.naturalWidth; H = im.naturalHeight; }
      fit(); draw();
    }, function (e) {
      if (!dead) ld.textContent = 'โหลดแบบไม่สำเร็จ' + (e && e.code === 'OFFLINE' ? ' — ออฟไลน์' : '') + ' — กลับไปที่รายการแล้วเปิดใหม่';
    });

    function color(a) { var i = ctx.areas().indexOf(a); if (i < 0) { i = 0; for (var k = 0; k < String(a).length; k++) i = (i * 31 + String(a).charCodeAt(k)) | 0; } return COLORS[Math.abs(i) % COLORS.length]; }
    function fit() {
      if (!W || !H || !cw || !ch) return;
      var s = Math.min(cw / W, ch / H) * 0.96;
      view = { s: s, tx: (cw - W * s) / 2, ty: (ch - H * s) / 2 }; fitted = true;
    }
    function minS() { return Math.min(cw / W, ch / H) * 0.5; }
    function zoomAt(s, ix, iy, sx, sy) {           // image point (ix,iy) lands on screen point (sx,sy)
      s = Math.max(minS(), Math.min(s, minS() * 24));
      view = { s: s, tx: sx - ix * s, ty: sy - iy * s };
    }
    function scr(n) { return { x: view.tx + n[0] * W * view.s, y: view.ty + n[1] * H * view.s }; }
    function norm(p) { return [(p.x - view.tx) / view.s / W, (p.y - view.ty) / view.s / H]; }
    function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
    function pos(e) { var r = cv.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

    function resize() {
      var r = stage.getBoundingClientRect(), w = Math.round(r.width), h = Math.round(r.height);
      if (w === cw && h === ch) return;
      cw = w; ch = h;
      var dpr = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr));
      fit(); draw();
    }
    function path(pts) {
      g2.beginPath();
      pts.forEach(function (p, i) { var x = p[0] * W, y = p[1] * H; if (i) g2.lineTo(x, y); else g2.moveTo(x, y); });
    }
    function draw() {
      if (!cw || !ch) return;
      var dpr = cv.width / cw, s = view.s;
      g2.setTransform(1, 0, 0, 1, 0, 0);
      g2.fillStyle = '#0e0a06'; g2.fillRect(0, 0, cv.width, cv.height);
      if (!W || !H) return;
      g2.setTransform(dpr * s, 0, 0, dpr * s, dpr * view.tx, dpr * view.ty);
      if (img) g2.drawImage(img, 0, 0, W, H); else { g2.fillStyle = '#fff'; g2.fillRect(0, 0, W, H); }
      zones.forEach(function (z, i) {
        var c = color(z.area);
        path(z.pts); g2.closePath();
        g2.globalAlpha = i === sel ? 0.4 : 0.28; g2.fillStyle = c; g2.fill(); g2.globalAlpha = 1;
        g2.lineWidth = (i === sel ? 4 : 2) / s; g2.strokeStyle = i === sel ? '#E09A4C' : c; g2.stroke();
      });
      zones.forEach(function (z) {                 // labels on top of every zone
        var cx = 0, cy = 0; z.pts.forEach(function (p) { cx += p[0]; cy += p[1]; });
        cx = cx / z.pts.length * W; cy = cy / z.pts.length * H;
        var fs = 15 / s; g2.font = '700 ' + fs + 'px Sarabun, sans-serif'; g2.textAlign = 'center'; g2.textBaseline = 'middle';
        var tw = g2.measureText(z.area).width;
        g2.fillStyle = 'rgba(25,18,11,.8)'; g2.fillRect(cx - tw / 2 - 5 / s, cy - fs * 0.75, tw + 10 / s, fs * 1.5);
        g2.fillStyle = '#F2E6D8'; g2.fillText(z.area, cx, cy);
      });
      if (sel >= 0 && zones[sel]) zones[sel].pts.forEach(function (p) { dot(p, 9, '#E09A4C', '#2B1A0A'); });
      if (draft.length) {
        path(draft); g2.lineWidth = 3 / s; g2.strokeStyle = '#E09A4C'; g2.setLineDash([8 / s, 6 / s]); g2.stroke(); g2.setLineDash([]);
        draft.forEach(function (p, i) { dot(p, i === 0 ? 12 : 7, i === 0 && draft.length >= 3 ? '#5DBB63' : '#E09A4C', '#2B1A0A'); });
      }
    }
    function dot(p, r, fill, line) {
      var s = view.s; g2.beginPath(); g2.arc(p[0] * W, p[1] * H, r / s, 0, Math.PI * 2);
      g2.fillStyle = fill; g2.fill(); g2.lineWidth = 2 / s; g2.strokeStyle = line; g2.stroke();
    }

    /* ---- toolbar + area sheet ---- */
    function B(id, t, pri) { return '<button type="button" class="btn' + (pri ? ' pri' : '') + '" id="' + id + '">' + t + '</button>'; }
    function paintBar() {
      var h, hint;
      if (mode === 'draw') {
        h = B('ze_undo', 'ย้อนจุด') + B('ze_cancel', 'เลิกวาด');
        hint = draft.length >= 3 ? 'แตะจุดแรก (สีเขียว) เพื่อปิดรูป · ' + draft.length + ' จุด' : 'แตะบนแบบเพื่อวางจุดมุมของโซน · ' + draft.length + ' จุด';
      } else if (sel >= 0) {
        h = B('ze_area', 'แก้โซน') + '<button type="button" class="btn' + (delArm ? ' danger' : '') + '" id="ze_del">' + (delArm ? 'แตะอีกครั้งเพื่อลบ' : 'ลบโซน') + '</button>' + B('ze_done', 'เสร็จ', true);
        hint = 'พื้นที่ <b>' + esc(zones[sel].area) + '</b> · ลากจุดสีส้มเพื่อแก้รูป';
      } else {
        h = B('ze_draw', '+ วาดโซน', true);
        hint = zones.length ? 'แตะโซนเพื่อเลือก · สองนิ้วเพื่อซูม/เลื่อน' : 'ยังไม่มีโซน — แตะ “+ วาดโซน” · สองนิ้วเพื่อซูม/เลื่อน';
      }
      bar.innerHTML = h + B('ze_fit', 'พอดีจอ') + '<span class="ze-hint">' + hint + '</span>';
    }
    /* The sheet: area buttons + ชื่อใหม่ (the area that is saved), the area's task chips, + งานใหม่, save / cancel. */
    function nextName(areas) { var n = areas.length + 1; while (areas.indexOf('Z' + n) >= 0) n++; return 'Z' + n; }
    function nameVal() { var i = sh.querySelector('#ze_name'); return i ? i.value.trim() : ''; }
    /** show the tasks of `area` (an existing one), or all tasks ticked for a new name; tasks added here stay ticked */
    function pickTasks(area) {
      var known = ctx.areas().indexOf(area) >= 0;
      sd.picked = known ? area : '';
      sd.on = (known ? ctx.tasksOf(area) : ctx.tasks()).concat(sd.extra).slice();
    }
    function openSheet(kind) {
      sheet = kind;
      var areas = ctx.areas(), cur = kind === 'edit' && zones[sel] ? zones[sel].area : nextName(areas);
      sd = { all: ctx.tasks().slice(), on: [], extra: [], picked: '', busy: false };
      pickTasks(cur);
      sh.innerHTML = '<p class="ze-title">โซนนี้คือพื้นที่ไหน?</p>' +
        '<div class="ze-row"><div class="areas ze-areas"></div><label class="ze-name"><span>ชื่อใหม่</span><input id="ze_name" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" aria-label="ชื่อพื้นที่" value="' + esc(cur) + '"></label></div>' +
        '<p class="ze-sub">งานในโซนนี้</p><div class="areas ze-tasks"></div>' +
        '<p class="ze-note"></p><p class="ze-err" role="alert"></p>' +
        '<div class="ze-acts">' + B('ze_sheet_x', 'ยกเลิก') + B('ze_save', 'บันทึกโซน', true) + '</div>';
      sh.hidden = false;
      followKeyboard(true);
      paintSheet();
    }
    /* iPad soft keyboard: keep the sheet (and its save row) above it while the sheet is open */
    var vvOn = null;
    function liftSheet() {
      var vv = window.visualViewport; if (!vv || !sheet) return;
      sh.style.bottom = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)) + 'px';
    }
    function followKeyboard(on) {
      if (vvOn) { vvOn.removeEventListener('resize', liftSheet); vvOn.removeEventListener('scroll', liftSheet); vvOn = null; }
      sh.style.bottom = '';
      var vv = on && window.visualViewport; if (!vv) return;
      vvOn = vv; vv.addEventListener('resize', liftSheet); vv.addEventListener('scroll', liftSheet); liftSheet();
    }
    function paintSheet(adding) {
      var name = nameVal(), typed = sh.querySelector('#ze_newtask');
      typed = typed ? typed.value : '';
      sh.querySelector('.ze-areas').innerHTML = ctx.areas().map(function (a) {
        var on = a === name;
        return '<button type="button" class="btn' + (on ? ' pri' : '') + '" data-area="' + esc(a) + '" aria-pressed="' + on + '">' + esc(a) + '</button>';
      }).join('');
      sh.querySelector('.ze-tasks').innerHTML = sd.all.concat(sd.extra).map(function (t) {
        var on = sd.on.indexOf(t) >= 0;
        return '<button type="button" class="btn chipt' + (on ? ' on' : '') + '" data-task="' + esc(t) + '" aria-pressed="' + on + '">' + (on ? '✓ ' : '') + esc(t) + '</button>';
      }).join('') + (adding ? '<input id="ze_newtask" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="ชื่องานใหม่" placeholder="ชื่องาน แล้วกด Enter">' : B('ze_addtask', '+ งานใหม่'));
      if (adding) sh.querySelector('#ze_newtask').value = typed;
      sh.querySelector('.ze-note').textContent = (sd.extra.length || adding) && ctx.weighted && ctx.weighted()
        ? 'ระบบนี้ตั้งน้ำหนักงานไว้ — งานใหม่ต้องใส่น้ำหนักในแท็บ “ตั้งค่า” ก่อน จึงจะถูกนับใน %' : '';
      paintSave();
    }
    var NONE_ON = 'เลือกงานอย่างน้อย 1 งาน', NO_PIPE = 'ห้ามใช้เครื่องหมาย |';
    function typedTask() { var i = sh.querySelector('#ze_newtask'); return i ? i.value.trim() : ''; }
    function ticked() { return sd.all.concat(sd.extra).filter(function (t) { return sd.on.indexOf(t) >= 0; }); }
    /** the save button: off while saving, with no name, or with no task ticked (a task still being typed counts) */
    function paintSave() {
      var sv = sh.querySelector('#ze_save'), none = !ticked().length && !typedTask();
      sv.disabled = sd.busy || !nameVal() || none;
      sv.textContent = sd.busy ? 'กำลังบันทึก…' : 'บันทึกโซน';
      var e = sh.querySelector('.ze-err');
      if (none) e.textContent = NONE_ON; else if (e.textContent === NONE_ON) e.textContent = '';
    }
    function sheetErr(t) { var e = sh.querySelector('.ze-err'); if (e) e.textContent = t || ''; }
    /** a new task typed but not yet added with Enter is added now; false when it cannot be (has a '|') */
    function commitTyped() {
      var t = typedTask(); if (!t) return true;
      if (t.indexOf('|') >= 0) { sheetErr(NO_PIPE); return false; }
      addTask(t); return true;
    }
    function onName() {                          // typing: an existing name shows that area's tasks
      var n = nameVal(), key = ctx.areas().indexOf(n) >= 0 ? n : '';
      if (key !== sd.picked) pickTasks(n);
      sheetErr(''); paintSheet(!!sh.querySelector('#ze_newtask'));
    }
    function addTask(t) {
      t = String(t || '').trim();
      if (t.indexOf('|') >= 0) { sheetErr(NO_PIPE); return; }
      if (t) {
        if (sd.all.indexOf(t) < 0 && sd.extra.indexOf(t) < 0) sd.extra.push(t);
        if (sd.on.indexOf(t) < 0) sd.on.push(t);
      }
      paintSheet();
    }
    function saveSheet() {
      if (sd.busy || !commitTyped()) return;
      var area = nameVal();
      if (!area) { sheetErr('ใส่ชื่อพื้นที่ก่อน'); return; }
      if (area.indexOf('|') >= 0) { sheetErr(NO_PIPE); return; }
      var tasks = ticked();
      if (!tasks.length) { paintSave(); return; }
      var newTasks = sd.extra.filter(function (t) { return sd.on.indexOf(t) >= 0; });
      var kind = sheet, target = kind === 'edit' ? zones[sel] : null;
      sd.busy = true; sheetErr(''); paintSheet();
      Promise.resolve().then(function () { return ctx.saveArea({ area: area, tasks: tasks, newTasks: newTasks }); }).then(function () {
        if (dead) return;
        var changed = false;
        if (kind === 'new' && draft.length >= 3) { zones.push({ area: area, pts: draft }); draft = []; mode = 'view'; changed = true; }
        else if (kind === 'edit' && target && target.area !== area) { target.area = area; changed = true; }
        closeSheet(); paintBar(); draw();
        if (changed) emit();
      }, function (e) {
        if (dead || !sd) return;
        sd.busy = false; paintSheet();
        var c = e && e.code;                     // Thai only: never the raw error text
        sheetErr(c === 'OFFLINE' ? 'บันทึกโซนไม่สำเร็จ — เชื่อมต่อระบบไม่ได้ — ลองอีกครั้ง'
          : c === 'AUTH' ? 'เข้าสู่ระบบอีกครั้ง แล้วลองบันทึกใหม่' : 'บันทึกไม่สำเร็จ ลองอีกครั้ง');
      });
    }
    function closeSheet() { followKeyboard(false); sheet = null; sd = null; sh.hidden = true; sh.innerHTML = ''; }
    function emit() { onChange(api.zones()); }
    function setMode(m) { mode = m; draft = []; sel = -1; delArm = false; closeSheet(); paintBar(); draw(); }

    function onClick(e) {
      var b = e.target.closest && e.target.closest('button'); if (!b || !el.contains(b)) return;
      if (sd && sd.busy) return;                   // the sheet is saving: wait for it
      var id = b.id;
      if (id !== 'ze_del') delArm = false;
      if (b.dataset.task !== undefined && sd) {
        if (!commitTyped()) return;
        var t = b.dataset.task, i = sd.on.indexOf(t);
        if (i >= 0) sd.on.splice(i, 1); else sd.on.push(t);
        paintSheet(); return;
      }
      if (b.dataset.area !== undefined && sd) {
        if (!commitTyped()) return;
        sh.querySelector('#ze_name').value = b.dataset.area;
        pickTasks(b.dataset.area); sheetErr(''); paintSheet(); return;
      }
      if (id === 'ze_addtask') { paintSheet(true); sh.querySelector('#ze_newtask').focus(); return; }
      if (id === 'ze_save') { saveSheet(); return; }
      if (id === 'ze_draw') setMode('draw');
      else if (id === 'ze_cancel' || id === 'ze_done') setMode('view');
      else if (id === 'ze_undo') { draft.pop(); closeSheet(); }
      else if (id === 'ze_fit') fit();
      else if (id === 'ze_area' && sel >= 0) openSheet('edit');
      else if (id === 'ze_del' && sel >= 0) {
        if (!delArm) delArm = true;
        else { zones.splice(sel, 1); sel = -1; delArm = false; closeSheet(); emit(); }
      } else if (id === 'ze_sheet_x') { if (sheet === 'new') { draft = []; mode = 'view'; } closeSheet(); }
      paintBar(); draw();
    }
    function onInput(e) {
      if (!e.target || !sd) return;
      if (e.target.id === 'ze_name') onName(); else if (e.target.id === 'ze_newtask') paintSave();
    }
    function onKey(e) {
      var t = e.target; if (!t || !sd) return;
      if (t.id === 'ze_name' && e.key === 'Enter') {   // Enter in the name = บันทึกโซน (when it can be saved)
        e.preventDefault(); var sv = sh.querySelector('#ze_save'); if (sv && !sv.disabled) saveSheet(); return;
      }
      if (t.id !== 'ze_newtask') return;
      if (e.key === 'Enter') { e.preventDefault(); addTask(t.value); }
      else if (e.key === 'Escape') { e.preventDefault(); paintSheet(); }
    }

    /* ---- pointers: one finger taps / drags, two fingers only zoom and pan ---- */
    function hitVertex(p) {
      if (sel < 0 || !zones[sel]) return -1;
      var best = -1, bd = HIT;
      zones[sel].pts.forEach(function (n, i) { var d = dist(scr(n), p); if (d <= bd) { bd = d; best = i; } });
      return best;
    }
    function startPinch() {
      var ids = Array.from(ptrs.keys()).slice(0, 2), a = ptrs.get(ids[0]), b = ptrs.get(ids[1]);
      var m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      g = { type: 'pinch', ids: ids, d0: Math.max(1, dist(a, b)), ix: (m.x - view.tx) / view.s, iy: (m.y - view.ty) / view.s, s0: view.s };
    }
    function down(e) {
      if (!loaded) return;
      e.preventDefault();
      try { cv.setPointerCapture(e.pointerId); } catch (x) { /* synthetic or already gone */ }
      var p = pos(e); ptrs.set(e.pointerId, p);
      if (ptrs.size === 1) {
        multi = false;
        var vi = mode === 'view' && !sheet ? hitVertex(p) : -1;
        g = vi >= 0 ? { type: 'drag', id: e.pointerId, vi: vi, start: p, orig: zones[sel].pts[vi].slice(), moved: false }
          : { type: 'tap', id: e.pointerId, start: p, v0: { s: view.s, tx: view.tx, ty: view.ty } };
      } else {
        multi = true;                                              // a 2nd finger: whatever the 1st began is not a tap
        if (g && g.type === 'drag') { zones[sel].pts[g.vi] = g.orig; }
        startPinch(); draw();
      }
    }
    function move(e) {
      if (!ptrs.has(e.pointerId) || !g) return;
      var p = pos(e); ptrs.set(e.pointerId, p);
      if (g.type === 'pinch') {
        var a = ptrs.get(g.ids[0]), b = ptrs.get(g.ids[1]); if (!a || !b) return;
        zoomAt(g.s0 * dist(a, b) / g.d0, g.ix, g.iy, (a.x + b.x) / 2, (a.y + b.y) / 2); draw(); return;
      }
      if (e.pointerId !== g.id) return;
      if (g.type === 'tap' && dist(p, g.start) > SLOP) g.type = 'pan';
      if (g.type === 'pan') { view.tx = g.v0.tx + p.x - g.start.x; view.ty = g.v0.ty + p.y - g.start.y; draw(); }
      else if (g.type === 'drag') {
        if (!g.moved && dist(p, g.start) <= 3) return;
        var n = norm(p); g.moved = true; zones[sel].pts[g.vi] = [r4(n[0]), r4(n[1])]; draw();
      }
    }
    function up(e) {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      var ok = e.type === 'pointerup' && !multi && g && e.pointerId === g.id;
      if (ok && g.type === 'tap') tap(g.start);
      else if (ok && g.type === 'drag' && g.moved) emit();
      else if (g && g.type === 'drag' && !ok) zones[sel].pts[g.vi] = g.orig;      // cancelled
      if (ptrs.size === 0) { g = null; multi = false; }
      else if (g && g.type !== 'pinch') g = null;
      draw();
    }
    function tap(p) {
      var n = norm(p);
      if (sd && sd.busy) return;                   // the sheet is saving
      if (mode === 'draw') {
        if (sheet) return;
        if (draft.length >= 3 && dist(scr(draft[0]), p) <= HIT) { openSheet('new'); paintBar(); return; }
        if (n[0] < 0 || n[0] > 1 || n[1] < 0 || n[1] > 1) return;          // off the plan
        draft.push([r4(n[0]), r4(n[1])]);
      } else {
        if (sheet) closeSheet();
        sel = -1;
        for (var i = zones.length - 1; i >= 0; i--) if (inside(n, zones[i].pts)) { sel = i; break; }
        delArm = false;
      }
      paintBar(); draw();
    }
    function wheel(e) {
      if (!loaded) return;
      e.preventDefault();
      var p = pos(e);
      zoomAt(view.s * Math.exp(-e.deltaY * 0.0015), (p.x - view.tx) / view.s, (p.y - view.ty) / view.s, p.x, p.y); draw();
    }
    var stop = function (e) { e.preventDefault(); };                       // Safari page pinch-zoom over the plan
    cv.addEventListener('pointerdown', down);
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerup', up);
    cv.addEventListener('pointercancel', up);
    cv.addEventListener('lostpointercapture', function (e) { if (ptrs.has(e.pointerId)) up({ type: 'pointercancel', pointerId: e.pointerId }); });
    cv.addEventListener('wheel', wheel, { passive: false });
    cv.addEventListener('gesturestart', stop);
    cv.addEventListener('contextmenu', stop);
    el.addEventListener('click', onClick);
    el.addEventListener('input', onInput);
    el.addEventListener('keydown', onKey);
    var ro = window.ResizeObserver ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(stage); else window.addEventListener('resize', resize);
    paintBar(); resize();

    var api = {
      zones: function () { return zones.map(function (z) { return { area: z.area, pts: z.pts.map(function (p) { return [r4(p[0]), r4(p[1])]; }) }; }); },
      view: function () { return { s: view.s, tx: view.tx, ty: view.ty }; },
      state: function () { return { mode: mode, draft: draft.length, sel: sel, sheet: sheet, loaded: loaded, fitted: fitted }; },
      /** client (viewport) coordinates of an image point given as fractions — for tests */
      screenOf: function (x, y) { var r = cv.getBoundingClientRect(), s = scr([x, y]); return { x: r.left + s.x, y: r.top + s.y }; },
      destroy: function () {
        dead = true; followKeyboard(false);
        if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
        el.removeEventListener('click', onClick);
        el.removeEventListener('input', onInput);
        el.removeEventListener('keydown', onKey);
        free(cv);
      }
    };
    return api;
  }
  DRP.ZoneEditor = ZoneEditor;

  window.DRP = DRP;
})();
