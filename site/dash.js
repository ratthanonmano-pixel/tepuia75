/* Meeting dashboard (dashboard.html) on the Google backend (GDB, site/gdb.js) — READ ONLY: it only subscribes
 * (onSnapshot) to projects, doclog, x_daily, x_issues, x_drcfg and (server with whoami.defectApi only) defects and never adds, sets, updates or deletes.
 * Every number comes from dash-core.js (DASH), whose % come from dr-core.js (DRC) — the Daily Report's numbers.
 * Snapshots (gdb.js polling) repaint in place: a section is redrawn only when what it shows (or its size) changed.
 */
(function () {
  'use strict';
  var COLS = ['projects', 'doclog', 'x_daily', 'x_issues', 'x_drcfg'];
  var ALL = '__all';
  var NS = 'http://www.w3.org/2000/svg';
  var C = { ink: '#F2E6D8', mute: '#C0A88E', line: '#3C2C1B', acc: '#E09A4C', ok: '#3D9A50', na: '#8A8F98', bad: '#E0746A', panel: '#241A10', track: '#1a130c', bg: '#19120B' };
  var STS = [['approved', C.ok, 'อนุมัติ / อนุมัติมีเงื่อนไข'], ['sent', C.acc, 'ส่งแล้ว / รอผล'], ['draft', C.na, 'รอส่ง'], ['rejected', C.bad, 'ไม่อนุมัติ / รอแก้ไข']];
  var MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var thSort = function (a, b) { return String(a).localeCompare(String(b), 'th'); };
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var DFCOL = 'defects';                                  // x_defects through the normal list/subscription; only on a server with whoami.defectApi
  var S = { me: null, pid: '', rows: {}, loaded: {}, err: {}, net: 'ok', snapAt: null, broken: false, defects: [], defLoaded: false };
  // err: collection -> its last load error (until it loads); net: GDB.status(); snapAt: time of the last snapshot (Date);
  // broken: the last render threw
  COLS.forEach(function (c) { S.rows[c] = []; S.loaded[c] = false; });
  var DB = null, subscribed = false, SIG = {};

  /* ---------------- formatting ---------------- */
  function thDate(iso, year) {
    var p = String(iso || '').split('-');
    if (p.length !== 3) return '';
    return (+p[2]) + ' ' + MONTHS[+p[1] - 1] + (year ? ' ' + (+p[0] + 543) : '');
  }
  function pctTxt(p) { return p == null ? '—' : Math.round(p) + '%'; }
  function deltaHtml(d, tail) {
    if (d == null) return '';
    return '<span class="' + (d > 0 ? 'up' : d < 0 ? 'down' : '') + '">' + (d > 0 ? '▲ +' : d < 0 ? '▼ ' : '± ') + d + '%</span>' + (tail || '');
  }
  function fmtN(n) { return String(Math.round(n * 10) / 10); }

  /* ---------------- data ---------------- */
  function ready() { return COLS.every(function (c) { return S.loaded[c]; }); }
  function projects() { return S.rows.projects.slice().sort(function (a, b) { return thSort(a.name || a.id, b.name || b.id); }); }
  function projName(id) { var p = S.rows.projects.filter(function (x) { return x.id === id; })[0]; return p ? p.name || p.id : ''; }
  function validPid(id) { return id === ALL || S.rows.projects.some(function (p) { return p.id === id; }); }
  function pickPid() {
    if (validPid(S.pid)) return;
    var want = lsGet('dash-proj');
    if (want && validPid(want)) { S.pid = want; return; }
    S.pid = S.rows.projects.length === 1 ? S.rows.projects[0].id : ALL;
  }

  /* ---------------- paint helpers ---------------- */
  /** run fn only when sig changed since the last paint of `key` (no flashing on unchanged snapshots) */
  function paint(key, sig, fn) { if (SIG[key] === sig) return; SIG[key] = sig; fn(); }
  function setHtml(el, h) { if (el.innerHTML !== h) el.innerHTML = h; }
  var tip = null;
  function showTip(ev, html) { tip.innerHTML = html; tip.style.opacity = 1; tip.style.left = (ev.clientX + 14) + 'px'; tip.style.top = (ev.clientY - 10) + 'px'; }
  function hideTip() { tip.style.opacity = 0; }
  function el(t, a, p) { var e = document.createElementNS(NS, t); for (var k in a) e.setAttribute(k, a[k]); if (p) p.appendChild(e); return e; }
  function hover(node, html) { node.addEventListener('mousemove', function (ev) { showTip(ev, html); }); node.addEventListener('mouseleave', hideTip); }
  /** shorten an SVG text to maxW pixels (…) */
  function fit(t, maxW) {
    var s = t.textContent;
    if (t.getComputedTextLength() <= maxW) return;
    while (s.length > 1 && t.getComputedTextLength() > maxW) { s = s.slice(0, -1); t.textContent = s + '…'; }
  }
  function size(host) { return { W: Math.max(0, Math.floor(host.clientWidth)), H: Math.max(0, Math.floor(host.clientHeight)) }; }
  function svgIn(host, W, H) { host.innerHTML = ''; return el('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H }, host); }
  function emptyIn(host, text) { host.innerHTML = '<p class="empty">' + esc(text) + '</p>'; }

  /* ---------------- charts ---------------- */
  function lineChart(host, pts, hasReports) {
    var z = size(host);
    paint('line', JSON.stringify([pts, z, hasReports]), function () {
      if (!pts.length) { emptyIn(host, hasReports ? 'ยังไม่มีตัวเลขความคืบหน้า' : 'ยังไม่มีรายงาน Daily Report ของโปรเจกต์นี้'); return; }
      var W = z.W, H = z.H, m = { l: 56, r: 56, t: 14, b: 34 }, fs = 14, s = svgIn(host, W, H);
      var d0 = pts[0].date, span = Math.max(1, DRC.daysBetween(d0, pts[pts.length - 1].date)), L = pts.length - 1;
      var x = function (i) { return pts.length === 1 ? (m.l + W - m.r) / 2 : m.l + (W - m.l - m.r) * DRC.daysBetween(d0, pts[i].date) / span; };
      var y = function (v) { return m.t + (100 - Math.max(0, Math.min(100, v))) * (H - m.t - m.b) / 100; };
      [0, 25, 50, 75, 100].forEach(function (v) {
        el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: C.line, 'stroke-width': 1 }, s);
        el('text', { x: m.l - 10, y: y(v) + 5, 'text-anchor': 'end', fill: C.mute, 'font-size': fs }, s).textContent = v + '%';
      });
      var lastX = Infinity;                                   // x labels from the right: never two closer than 70px
      for (var i = L; i >= 0; i--) {
        if (lastX - x(i) < 70) continue;
        el('text', { x: x(i), y: H - 8, 'text-anchor': 'middle', fill: C.mute, 'font-size': fs }, s).textContent = thDate(pts[i].date);
        lastX = x(i);
      }
      if (pts.length > 1) {
        el('path', { d: 'M' + x(0) + ',' + y(0) + pts.map(function (p, i) { return 'L' + x(i) + ',' + y(p.pct); }).join('') + 'L' + x(L) + ',' + y(0) + 'Z', fill: C.acc, 'fill-opacity': 0.12 }, s);
        el('path', { d: 'M' + pts.map(function (p, i) { return x(i) + ',' + y(p.pct); }).join('L'), fill: 'none', stroke: C.acc, 'stroke-width': 3, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, s);
      }
      pts.forEach(function (p, i) {
        el('circle', { 'class': 'pt', cx: x(i), cy: y(p.pct), r: i === L ? 6 : 3.5, fill: C.acc, stroke: C.panel, 'stroke-width': 2, 'data-date': p.date, 'data-pct': Math.round(p.pct) }, s);
      });
      el('text', { x: x(L) + 10, y: y(pts[L].pct) + 6, fill: C.ink, 'font-size': 18, 'font-weight': 700 }, s).textContent = pctTxt(pts[L].pct);
      var g = el('g', {}, s), cross = el('line', { y1: m.t, y2: H - m.b, stroke: C.mute, 'stroke-dasharray': '3 3', opacity: 0 }, g);
      var dot = el('circle', { r: 6, fill: C.acc, stroke: C.panel, 'stroke-width': 2, opacity: 0 }, g);
      var area = el('rect', { x: m.l - 10, y: m.t, width: W - m.l - m.r + 20, height: H - m.t - m.b, fill: 'transparent' }, s);
      area.addEventListener('mousemove', function (ev) {
        var r = s.getBoundingClientRect(), px = ev.clientX - r.left, best = 0;
        pts.forEach(function (p, i) { if (Math.abs(x(i) - px) < Math.abs(x(best) - px)) best = i; });
        cross.setAttribute('x1', x(best)); cross.setAttribute('x2', x(best)); cross.setAttribute('opacity', 1);
        dot.setAttribute('cx', x(best)); dot.setAttribute('cy', y(pts[best].pct)); dot.setAttribute('opacity', 1);
        showTip(ev, (best === L ? 'ล่าสุด ' : 'สัปดาห์ ') + esc(thDate(pts[best].date, true)) + ' · <b>' + pctTxt(pts[best].pct) + '</b>');
      });
      area.addEventListener('mouseleave', function () { cross.setAttribute('opacity', 0); dot.setAttribute('opacity', 0); hideTip(); });
    });
  }
  /** rows of horizontal bars from the top of the card, shrunk to share its height when there are many: {row, bh, fs} */
  function rowsLayout(n, H) {
    var row = Math.min(52, H / Math.max(n, 1)), bh = Math.max(8, Math.min(30, row * 0.62));
    return { row: row, bh: bh, fs: Math.max(12, Math.min(17, row * 0.5)) };
  }
  function barsChart(host, list) {
    var z = size(host);
    paint('bars', JSON.stringify([list, z]), function () {
      if (!list.length) { emptyIn(host, 'ยังไม่มีระบบหรือรายงานในโปรเจกต์นี้'); return; }
      var W = z.W, s = svgIn(host, W, z.H), Lh = rowsLayout(list.length, z.H), lw = Math.min(200, W * 0.36), rw = 58, x0 = lw, x1 = W - rw;
      list.forEach(function (p, i) {
        var yy = i * Lh.row + (Lh.row - Lh.bh) / 2, mid = yy + Lh.bh / 2 + Lh.fs * 0.35;
        var idle = p.notStarted || p.blank;               // no number yet: counted 0% (Rulings 7, 9) or, with no number anywhere, not counted
        var g = el('g', { 'class': 'bar', 'data-sys': p.sys, 'data-pct': p.pct == null ? '' : Math.round(p.pct), 'data-state': idle ? 'notstarted' : '' }, s);
        fit(Object.assign(el('text', { x: 0, y: mid, fill: C.ink, 'font-size': Lh.fs }, g), { textContent: p.sys }), lw - 12);
        el('rect', { x: x0, y: yy, width: x1 - x0, height: Lh.bh, rx: 4, fill: C.track }, g);
        if (p.pct != null) el('rect', { x: x0, y: yy, width: (x1 - x0) * Math.max(0, Math.min(100, p.pct)) / 100, height: Lh.bh, rx: 4, fill: C.acc }, g);
        // a system with no number yet (no report / blank cells): say so on its bar
        if (idle) el('text', { 'class': 'ns', x: x0 + 10, y: mid, fill: C.mute, 'font-size': Math.min(15, Lh.fs) }, g).textContent = 'ยังไม่เริ่ม';
        el('text', { x: x1 + 10, y: mid, fill: p.pct == null || p.notStarted ? C.mute : C.ink, 'font-size': Lh.fs + 1, 'font-weight': 700 }, g).textContent = pctTxt(p.pct);
        hover(g, esc(p.sys) + ' · ' + (p.notStarted ? 'ยังไม่เริ่ม (นับเป็น 0%)' : p.blank ? 'ยังไม่เริ่ม' : p.pct == null ? 'ยังไม่มีรายงาน' : '<b>' + pctTxt(p.pct) + '</b>'));
      });
    });
  }
  function testsChart(host, docs) {
    var z = size(host);
    paint('tests', JSON.stringify([docs.kinds, z]), function () {
      if (!docs.kinds.length) { emptyIn(host, 'ยังไม่มีเอกสารงานเทสต์ในโปรเจกต์นี้'); return; }
      var W = z.W, s = svgIn(host, W, z.H), Lh = rowsLayout(docs.kinds.length, z.H), lw = Math.min(210, W * 0.36), x0 = lw, x1 = W - 66;
      docs.kinds.forEach(function (k, i) {
        var yy = i * Lh.row + (Lh.row - Lh.bh) / 2, mid = yy + Lh.bh / 2 + Lh.fs * 0.35, cx = x0, label = k.name.replace(/ Test Report$/, '');
        var g = el('g', { 'class': 'kind', 'data-kind': k.kind, 'data-name': k.name, 'data-approved': k.approved, 'data-sent': k.sent, 'data-draft': k.draft, 'data-rejected': k.rejected }, s);
        var lt = el('text', { x: 0, y: mid, fill: C.ink, 'font-size': Lh.fs }, g); lt.textContent = label; fit(lt, lw - 12);
        hover(lt, esc(k.name) + ' · ' + k.total + ' ใบ');
        STS.forEach(function (st) {
          var v = k[st[0]]; if (!v) return;
          var w = (x1 - x0) * v / k.total - 2, r = el('rect', { 'class': 'seg', 'data-st': st[0], x: cx, y: yy, width: Math.max(w, 2), height: Lh.bh, rx: 4, fill: st[1] }, g);
          if (w > 26 && Lh.bh >= 16) el('text', { x: cx + w / 2, y: mid, 'text-anchor': 'middle', fill: C.bg, 'font-size': Math.min(15, Lh.fs), 'font-weight': 700, 'pointer-events': 'none' }, g).textContent = v;
          hover(r, esc(k.name) + ' · ' + st[2] + ' <b>' + v + '</b> / ' + k.total);
          cx += w + 2;
        });
        el('text', { x: x1 + 10, y: mid, fill: C.mute, 'font-size': Math.min(15, Lh.fs) }, g).textContent = k.approved + '/' + k.total;
      });
    });
  }
  function issuesList(ul, iss) {
    var h = iss.count ? iss.top.map(function (i) {
      return '<li data-no="' + esc(i.no) + '"><b class="txt" title="' + esc(i.text) + '">' + esc(i.text) + '</b><span class="sys">' + esc(i.system) + '</span><span class="age">' +
        (i.age == null ? '' : i.age + ' วัน') + '</span></li>';
    }).join('') : '<li class="ok"><span class="txt">ไม่มีปัญหาค้าง</span></li>';
    setHtml(ul, h);
    setHtml($('#iss_sub'), iss.count > iss.top.length ? esc(iss.top.length + ' จาก ' + iss.count + ' เรื่อง · เรียงตามจำนวนวัน') : 'เรียงตามจำนวนวัน');
  }

  /* ---------------- KPI cards ---------------- */
  function kpi(id, attrs, v, l, d) {
    var a = Object.keys(attrs).map(function (k) { return ' data-' + k + '="' + esc(attrs[k] == null ? '' : attrs[k]) + '"'; }).join('');
    return '<div class="kpi" id="' + id + '"' + a + '>' + v + '<div class="l">' + l + '</div><div class="d">' + (d || '&nbsp;') + '</div></div>';
  }
  function kpisHtml(o) {
    var mp = o.manpower, iss = o.issues, docs = o.docs;
    var v1 = o.pct == null ? '<div class="v none">—</div>' : '<div class="v">' + Math.round(o.pct) + '<small>%</small></div>';
    var d1 = o.pct == null ? (o.latest ? 'ยังไม่มีตัวเลขความคืบหน้า' : 'ยังไม่มีรายงาน Daily Report') : o.allN != null ? 'เฉลี่ยจาก ' + o.allN + ' โปรเจกต์' : o.delta == null ? 'ยังไม่มีข้อมูล 7 วันก่อน' : deltaHtml(o.delta, ' จาก 7 วันก่อน');
    var v2 = docs.total ? '<div class="v">' + docs.approved + '<small>/ ' + docs.total + '</small></div>' : '<div class="v none">—</div>';
    var d2 = docs.total ? 'อนุมัติแล้ว ' + docs.approved + ' จาก ' + docs.total + ' ใบ · รอผล ' + docs.sent : 'ยังไม่มีเอกสารงานเทสต์';
    var v3 = mp ? '<div class="v">' + fmtN(mp.total) + '<small>คน</small></div>' : '<div class="v none">—</div>';
    var d3 = !mp ? 'ยังไม่มีรายงาน Daily Report' : 'ช ' + fmtN(mp.m) + ' · ญ ' + fmtN(mp.f) +
      (o.allN != null ? ' · รวม ' + mp.projects + ' โปรเจกต์' : ' · เฉลี่ย ' + mp.days + ' วัน ' + Math.round(mp.avg7) + ' คน');
    var l3 = o.allN != null ? 'แรงงานวันล่าสุดของแต่ละโปรเจกต์' : 'แรงงานวันล่าสุด' + (mp ? ' (' + esc(thDate(mp.date)) + ')' : '');
    var v4 = '<div class="v' + (iss.count ? ' bad' : '') + '">' + iss.count + '<small>เรื่อง</small></div>';
    var d4 = iss.count ? (iss.maxAge == null ? '' : 'นานสุด ' + iss.maxAge + ' วัน') : 'ไม่มีปัญหาค้าง';
    return kpi('k_pct', { v: o.pct == null ? '' : Math.round(o.pct), d: o.delta == null ? '' : o.delta }, v1, 'ความคืบหน้ารวม', d1) +
      kpi('k_tests', { approved: docs.approved, total: docs.total, sent: docs.sent }, v2, 'งานเทสต์อนุมัติแล้ว', d2) +
      kpi('k_mp', mp ? { total: fmtN(mp.total), m: fmtN(mp.m), f: fmtN(mp.f), avg: mp.avg7 == null ? '' : Math.round(mp.avg7), date: mp.date || '' } : { total: '' }, v3, l3, d3) +
      kpi('k_iss', { count: iss.count, max: iss.maxAge == null ? '' : iss.maxAge }, v4, 'ปัญหาค้าง', d4);
  }


  /* ---------------- Defect row ---------------- */
  var DF_C = { opened: '#338ced', closed: DFC.STATUS.closed.color };   // blue (not a status colour) + the DFC closed green: dataviz validator on #241A10 passes (CVD deutan 22.7, tritan 5.4 with the gap + legend)
  function dfLink(pid, q) { return 'defect.html?' + (pid && pid !== ALL ? 'project=' + encodeURIComponent(pid) + '&' : '') + q; }
  function weeksChart(host, weeks) {
    var z = size(host);
    paint('dfweeks', JSON.stringify([weeks, z]), function () {
      var W = z.W, H = z.H;
      if (W < 40 || H < 40) { host.innerHTML = ''; return; }
      var s = svgIn(host, W, H), m = { l: 28, r: 4, t: 8, b: 22 }, mx = Math.max(1, Math.max.apply(null, weeks.map(function (w) { return Math.max(w.opened, w.closed); })));
      var top = Math.max(4, Math.ceil(mx / 2) * 2), pw = (W - m.l - m.r) / weeks.length, bw = Math.max(4, Math.min(22, (pw - 10) / 2 - 1)), y = function (v) { return m.t + (H - m.t - m.b) * (1 - v / top); };
      [0, top / 2, top].forEach(function (v) {
        el('line', { x1: m.l, x2: W - m.r, y1: y(v), y2: y(v), stroke: C.line, 'stroke-width': 1 }, s);
        el('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', fill: C.mute, 'font-size': 12 }, s).textContent = v;
      });
      weeks.forEach(function (w, i) {
        var cx = m.l + pw * (i + 0.5), g = el('g', { 'class': 'wk', 'data-week': w.week, 'data-opened': w.opened, 'data-closed': w.closed }, s);
        [['opened', -bw - 1], ['closed', 1]].forEach(function (b) {
          var v = w[b[0]], h = Math.max(0, (H - m.b) - y(v));
          if (v > 0) el('rect', { 'class': 'b_' + b[0], x: cx + b[1], y: y(v), width: bw, height: h, rx: Math.min(4, bw / 2), fill: DF_C[b[0]] }, g);
        });
        if ((weeks.length - 1 - i) % (pw < 52 ? 2 : 1) === 0) el('text', { x: cx, y: H - 6, 'text-anchor': 'middle', fill: C.mute, 'font-size': 12 }, g).textContent = thDate(w.week);   // from the newest week back, every other one when narrow
        var hit = el('rect', { x: cx - pw / 2, y: m.t, width: pw, height: H - m.t - m.b, fill: 'transparent' }, g);
        hover(hit, 'สัปดาห์ ' + esc(thDate(w.week)) + '<br>เปิดใหม่ <b>' + w.opened + '</b> · ปิดแล้ว <b>' + w.closed + '</b>');
      });
    });
  }
  function paintDefects(t) {
    var sec = $('#dfrow');
    var on = !!(GDB.defects && GDB.defects.supported()) && S.defLoaded;   // old server: no defect parts at all
    var pid = S.pid, ids = pid === ALL ? projects().map(function (p) { return p.id; }) : pid, d = on ? DASH.defects(S.defects, ids, t) : null;
    sec.hidden = !on || !d.total;                         // nothing logged for this selection: no empty row taking the charts' height
    document.body.classList.toggle('hasdf', !sec.hidden);
    if (sec.hidden) return;
    var ST = DFC.STATUS, link = function (q) { return 'href="' + esc(dfLink(pid, q)) + '"'; };
    var nums = [['open', d.open, 'เปิดอยู่', ST.open.color, 'status=open'], ['fixed', d.fixed, 'แก้แล้ว', ST.fixed.color, 'status=fixed'],
      ['closedwk', d.closedWeek, 'ปิดสัปดาห์นี้', ST.closed.color, null], ['over', d.overdue, 'เกินกำหนด', ST.open.color, 'status=open&overdue=1']];
    setHtml($('#df_nums'), nums.map(function (n) {     // closed this week has no filter on the Defect page: a plain tile, not a link that would show other rows
      var inner = '<b style="color:' + n[3] + '">' + n[1] + '</b><span>' + n[2] + '</span>';
      return n[4] ? '<a class="' + n[0] + '" id="dfn_' + n[0] + '" data-n="' + n[1] + '" ' + link(n[4]) + '>' + inner + '</a>'
        : '<div class="dfa ' + n[0] + '" id="dfn_' + n[0] + '" data-n="' + n[1] + '">' + inner + '</div>';
    }).join(''));
    setHtml($('#df_old'), d.oldest.length ? d.oldest.map(function (x) {
      return '<li data-no="' + esc(x.no) + '"><a href="' + esc(dfLink(x.projectId, 'status=open')) + '"><span class="no">' + esc(x.no || 'D-?') + '</span><span class="txt" title="' + esc(x.title) + '">' + esc(x.title) + '</span>' +
        '<span class="who">' + esc(x.assignee || 'ยังไม่ระบุ') + '</span><span class="age">' + (x.age == null ? '' : x.age + ' วัน') + '</span></a></li>';
    }).join('') : '<li class="ok"><span class="txt" style="color:var(--mute)">ไม่มี defect ค้าง</span></li>');
    weeksChart($('#df_weeks'), d.weeks);
  }

  /** the defect row took height: the ปัญหาค้าง list shows the rows that fit (the sub line says n จาก m) */
  function fitIssues() {
    var ul = $('#issues'), li = [].slice.call(ul.children);
    li.forEach(function (x) { x.hidden = false; });
    if ($('#dfrow').hidden) return;                       // no defect row: every row shows (as before)
    var H = ul.clientHeight, shown = li.filter(function (x) { x.hidden = x.offsetTop + x.offsetHeight > H + 1; return !x.hidden; }).length;
    if (shown < li.length && shown) setHtml($('#iss_sub'), esc(shown + ' จาก ' + li.length + ' เรื่อง · เรียงตามจำนวนวัน'));
  }

  /* ---------------- views ---------------- */
  function renderProject(t) {
    var o = DASH.summary(S.rows, S.pid, t);
    setWarn(o.weighted ? weightWarn(o.unweighted) : '');
    setHtml($('#kpis'), kpisHtml(o));
    $('#line_sub').textContent = '% รวมทุกระบบ' + (o.weighted ? ' (ถ่วงน้ำหนัก)' : '') + ' · รายสัปดาห์';
    lineChart($('#line'), o.series, !!o.latest);
    barsChart($('#bars'), o.systems);
    testsChart($('#tests'), o.docs);
    issuesList($('#issues'), o.issues);
    return o;
  }
  /** ทุกโปรเจกต์: the sum of each project's own latest-day total (each project's newest report day, not one common date) */
  function allManpower(sums) {
    var mps = sums.map(function (s) { return s.manpower; }).filter(Boolean);
    if (!mps.length) return null;
    var m = 0, f = 0;
    mps.forEach(function (x) { m += x.m; f += x.f; });
    return { m: m, f: f, total: m + f, projects: mps.length, avg7: null, date: null };
  }
  function renderAll(t) {
    setWarn('');                                            // per project only (each project card is its own)
    var list = projects(), ids = list.map(function (p) { return p.id; });
    var sums = list.map(function (p) { return DASH.summary(S.rows, p.id, t); });
    var pcts = sums.map(function (s) { return s.pct; }).filter(function (v) { return v != null; });
    var o = {
      pct: pcts.length ? pcts.reduce(function (a, b) { return a + b; }, 0) / pcts.length : null, delta: null, allN: pcts.length,
      docs: DASH.docStatus(S.rows.doclog, ids), issues: DASH.openIssues(S.rows.x_issues, ids, t),
      manpower: allManpower(sums),
      latest: DASH.latestDate(sums.map(function (s) { return { date: s.latest }; })), weighted: sums.some(function (s) { return s.weighted; })
    };
    setHtml($('#kpis'), kpisHtml(o));
    setHtml($('#projs'), list.length ? list.map(function (p, i) {
      var s = sums[i];
      return '<button type="button" class="pcard" data-pid="' + esc(p.id) + '" data-pct="' + (s.pct == null ? '' : Math.round(s.pct)) + '" data-delta="' + (s.delta == null ? '' : s.delta) +
        '" data-tests="' + s.docs.approved + '/' + s.docs.total + '" data-issues="' + s.issues.count + '">' +
        '<span class="pn">' + esc(p.name || p.id) + '</span>' +
        (s.pct == null ? '<span class="pv none">' + (s.latest ? 'ยังไม่มีตัวเลขความคืบหน้า' : 'ยังไม่มีรายงาน') + '</span>' : '<span class="pv">' + Math.round(s.pct) + '%' + (s.delta == null ? '' : '<small>' + deltaHtml(s.delta) + '</small>') + '</span>') +
        '<span class="pm">เทสต์อนุมัติ <b>' + s.docs.approved + '</b> / ' + s.docs.total + ' ใบ · ปัญหาค้าง <b>' + s.issues.count + '</b> เรื่อง</span>' +
        '<span class="pm">' + (s.latest ? 'ข้อมูลถึง ' + esc(thDate(s.latest, true)) : 'ยังไม่มี Daily Report') + '</span></button>';
    }).join('') : '<p class="empty">ยังไม่มีโปรเจกต์</p>');
    return o;
  }
  /** the line under the header: what has no weight while weights are set (not counted in the %), '' when nothing */
  /** set before the charts are drawn: the line takes height from them (they size to their cards) */
  function setWarn(t) { var ww = $('#wnote_warn'); ww.hidden = !t; if (ww.textContent !== t) ww.textContent = t; }
  function weightWarn(u) {
    if (!u) return '';
    var parts = (u.systems.length ? ['ระบบ ' + u.systems.join(', ')] : [])
      .concat(u.tasks.map(function (x) { return 'งาน ' + x.tasks.join(', ') + ' (' + x.sys + ')'; }));
    return parts.length ? '⚠ ยังไม่มีน้ำหนัก (ไม่นับใน % รวม): ' + parts.join(' · ') : '';
  }
  /** a collection that failed to load: a Thai message until it loads (gdb.js keeps polling, so it can recover) */
  function paintErr() {
    var off = S.net === 'offline' && !ready();                // first load while offline: not "กำลังโหลด…" forever
    var t = S.broken ? 'แสดงผลไม่สำเร็จ — ลองรีเฟรช' : off ? 'เชื่อมต่อไม่ได้ — ตรวจอินเทอร์เน็ต (จะลองใหม่อัตโนมัติ)' : Object.keys(S.err).length ? 'โหลดข้อมูลไม่สำเร็จ — ลองรีเฟรช' : '';
    var e = $('#loaderr');
    e.hidden = !t;
    if (t && e.textContent !== t) e.textContent = t;
    $('#loading').hidden = !!t || ready();
    paintNet();
  }
  /** offline after the numbers were shown: they stay, with the time of the last snapshot */
  function paintNet() {
    var b = $('#netbar'), show = S.net === 'offline' && ready() && !!S.snapAt && $('#loaderr').hidden;   // one message at a time (same place)
    var t = show ? 'เชื่อมต่อไม่ได้ — ตัวเลข ณ ' + hhmm(S.snapAt) : '';
    b.hidden = !show;
    if (b.textContent !== t) b.textContent = t;
  }
  function hhmm(d) { var p = function (n) { return (n < 10 ? '0' : '') + n; }; return p(d.getHours()) + ':' + p(d.getMinutes()); }
  function render() {
    try { draw(); S.broken = false; }
    catch (e) { S.broken = true; console.error(e); }
    if (S.me) paintErr();
  }
  function draw() {
    if (!S.me) return;
    paintErr();
    if (!ready()) return;
    pickPid();
    var all = S.pid === ALL, t = DFC.today();           // one today (Asia/Bangkok) for every number on the page
    var opts = '<option value="' + ALL + '">ทุกโปรเจกต์</option>' + projects().map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name || p.id) + '</option>'; }).join('');
    var sel = $('#proj');
    if (sel.innerHTML !== opts) sel.innerHTML = opts;
    if (sel.value !== S.pid) sel.value = S.pid;
    $('#kpis').hidden = false;
    $('#charts').hidden = all; $('#projs').hidden = !all;
    paintDefects(t);
    var o = all ? renderAll(t) : renderProject(t);
    var name = all ? 'ทุกโปรเจกต์' : projName(S.pid);
    if ($('#projname').textContent !== name) $('#projname').textContent = name;
    if (!all) fitIssues();
    $('#wnote').hidden = !o.weighted;
    var asof = o.latest ? 'ข้อมูลถึง ' + thDate(o.latest, true) : 'ยังไม่มีรายงาน';
    if ($('#asof').textContent !== asof) $('#asof').textContent = asof;
  }

  /* ---------------- snapshots (read only) ---------------- */
  function subscribe() {
    if (subscribed) return;
    subscribed = true;
    if (GDB.defects && GDB.defects.supported()) {
      DB.collection(DFCOL).onSnapshot(function (snap) {
        S.defects = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
        S.defLoaded = true; render();
      }, function () {});                                 // a failure just leaves the Defect row out
    }
    COLS.forEach(function (c) {
      DB.collection(c).onSnapshot(function (snap) {
        S.rows[c] = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
        S.loaded[c] = true; delete S.err[c]; S.snapAt = new Date();
        render();
      }, function (e) { S.err[c] = (e && (e.code || e.message)) || 'error'; paintErr(); });
    });
  }

  document.addEventListener('change', function (e) {
    if (e.target && e.target.id === 'proj') { S.pid = e.target.value; lsSet('dash-proj', S.pid); hideTip(); render(); }
  });
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('.pcard');
    if (b && b.dataset.pid) { S.pid = b.dataset.pid; lsSet('dash-proj', S.pid); hideTip(); render(); }
  });
  var rz = null;
  window.addEventListener('resize', function () { clearTimeout(rz); rz = setTimeout(render, 120); });
  // label widths are measured (fit): redraw the charts once Sarabun has loaded
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { delete SIG.line; delete SIG.bars; delete SIG.tests; delete SIG.dfweeks; render(); });

  /* ---------------- sign-in (same gate as dr.html) ---------------- */
  var UI = { gate: null, bar: null, done: new WeakSet() };
  function gBtn(box) { if (!box || UI.done.has(box)) return; UI.done.add(box); try { GDB.renderButton(box); } catch (e) {} }
  function gate(show, text, googleBtn) {
    var g = UI.gate;
    if (!g && show) {
      g = UI.gate = document.createElement('div'); g.id = 'gdbgate';
      g.innerHTML = '<div class="lmcard"><h3>TEPUIA 75</h3><p class="sub">ภาพรวมโปรเจกต์</p><button type="button" class="btn pri" id="gdbsignin">เข้าสู่ระบบด้วย Google</button><div id="gdbgbtn"></div><p class="err" id="gdbmsg"></p><a id="gatehome" href="./" style="display:inline-block;margin-top:10px;min-height:44px;line-height:44px;padding:0 12px;color:inherit;opacity:.8;text-decoration:underline">⌂ กลับหน้าแรก</a></div>';
      document.body.appendChild(g);
      g.querySelector('#gdbsignin').addEventListener('click', gdbSignIn);
    }
    if (!g) return;
    g.style.display = show ? 'flex' : 'none';
    if (!show) return;
    g.querySelector('#gdbmsg').textContent = text || '';
    if (googleBtn) { g.querySelector('#gdbsignin').style.display = 'none'; gBtn(g.querySelector('#gdbgbtn')); }
  }
  function bar(show) {
    var b = UI.bar;
    if (!b && show) {
      b = UI.bar = document.createElement('div'); b.className = 'gdbbar'; b.setAttribute('role', 'alert');
      b.innerHTML = '<b>เข้าสู่ระบบอีกครั้ง</b><span>การเข้าสู่ระบบหมดอายุ — ตัวเลขบนหน้านี้จะอัปเดตต่อหลังเข้าสู่ระบบ</span><div class="gdbbarbtn"></div>';
      document.body.appendChild(b);
    }
    if (!b) return;
    b.style.display = show ? 'flex' : 'none';
    if (show) gBtn(b.querySelector('.gdbbarbtn'));
  }
  function gdbSignIn() {
    GDB.signIn().catch(function (e) {
      var c = e && e.code;
      if (c === 'denied') return;
      if (c === 'NO_PROMPT') { gate(true, '', true); return; }
      gate(true, c === 'OFFLINE' ? 'เชื่อมต่อระบบไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง' : 'เข้าสู่ระบบไม่สำเร็จ — ลองอีกครั้ง', c !== 'OFFLINE');
    });
  }
  async function signedIn() {
    var email = await GDB.user().id(); if (!email) return;
    S.me = { email: email };
    gate(false); bar(false);
    subscribe();
    render();
  }
  function boot() {
    var cf = window.TEPUIA_CONFIG || {};
    tip = $('#tip');
    if (!cf.execUrl || !cf.clientId || !window.GDB) {
      $('#loading').textContent = 'หน้านี้ใช้กับระบบ Google ของทีมเท่านั้น — ยังไม่ได้ตั้งค่า (site/config.js)';
      return;
    }
    DB = GDB.db();
    USERMENU.mount($('#who'));   // name + sign-out (nothing to send from this page)
    S.net = GDB.status() === 'offline' ? 'offline' : 'ok';
    GDB.onStatus(function (st) { S.net = st === 'offline' ? 'offline' : 'ok'; if (S.me) paintErr(); });
    gate(true);
    GDB.onAuth(function (ev) {
      if (ev === 'ok') { signedIn(); return; }
      if (ev === 'expired') { bar(true); return; }
      if (ev === 'denied') {
        subscribed = false; S.me = null; bar(false);
        COLS.forEach(function (c) { S.loaded[c] = false; }); S.defLoaded = false;
        gate(true, 'บัญชีนี้ยังไม่ได้รับอนุญาต — ติดต่อผู้ดูแล', true);
      }
    });
    GDB.init({ execUrl: cf.execUrl, clientId: cf.clientId, pollMs: cf.pollMs }).then(gdbSignIn, function () {
      gate(true, 'โหลดระบบเข้าสู่ระบบของ Google ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วรีเฟรชหน้านี้');
    });
  }

  /* tests / debugging: read-only view of the state */
  window.DASHUI = { ready: function () { return !!S.me && ready() && !$('#kpis').hidden; }, pid: function () { return S.pid; }, _S: S };
  boot();
})();
