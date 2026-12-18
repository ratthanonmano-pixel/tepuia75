/* DFP — the Defect page's drawing viewer: one project drawing (x_drcfg type 'plan') with numbered defect pins.
 * Needs DRP (dr-plan.js) for DRP.loadPlanImage.
 *
 *   new DFP.PinView(el, plan, opts) -> {refresh(), setMode('view'|'place'), destroy(), screenOf(x,y), view(), state(), fit(),
 *                                       reveal(x, y, bottomPx)}
 *     plan  {fileId, w, h, zones:[{area, pts:[[x,y]..]}]}  (w/h: the plan's size; the image's own size when missing)
 *     opts.pins()          -> [{id, x, y, no, status, overdue, selected, unsync?}]   x,y fractions 0–1 of the image
 *     opts.onTap(id|null)  a pin was tapped (null: an empty spot of the drawing, in view mode)
 *     opts.onPlace(x, y)   place mode: the drawing was tapped there (fractions, 4 decimals) — or null: no place mode
 *     opts.onMove(id, x, y) the SELECTED pin was dragged there — or null: pins never move
 *     opts.canMove(id)     optional; false keeps that pin still (default: any selected pin may be dragged)
 *   The drawing is fitted once (and by fit()); a stage resize (card / sheet opening) keeps the zoom and keeps every point
 *   where it is on screen (a selected pin pushed out of the stage is brought back in). Interaction like DRP.ZoneEditor: one finger / mouse drag = pan, pinch / wheel = zoom, double-tap (or double-click)
 *   on an empty spot = zoom in 2× there. A tap is a press that moved <= 10 px. Pins are circles centred on their spot,
 *   >= 32 px at any zoom (40 px when selected), coloured by status (DFC.STATUS); an overdue open pin has a pulsing
 *   ring. Pins closer than a tap target: a tap on them fans them out around the spot (tap one to open it, anywhere
 *   else to fold them back). Zone outlines are drawn faintly with their names.
 *   Pins are <button class="dfp-pin" data-pin="<id>" data-status="..."> in an overlay (keyboard: Tab + Enter opens one);
 *   pointer input is read on the stage, so a pin never steals a pan or pinch.
 *   screenOf(x, y) -> client (viewport) coordinates of an image point; view() -> {s, tx, ty, W, H} (stage px).
 */
(function () {
  'use strict';
  var SLOP = 10, PIN = 32, PIN_SEL = 40, FAN_R = 46, DBL_MS = 320, DBL_PX = 30, DRAG_MIN = 4;
  var COLOR = { open: '#d83a2e', fixed: '#e8902a', closed: '#2e9d5b' };
  var r4 = function (v) { return Math.round(Math.min(1, Math.max(0, v)) * 1e4) / 1e4; };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  function short(no) { var m = /^D-0*(\d+)$/.exec(String(no || '')); return m ? m[1] : '?'; }

  function PinView(el, plan, opts) {
    opts = opts || {};
    var W = +plan.w || 0, H = +plan.h || 0, img = null, loaded = false, dead = false, mode = 'view';
    var view = { s: 1, tx: 0, ty: 0 }, cw = 0, ch = 0, sx0 = 0, sy0 = 0, fitted = false;
    var ptrs = new Map(), g = null, multi = false, lastTap = null, fan = null, dragPos = null, items = [];

    el.innerHTML = '<div class="dfp-stage"><canvas aria-label="แบบ"></canvas><div class="dfp-pins"></div><div class="dfp-load">กำลังโหลดแบบ…</div></div>';
    var stage = el.querySelector('.dfp-stage'), cv = el.querySelector('canvas'), layer = el.querySelector('.dfp-pins'),
      ld = el.querySelector('.dfp-load'), g2 = cv.getContext('2d');

    DRP.loadPlanImage(plan.fileId).then(function (im) {
      if (dead) return;
      img = im; loaded = true; ld.hidden = true;
      if (!W || !H) { W = im.naturalWidth; H = im.naturalHeight; }
      fitted = false; fit(); draw();
    }, function (e) {
      if (!dead) ld.textContent = 'โหลดแบบไม่สำเร็จ' + (e && e.code === 'OFFLINE' ? ' — ออฟไลน์' : '') + ' — ลองเปิดใหม่';
    });

    function fit() {
      if (!W || !H || !cw || !ch) return;
      var s = Math.min(cw / W, ch / H) * 0.96;
      view = { s: s, tx: (cw - W * s) / 2, ty: (ch - H * s) / 2 }; fitted = true;
    }
    function minS() { return Math.min(cw / W, ch / H) * 0.5; }
    function zoomAt(s, ix, iy, sx, sy) {           // image point (ix,iy) lands on stage point (sx,sy)
      s = Math.max(minS(), Math.min(s, minS() * 40));
      view = { s: s, tx: sx - ix * s, ty: sy - iy * s };
    }
    function scr(x, y) { return { x: view.tx + x * W * view.s, y: view.ty + y * H * view.s }; }
    function norm(p) { return [(p.x - view.tx) / view.s / W, (p.y - view.ty) / view.s / H]; }
    function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
    function pos(e) { var r = stage.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

    function resize() {
      var r = stage.getBoundingClientRect(), w = Math.round(r.width), h = Math.round(r.height);
      if ((w === cw && h === ch) || !w || !h) return;        // unchanged, or hidden (another view): keep the view as it is
      var ow = cw, oh = ch, ol = sx0, ot = sy0;
      cw = w; ch = h; sx0 = r.left; sy0 = r.top;
      var dpr = window.devicePixelRatio || 1;
      cv.width = Math.max(1, Math.round(w * dpr)); cv.height = Math.max(1, Math.round(h * dpr));
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      if (!fitted || !ow || !oh) fit();                       // only the first sizing fits the drawing (and พอดีจอ)
      else {                                                  // the card / sheet opened or closed: same zoom, every point stays
        view.tx += ol - r.left; view.ty += ot - r.top;        // where it is on screen; a selected pin pushed out is brought back
        var sp = (opts.pins ? opts.pins() : []).filter(function (q) { return q.selected; })[0], at = sp && scr(sp.x, sp.y);
        if (at && (at.x < 24 || at.y < 24 || at.x > w - 24 || at.y > h - 24)) { view.tx += w / 2 - at.x; view.ty += h / 2 - at.y; }
      }
      draw();
    }

    /* ---- drawing: the plan + faint zones on the canvas, pins as positioned buttons ---- */
    function draw() {
      if (dead) return;
      paintPins();
      if (!cw || !ch) return;
      var dpr = cv.width / cw, s = view.s;
      g2.setTransform(1, 0, 0, 1, 0, 0);
      g2.fillStyle = '#0e0a06'; g2.fillRect(0, 0, cv.width, cv.height);
      if (!W || !H) return;
      g2.setTransform(dpr * s, 0, 0, dpr * s, dpr * view.tx, dpr * view.ty);
      if (img) g2.drawImage(img, 0, 0, W, H); else { g2.fillStyle = '#fff'; g2.fillRect(0, 0, W, H); }
      (plan.zones || []).forEach(function (z) {
        if (!z || !z.pts || z.pts.length < 3) return;
        g2.beginPath();
        z.pts.forEach(function (p, i) { var x = p[0] * W, y = p[1] * H; if (i) g2.lineTo(x, y); else g2.moveTo(x, y); });
        g2.closePath();
        g2.globalAlpha = 0.08; g2.fillStyle = '#4C9BE0'; g2.fill(); g2.globalAlpha = 0.55;
        g2.lineWidth = 1.5 / s; g2.strokeStyle = '#4C9BE0'; g2.setLineDash([6 / s, 4 / s]); g2.stroke(); g2.setLineDash([]);
        g2.globalAlpha = 1;
        var cx = 0, cy = 0; z.pts.forEach(function (p) { cx += p[0]; cy += p[1]; });
        cx = cx / z.pts.length * W; cy = cy / z.pts.length * H;
        var fs = 12 / s; g2.font = '600 ' + fs + 'px Sarabun, sans-serif'; g2.textAlign = 'center'; g2.textBaseline = 'middle';
        g2.globalAlpha = 0.7; g2.fillStyle = '#1f5f9a'; g2.fillText(z.area || '', cx, cy); g2.globalAlpha = 1;
      });
    }
    function pinSize(p) { return p.selected ? PIN_SEL : PIN; }
    /** stage position of each pin (fanned pins sit on a circle around their spot) */
    function placed() {
      var list = items.map(function (p) {
        var at = dragPos && dragPos.id === p.id ? scr(dragPos.x, dragPos.y) : scr(p.x, p.y);
        return { p: p, x: at.x, y: at.y, fx: at.x, fy: at.y };
      });
      if (fan) {
        var mem = list.filter(function (q) { return fan.ids.indexOf(q.p.id) >= 0; });
        var cx = 0, cy = 0; mem.forEach(function (q) { cx += q.x; cy += q.y; });
        cx /= mem.length || 1; cy /= mem.length || 1;
        var rad = Math.max(FAN_R, mem.length * 44 / (2 * Math.PI));
        mem.forEach(function (q, i) {
          var a = -Math.PI / 2 + i * 2 * Math.PI / mem.length;
          q.x = cx + rad * Math.cos(a); q.y = cy + rad * Math.sin(a); q.fanned = true;
        });
      }
      return list;
    }
    function paintPins() {
      items = (opts.pins ? opts.pins() : []) || [];
      if (fan) fan.ids = fan.ids.filter(function (id) { return items.some(function (p) { return p.id === id; }); });
      if (fan && fan.ids.length < 2) fan = null;
      var html = placed().map(function (q) {
        var p = q.p, d = pinSize(p), c = COLOR[p.status] || COLOR.open;
        var cls = 'dfp-pin' + (p.selected ? ' sel' : '') + (p.overdue ? ' overdue' : '') + (p.unsync ? ' unsync' : '') + (q.fanned ? ' fan' : '');
        return '<button type="button" class="' + cls + '" data-pin="' + esc(p.id) + '" data-status="' + esc(p.status) + '" aria-label="' + esc(p.no || 'D-?') + '"' +
          ' style="width:' + d + 'px;height:' + d + 'px;background:' + c + ';transform:translate(' + (q.x - d / 2) + 'px,' + (q.y - d / 2) + 'px)">' +
          esc(short(p.no)) + '</button>';
      }).join('');
      layer.innerHTML = html;
    }

    /* ---- pointers ---- */
    function hits(p) {
      var out = [];
      placed().forEach(function (q) { var r = pinSize(q.p) / 2 + 4; var d = Math.hypot(q.x - p.x, q.y - p.y); if (d <= r) out.push({ id: q.p.id, d: d, fanned: !!q.fanned }); });
      return out.sort(function (a, b) { return a.d - b.d; });
    }
    function movable(id) {
      if (!opts.onMove || mode !== 'view') return false;
      var p = items.filter(function (q) { return q.id === id; })[0];
      if (!p || !p.selected) return false;
      return opts.canMove ? !!opts.canMove(id) : true;
    }
    function startPinch() {
      var ids = Array.from(ptrs.keys()).slice(0, 2), a = ptrs.get(ids[0]), b = ptrs.get(ids[1]);
      var m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      g = { type: 'pinch', ids: ids, d0: Math.max(1, dist(a, b)), ix: (m.x - view.tx) / view.s, iy: (m.y - view.ty) / view.s, s0: view.s };
    }
    function down(e) {
      if (!loaded || (e.pointerType === 'mouse' && e.button !== 0)) return;
      e.preventDefault();
      try { stage.setPointerCapture(e.pointerId); } catch (x) { /* synthetic */ }
      var p = pos(e); ptrs.set(e.pointerId, p);
      if (ptrs.size === 1) {
        multi = false;
        var h = fan ? [] : hits(p), id = h.length === 1 ? h[0].id : null;
        g = id && movable(id) ? { type: 'pin', id: e.pointerId, pin: id, start: p, moved: false, v0: null }
          : { type: 'tap', id: e.pointerId, start: p, v0: { s: view.s, tx: view.tx, ty: view.ty } };
      } else {
        multi = true;
        if (g && g.type === 'pin') dragPos = null;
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
      else if (g.type === 'pin') {
        if (!g.moved && dist(p, g.start) <= DRAG_MIN) return;
        g.moved = true; var n = norm(p); dragPos = { id: g.pin, x: r4(n[0]), y: r4(n[1]) }; paintPins();
      }
    }
    function up(e) {
      if (!ptrs.has(e.pointerId)) return;
      ptrs.delete(e.pointerId);
      var ok = e.type === 'pointerup' && !multi && g && e.pointerId === g.id;
      if (ok && g.type === 'tap') tap(g.start);
      else if (ok && g.type === 'pin') {
        if (g.moved && dragPos) { var d = dragPos; dragPos = null; paintPins(); if (opts.onMove) opts.onMove(d.id, d.x, d.y); }
        else { dragPos = null; tap(g.start); }
      } else if (g && g.type === 'pin') dragPos = null;
      if (ptrs.size === 0) { g = null; multi = false; }
      else if (g && g.type !== 'pinch') g = null;
      draw();
    }
    function tap(p) {
      if (fan) {
        var fh = hits(p).filter(function (h) { return h.fanned; });
        fan = null;
        if (fh.length) { paintPins(); if (opts.onTap) opts.onTap(fh[0].id); return; }
        paintPins();
        if (mode !== 'place') return;
      }
      var n = norm(p);
      if (mode === 'place') {
        if (n[0] < 0 || n[0] > 1 || n[1] < 0 || n[1] > 1) return;          // off the drawing
        if (opts.onPlace) opts.onPlace(r4(n[0]), r4(n[1]));
        return;
      }
      var h = hits(p);
      if (h.length === 1) { lastTap = null; if (opts.onTap) opts.onTap(h[0].id); return; }
      if (h.length > 1) { lastTap = null; fan = { ids: h.map(function (x) { return x.id; }) }; draw(); return; }
      var now = Date.now();
      if (lastTap && now - lastTap.t < DBL_MS && dist(lastTap.p, p) < DBL_PX) {
        lastTap = null; zoomAt(view.s * 2, (p.x - view.tx) / view.s, (p.y - view.ty) / view.s, p.x, p.y); draw(); return;
      }
      lastTap = { t: now, p: p };
      if (opts.onTap) opts.onTap(null);
    }
    function wheel(e) {
      if (!loaded) return;
      e.preventDefault();
      var p = pos(e);
      zoomAt(view.s * Math.exp(-e.deltaY * 0.0015), (p.x - view.tx) / view.s, (p.y - view.ty) / view.s, p.x, p.y); draw();
    }
    function onClick(e) {                            // keyboard Enter / Space on a focused pin (pointer taps are read above)
      var b = e.target.closest && e.target.closest('.dfp-pin');
      if (!b || e.detail !== 0) return;
      if (opts.onTap) opts.onTap(b.dataset.pin);
    }
    var stop = function (e) { e.preventDefault(); };
    stage.addEventListener('pointerdown', down);
    stage.addEventListener('pointermove', move);
    stage.addEventListener('pointerup', up);
    stage.addEventListener('pointercancel', up);
    stage.addEventListener('lostpointercapture', function (e) { if (ptrs.has(e.pointerId)) up({ type: 'pointercancel', pointerId: e.pointerId }); });
    stage.addEventListener('wheel', wheel, { passive: false });
    stage.addEventListener('gesturestart', stop);
    stage.addEventListener('contextmenu', stop);
    stage.addEventListener('dblclick', stop);
    layer.addEventListener('click', onClick);
    var ro = window.ResizeObserver ? new ResizeObserver(resize) : null;
    if (ro) ro.observe(stage); else window.addEventListener('resize', resize);
    resize();

    return {
      refresh: function () { draw(); },
      setMode: function (m) { mode = m === 'place' ? 'place' : 'view'; fan = null; stage.classList.toggle('placing', mode === 'place'); draw(); },
      fit: function () { fit(); draw(); },
      /** pan (no zoom) so the image point (x,y) shows inside the stage, above `bottom` px covered by a sheet */
      reveal: function (x, y, bottom) {
        if (!cw || !ch || !W || !H) return;
        var p = scr(x, y), lo = 50, hi = Math.max(lo, ch - (bottom || 0) - 50);
        if (p.y < lo || p.y > hi) view.ty += (lo + hi) / 2 - p.y;
        if (p.x < 30 || p.x > cw - 30) view.tx += cw / 2 - p.x;
        draw();
      },
      screenOf: function (x, y) { var r = stage.getBoundingClientRect(), s = scr(x, y); return { x: r.left + s.x, y: r.top + s.y }; },
      view: function () { return { s: view.s, tx: view.tx, ty: view.ty, W: W, H: H }; },
      state: function () { return { mode: mode, loaded: loaded, fitted: fitted, fan: fan ? fan.ids.slice() : null }; },
      destroy: function () {
        dead = true;
        if (ro) ro.disconnect(); else window.removeEventListener('resize', resize);
        layer.removeEventListener('click', onClick);
        cv.width = 0; cv.height = 0;
        el.innerHTML = '';
      }
    };
  }

  window.DFP = { PinView: PinView, COLOR: COLOR };
})();
