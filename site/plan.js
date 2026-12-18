/* แผนงาน page (plan.html) on the Google backend (GDB, site/gdb.js): one schedule per project, shown MS-Project style — a grid pane and a
 * Gantt pane side by side, one row = one item on both sides (44px), scrolling together.
 * Row: x_drcfg doc DRC.docId('sch', projectId) = {type:'sched', projectId, contractor, contractStart, contractFinish, v:2,
 *      items:[{id, lvl, desc, start, dur, hl, system, task, pct, preds:[{id, lag}]}], rev, updatedBy} (+ updatedAt from the backend).
 *      v1 rows (items with kind 'group'|'task') are migrated on open (PLAN.migrate) and written as v2 by the next save.
 * Start and Duration are stored, Finish is derived (PLAN.finishOf). A task with usable predecessors has its Start computed (PLAN.schedule).
 * Pure logic lives in plan-core.js (PLAN): every structural edit is a PLAN op, then PLAN.schedule, then re-render + autosave.
 * Save: autosave after DEBOUNCE_MS, get-before-set; a newer row by someone else -> conflict bar (#pl_conflict), never a silent overwrite.
 * Collapsed summaries are per device (localStorage 'plan-fold:<pid>'), the splitter position too ('plan-split2'; the older key is ignored so the narrower Description default applies); neither is saved to the row.
 * DOM contract (Task 4 builds on it): #pl_split > #pl_grid (grid pane: .gh header, #pl_rows) + #pl_splitter + #pl_gantt (> #pl_chart: .g-head
 *      with .g-month, #pl_gbody with .g-row); rows [data-row="<id>"] in both panes, same order, 44px; classes sel / summary / hl / behind;
 *      fold toggle [data-fold="<id>"]; grid cells [data-f="desc|dur|start|finish|preds|link|pct:<id>"], [data-c="no|planned|actual|gap:<id>"];
 *      toolbar #pl_add #pl_outdent #pl_indent #pl_del, menu #pl_more → #pl_more_menu (#pl_up #pl_down #pl_link #pl_unlink #pl_hl #pl_multi),
 *      #pl_multi_off chip, #pl_zday #pl_zweek #pl_zmonth
 *      #pl_today_btn #pl_export; confirm bar #pl_confirm (#pl_confirm_ok / #pl_confirm_cancel); toast #pl_toast (#pl_undo);
 *      #pl_contractor #pl_cstart #pl_cfinish #pl_status #pl_msg #pl_total. PL.select(ids), PL._S.items / PL._S.sel for tests.
 * Gantt pane: inside each .g-row a plan bar .g-bar[data-id] (task; class behind) or .g-sum[data-id] (summary), the actual bar .g-act[data-id];
 *      the selected task bars carry the 12px (24px on touch) handles .g-h-start / .g-h-end; arrows svg#pl_arrows path[data-from][data-to]
 *      (class dash = predecessor ignored by the scheduler; rows hidden under a collapsed summary draw at that summary); #pl_today_line;
 *      drag tooltip #pl_tip; row reorder handle [data-handle="<id>"] (≡) in the grid's Item cell with drop line #pl_dropline.
 *      Bar drag: Pointer Events; touch only on the selected row's bar (body touch-action pan-y, ends none; live only after >= 10px clearly
 *      sideways, days counted from there; elsewhere pan); ≡ handle on touch: long press (300 ms) arms the reorder, a swipe before that scrolls;
 *      a reorder shows the 'ย้ายแล้ว · เลิกทำ' toast. Preview moves only the dragged
 *      bar, PLAN.dragTo + schedule + save once on release; Esc / pointercancel restore. Zoom px/day 28 / 8 / 2.5 (localStorage 'plan-zoom').
 *      PL.zoomPx() px per day, PL.paintChart(view), PL._drag() (the drag in progress, for tests).
 */
(function () {
  'use strict';
  var DEBOUNCE_MS = 5000, UNDO_MS = 5000;
  var COL = 'x_drcfg';
  var MSG_FIN_BEFORE = 'วันเสร็จต้องไม่ก่อนวันเริ่ม', MSG_FIN_NOSTART = 'ใส่วันเริ่มก่อน';
  var MSG_DUR = 'จำนวนวันต้องเป็นจำนวนเต็มตั้งแต่ 1', MSG_PCT = '% ต้องเป็นจำนวนเต็ม 0–100';
  var MSG_DAILY_WAIT = 'กำลังโหลดรายงานประจำวัน — ลองอีกครั้งในอีกสักครู่', MSG_DAILY_ERR = 'โหลดรายงานประจำวันไม่สำเร็จ — ลองรีเฟรช';
  var XWAIT = 'ยังโหลดข้อมูลจากระบบไม่เสร็จ — ยังไม่ได้บันทึก รอสักครู่แล้วลองอีกครั้ง';
  var ISO = /^\d{4}-\d\d-\d\d$/;
  var ZOOM = { day: 28, week: 8, month: 2.5 }, ZOOM_KEY = 'plan-zoom';   // px per day; the choice is remembered per device
  var ROW_H = 44, DRAG_MIN = 4, TOUCH_MIN = 10, HOLD_MS = 300, HOLD_SLOP = 8;   // touch: sideways px before a bar drag; long press for the ≡ handle                           // row height (both panes); px a pointer must travel before a press becomes a drag
  var MSG_LIMIT = 'ถูกจำกัดโดยงาน ';
  var SPLIT_MIN = 0.4, SPLIT_MAX = 0.72, SPLIT_KEY = 'plan-split2';
  var NO_W = 84, NO_W_TOUCH = 106;                       // Item column (CSS --cno): ≡ handle (18px / 44px on touch) + numbers up to 1.1.1.1.1
  var WIDE = 1600;                                        // from this viewport width the default split shows every column (through จริง %)
  function gridAll() { return gridFirst() + 160 + 72 + 132; }
  function gridFirst() {                                  // Item..ก่อนหน้า (CSS --cols): visible without scrolling the grid pane when the screen allows
    var coarse = !!(window.matchMedia && matchMedia('(pointer:coarse)').matches);
    return (coarse ? NO_W_TOUCH : NO_W) + 240 + 56 + 112 + 112 + 84 + 4;
  }

  var $ = function (s) { return document.querySelector(s); };
  var $$ = function (s) { return [].slice.call(document.querySelectorAll(s)); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  var thSort = function (a, b) { return String(a).localeCompare(String(b), 'th'); };
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function rev() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }

  var S = {
    me: null, projects: [], projLoaded: false, pid: '', rows: [], loaded: false,
    daily: [], dailyLoaded: false, exporting: false,
    plan: null, base: null, dirty: false, editSeq: 0, ourRevs: {}, conflict: null,
    bver: 0, dailyErr: false, saving: null, saveAgain: null, timer: null, note: { t: '', ok: true },
    sel: [], anchor: null, multi: false, fold: {}, pending: null, undo: null, zoom: Object.prototype.hasOwnProperty.call(ZOOM, lsGet(ZOOM_KEY)) ? lsGet(ZOOM_KEY) : 'week', view: null
  };
  Object.defineProperty(S, 'items', { get: function () { return S.plan ? S.plan.items : []; } });
  var DB = null, subscribed = false, SPL = null, DRAG = null, REO = null;   // splitter / bar drag / row reorder in progress
  var MSG_NODATE = 'ใส่วันเริ่ม/จำนวนวัน', MSG_NOSYS = 'ไม่พบระบบนี้', MSG_NOTASK = 'ไม่พบงานนี้ในระบบ', MSG_NOREP = 'ยังไม่มีรายงาน';
  function todayISO() { return new Date().toLocaleDateString('sv-SE'); }

  /* ---------------- state ---------------- */
  function docId() { return DRC.docId('sch', S.pid); }
  function pendKey() { return 'plan-pend:' + S.pid; }
  function foldKey() { return 'plan-fold:' + S.pid; }
  function rowOf() { var id = docId(); return S.rows.filter(function (r) { return r.id === id; })[0] || null; }
  function project() { return S.projects.filter(function (p) { return p.id === S.pid; })[0] || null; }
  /** v1 or v2 items -> v2 items, scheduled (a task with predecessors gets its computed start) */
  /** v1 or v2 items -> v2 items, scheduled. v = the row's v (a v2 row may hold items an old page added: they keep the outline).
   *  A stored cycle is reported ('เชื่อมวนกันไม่ได้') and the items stay as stored, so the page stays usable. */
  function prep(items, v) {
    var m = PLAN.migrate({ v: v, items: Array.isArray(items) ? items : [] }).items, r = PLAN.schedule(m);
    if (r.error) msg(r.error);
    return r.error ? m : r.items;
  }
  function planOf(row) {
    return {
      contractor: row.contractor || '', contractStart: row.contractStart || '', contractFinish: row.contractFinish || '',
      items: prep(clone(row.items || []), row.v)
    };
  }
  function loadRow(row) {
    S.plan = planOf(row);
    S.base = { id: row.id, updatedAt: row.updatedAt || '', exists: true };
  }
  function openPlan() {
    clearTimeout(S.timer);
    S.conflict = null; S.dirty = false; S.sel = []; S.anchor = null; S.pending = null; hideToast();
    S.fold = {}; (lsGet(foldKey()) || []).forEach(function (id) { S.fold[id] = true; });
    if (!S.pid || !S.loaded) { S.plan = null; S.base = null; return; }
    var row = rowOf();
    if (row) loadRow(row);
    else { S.plan = { contractor: '', contractStart: '', contractFinish: '', items: [] }; S.base = { id: docId(), updatedAt: '', exists: false }; }
    var p = lsGet(pendKey());                           // edits not yet on the server (offline / tab closed)
    if (p && p.plan) { S.plan = p.plan; S.plan.items = prep(S.plan.items, 2); S.base = p.base || S.base; S.dirty = true; queueSave(); }
  }
  function newerOther(srv) {
    if (!srv || S.ourRevs[srv.rev]) return false;
    if (!S.base.exists || srv.id !== S.base.id) return true;
    return String(srv.updatedAt || '') > String(S.base.updatedAt || '');
  }
  function edited() {
    hideToast(); dropPending();
    S.dirty = true; S.editSeq++;
    lsSet(pendKey(), { plan: S.plan, base: S.base });
    queueSave();
    paintStatus();
    paintLive();
  }
  function queueSave() {
    clearTimeout(S.timer);
    if (S.conflict) return;
    S.timer = setTimeout(function () { savePlan(false); }, DEBOUNCE_MS);
  }
  function savePlan(force) {
    if (S.saving) { S.saveAgain = { force: force || !!(S.saveAgain && S.saveAgain.force) }; return S.saving; }
    S.saving = doSave(force).then(function (ok) {
      S.saving = null;
      var again = S.saveAgain; S.saveAgain = null;
      if (again) return savePlan(again.force);
      return ok;
    }, function () { S.saving = null; return false; });
    return S.saving;
  }
  async function doSave(force) {
    if (!S.plan || !S.base) return false;
    if (!S.loaded) { msg(XWAIT); return false; }
    if (S.conflict && !force) { paintConflict(); return false; }
    clearTimeout(S.timer);
    var p = S.plan, b = S.base, seq = S.editSeq, key = pendKey(), ref = DB.collection(COL).doc(b.id);
    paintStatus('กำลังบันทึก…');
    var srv = null;
    try { var g = await ref.get(); srv = g.exists ? Object.assign({ id: b.id }, g.data()) : null; }
    catch (e) { failed(e); return false; }
    if (!force && newerOther(srv)) {
      if (S.base !== b) return false;
      S.conflict = { row: srv };
      paintConflict(); paintStatus();
      return false;
    }
    var r = rev();
    S.ourRevs[r] = 1;
    var body = {};
    if (srv) Object.keys(srv).forEach(function (k) { if (k !== 'id' && k !== 'updatedAt') body[k] = srv[k]; });   // set() replaces the row: keep fields we do not know
    Object.assign(body, {
      type: 'sched', projectId: S.pid, contractor: p.contractor || '', contractStart: p.contractStart || '', contractFinish: p.contractFinish || '',
      v: 2, items: PLAN.normalize(p.items), rev: r, updatedBy: S.me.email   // normalize: a summary's own fields are cleared on save
    });
    try { await ref.set(body); } catch (e) { failed(e); return false; }
    var after = null;
    try { var g2 = await ref.get(); if (g2.exists) after = Object.assign({ id: b.id }, g2.data()); } catch (e) { /* the next poll fills updatedAt */ }
    var row = after || Object.assign({ id: b.id, updatedAt: b.updatedAt }, body);
    if (row.rev === r) upsertLocal(row);
    if (S.base !== b) return true;                       // another project was opened meanwhile
    b.exists = true;
    if (after && after.rev === r) b.updatedAt = after.updatedAt;   // someone wrote in between: keep the old base -> conflict next time
    if (S.editSeq === seq) { S.dirty = false; lsSet(key, null); } else queueSave();
    paintStatus();
    return true;
  }
  function upsertLocal(row) {
    var i = S.rows.findIndex(function (r) { return r.id === row.id; });
    if (i >= 0) S.rows[i] = row; else S.rows.push(row);
    S.bver++;
  }
  function failed(e) {
    var c = e && e.code;
    paintStatus();
    if (c === 'OFFLINE') msg('ออฟไลน์ — ยังไม่ได้บันทึก (ค่าที่กรอกยังอยู่ในเครื่อง จะลองใหม่อัตโนมัติ)');
    else if (c === 'AUTH') msg('การเข้าสู่ระบบหมดอายุ — เข้าสู่ระบบอีกครั้งแล้วจะบันทึกต่อ');
    else msg('บันทึกไม่สำเร็จ: ' + ((e && e.message) || ''));
  }
  var leaving = false;
  window.addEventListener('pageshow', function (e) { if (e.persisted) leaving = false; });   // back from the browser cache
  /** Leave the page (หน้าแรก): pending edits are saved first; if that fails, stay and say so. */
  async function leaveTo(href) {
    if (S.dirty || S.saving) {
      await flush();
      if (S.dirty || S.saving) { msg('บันทึกไม่สำเร็จ — ยังไม่ออกจากหน้า'); return; }
    }
    leaving = true;
    location.href = href;
  }
  async function flush() {
    clearTimeout(S.timer);
    if (S.dirty && !S.conflict) await savePlan(false);
    else if (S.saving) await S.saving;
  }

  /* ---------------- snapshots ---------------- */
  function onRows(docs) {
    S.rows = docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
    S.bver++;
    var first = !S.loaded;
    S.loaded = true;
    var reloaded = false;
    if (first) { openPlan(); reloaded = true; }
    else if (S.plan && S.base) reloaded = checkServerCopy();
    refresh(reloaded);
  }
  function checkServerCopy() {
    var srv = rowOf();
    if (!srv) return false;
    if (S.ourRevs[srv.rev]) {
      if (srv.id === S.base.id && String(srv.updatedAt || '') > String(S.base.updatedAt || '')) { S.base.updatedAt = srv.updatedAt; S.base.exists = true; }
      return false;
    }
    if (!newerOther(srv) || S.conflict) return false;
    if (!S.dirty && !S.saving) { loadRow(srv); S.pending = null; hideToast(); msg('แผนนี้ถูกแก้จากเครื่องอื่น — โหลดฉบับล่าสุดแล้ว', true); return true; }
    S.conflict = { row: srv }; clearTimeout(S.timer);
    return false;
  }
  function typing() {
    var a = document.activeElement;
    return !!(a && a.closest && a.closest('#panel') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !a.readOnly);
  }
  /** Typing in a field: replacing it would close the iPad keyboard, so only the status parts are painted now. */
  function refresh(force) {
    if (SPL || DRAG || REO || (!force && typing())) { S.stale = true; renderHeader(); paintConflict(); paintStatus(); if (!SPL && !DRAG && !REO) paintLive(); return; }
    S.stale = false; render();
  }
  function subscribe() {
    if (subscribed) return;
    subscribed = true;
    DB.collection('projects').onSnapshot(function (snap) {
      var picked = false;
      S.projects = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); }).sort(function (a, b) { return thSort(a.name || '', b.name || ''); });
      S.projLoaded = true;
      if (!S.pid) {
        var want = lsGet('mep-curproj');
        var id = want && (want.id || want);
        if (S.projects.some(function (p) { return p.id === id; })) { S.pid = id; if (S.loaded) { openPlan(); picked = true; } }
      }
      refresh(picked);
    }, function () {});
    DB.collection('x_daily').onSnapshot(function (snap) {
      S.daily = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
      S.dailyLoaded = true; S.dailyErr = false; S.bver++;
      refresh(false);
    }, function () { S.dailyErr = true; msg(MSG_DAILY_ERR); });
    DB.collection(COL).onSnapshot(function (snap) { onRows(snap.docs); }, function (e) { msg('โหลดข้อมูลไม่สำเร็จ: ' + ((e && e.message) || '')); });
  }

  /* ---------------- render ---------------- */
  function itemAt(id) { return S.plan ? S.plan.items.filter(function (i) { return i.id === id; })[0] || null : null; }
  function render() {
    renderHeader();
    renderPanel();
  }
  function renderHeader() {
    var sel = $('#proj');
    var opts = '<option value="">' + (S.projLoaded ? 'เลือกโปรเจกต์…' : 'กำลังโหลด…') + '</option>' +
      S.projects.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === S.pid ? ' selected' : '') + '>' + esc(p.name || p.id) + '</option>'; }).join('');
    if (sel.innerHTML !== opts) sel.innerHTML = opts;
    sel.value = S.pid;
  }
  function empty(box, t) { box.dataset.k = ''; box.innerHTML = '<p class="empty">' + t + '</p>'; }
  function tb(id, label, extra) { return '<button type="button" class="btn" id="' + id + '"' + (extra || '') + '>' + label + '</button>'; }
  function mi(id, label, extra) { return '<button type="button" class="mi" role="menuitem" id="' + id + '"' + (extra || '') + '>' + label + '</button>'; }
  function skeleton() {
    return '<div class="plhd">' +
        '<label class="f w">Contractor<input id="pl_contractor" autocomplete="off"></label>' +
        '<label class="f">สัญญา เริ่ม<input type="date" id="pl_cstart"></label>' +
        '<span class="dash">–</span>' +
        '<label class="f">สัญญา เสร็จ<input type="date" id="pl_cfinish"></label>' +
        '<span id="pl_status" class="chip cwait"></span><span id="pl_msg" role="status"></span>' +
        '<span id="pl_total"></span>' +
      '</div>' +
      '<div id="pl_conflict"></div>' +
      '<div class="pl-tb" role="toolbar" aria-label="เครื่องมือแผนงาน">' +
        '<button type="button" class="btn pri" id="pl_add" title="เพิ่มงานใต้แถวที่เลือก (Insert)">+ งาน</button>' +
        '<span class="grp">' + tb('pl_outdent', '⇤ เลื่อนออก', ' title="ย้ายแถวที่เลือกออกจากหมวด (Alt+Shift+←)"') +
          tb('pl_indent', 'เลื่อนเข้า ⇥', ' title="ทำให้แถวที่เลือกเป็นงานย่อยของแถวด้านบน (Alt+Shift+→)"') +
          tb('pl_del', 'ลบ', ' title="ลบแถวที่เลือก (Delete)"') + '</span>' +
        '<span class="more"><button type="button" class="btn" id="pl_more" aria-haspopup="menu" aria-expanded="false" aria-controls="pl_more_menu">⋯ เพิ่มเติม</button>' +
          '<span id="pl_more_menu" role="menu" hidden>' +
            mi('pl_up', '▲ ย้ายขึ้น') + mi('pl_down', '▼ ย้ายลง') +
            mi('pl_link', 'เชื่อมงาน', ' title="งานที่เลือกเริ่มต่อจากงานที่เลือกก่อนหน้า"') + mi('pl_unlink', 'ยกเลิกเชื่อม') +
            mi('pl_hl', 'ไฮไลต์') + mi('pl_multi', 'เลือกหลายแถว', ' aria-pressed="false"') +
          '</span></span>' +
        '<button type="button" class="btn chipbtn" id="pl_multi_off" hidden title="ปิดการเลือกหลายแถว">เลือกหลายแถวอยู่ ✕</button>' +
        '<span class="sp"></span>' +
        '<span class="seg">' + tb('pl_zday', 'วัน', ' aria-pressed="false"') + tb('pl_zweek', 'สัปดาห์', ' aria-pressed="false"') + tb('pl_zmonth', 'เดือน', ' aria-pressed="false"') + '</span>' +
        tb('pl_today_btn', 'วันนี้', ' title="เลื่อนไปที่วันนี้"') +
        '<button type="button" class="btn xl" id="pl_export" title="ดาวน์โหลดแผนเป็นไฟล์ Excel">⬇ Excel</button>' +
      '</div>' +
      '<div id="pl_confirm" class="banner" role="alert" hidden><span id="pl_confirm_text"></span>' +
        '<button type="button" class="btn pri" id="pl_confirm_ok">ทำต่อ</button><button type="button" class="btn" id="pl_confirm_cancel">ยกเลิก</button></div>' +
      '<div id="pl_split">' +
        '<div id="pl_grid"><div class="gh" role="row"><div>Item</div><div>Description</div><div>Dur</div><div>Start</div><div>Finish</div><div>ก่อนหน้า</div><div>ระบบ/งาน</div><div>แผน %</div><div>จริง %</div></div>' +
          '<div id="pl_rows"></div><div id="pl_dropline" hidden></div></div>' +
        '<div id="pl_splitter" role="separator" aria-orientation="vertical" aria-label="ปรับความกว้างตาราง"></div>' +
        '<div id="pl_gantt"><div id="pl_chart"><div class="g-head" id="pl_ghead"></div><div id="pl_gbody"></div><div id="pl_today_line" hidden></div></div></div>' +
      '</div>' +
      '<div id="pl_tip" role="status" hidden></div>' +
      '<div id="pl_toast" role="status" hidden><span>ลบแล้ว · </span><button type="button" id="pl_undo">เลิกทำ</button></div>';
  }
  function setVal(sel, v) { var el = $(sel); if (el && el !== document.activeElement && !el.classList.contains('bad') && el.value !== v) el.value = v; }
  function renderPanel() {
    var box = $('#panel');
    if (!S.me) { empty(box, 'กำลังโหลด…'); return; }
    if (!S.pid) { empty(box, 'เลือกโปรเจกต์ก่อน'); return; }
    if (!S.loaded || !S.plan) { empty(box, 'กำลังโหลด…'); return; }
    var fresh = box.dataset.k !== S.pid || !$('#pl_split');
    if (fresh) {
      box.dataset.k = S.pid; box.innerHTML = skeleton();
      bindPanes(); applySplit(); paintZoom();
    }
    var p = S.plan;
    setVal('#pl_contractor', p.contractor); setVal('#pl_cstart', p.contractStart); setVal('#pl_cfinish', p.contractFinish);
    renderRows();
    if (fresh) scrollOpen();
    paintConflict(); paintStatus(); paintMsg(); paintExport(); paintConfirm();
  }
  /** '' / '<system>' / '<system>\u0001<task>' from the project's DR systems and their tasks; a stored link to something missing stays selected */
  function linkOptions(it) {
    var cur = it.system ? it.system + (it.task ? '\u0001' + it.task : '') : '';
    var P = bundle(), seen = {}, o = '<option value="">— ไม่ผูก —</option>';
    function add(v, label) { seen[v] = 1; o += '<option value="' + esc(v) + '"' + (v === cur ? ' selected' : '') + '>' + esc(label) + '</option>'; }
    (P ? P.systems : []).forEach(function (s) {
      add(s, s);
      var cfg = P.cfgs[s];                                 // only tasks some area has (DRC.areaTasksOf): no choice resolves to "ไม่พบงานนี้ในระบบ" at once
      ((cfg && cfg.tasks) || []).filter(function (t) { return (cfg.areas || []).some(function (a) { return DRC.areaTasksOf(cfg, a).indexOf(t) >= 0; }); })
        .forEach(function (t) { add(s + '\u0001' + t, s + ' ▸ ' + t); });
    });
    if (cur && !seen[cur]) add(cur, it.system + (it.task ? ' ▸ ' + it.task : ''));
    return o;
  }
  /** one grid row; values that the scheduler / roll-ups change are filled by paintRows */
  function rowHtml(r, it) {
    var id = esc(r.id), s = r.summary;
    var fold = s ? '<button type="button" class="fold" data-fold="' + id + '" aria-expanded="' + (!S.fold[r.id]) + '" aria-label="' + (S.fold[r.id] ? 'แสดงงานย่อย' : 'ซ่อนงานย่อย') + '">' + (S.fold[r.id] ? '▸' : '▾') + '</button>' : '<span class="nofold"></span>';
    var linked = !s && !!it.system;
    var act = s || linked ? '' : '<input data-f="pct:' + id + '" inputmode="numeric" value="' + esc(it.pct == null ? '' : it.pct) + '" autocomplete="off" aria-label="% จริง"><span class="bh" data-c="gap:' + id + '"></span>';
    return '<div class="r' + (s ? ' summary' : '') + '" data-row="' + id + '" role="row">' +
      '<div class="c no"><span class="hdl" data-handle="' + id + '" title="ลากเพื่อย้ายแถว" aria-hidden="true">≡</span><span data-c="no:' + id + '"></span></div>' +
      '<div class="c d" style="padding-left:' + (r.lvl * 16) + 'px">' + fold +
        '<input data-f="desc:' + id + '" value="' + esc(it.desc) + '" placeholder="' + (s ? 'ชื่อหมวด' : 'รายละเอียดงาน') + '" autocomplete="off" aria-label="Description"></div>' +
      '<div class="c n"><input data-f="dur:' + id + '" inputmode="numeric" autocomplete="off" aria-label="Duration (days)"' + (s ? ' readonly' : '') + '></div>' +
      dateCell('start', id, s) + dateCell('finish', id, s) +
      '<div class="c pr"><input data-f="preds:' + id + '" autocomplete="off" aria-label="งานก่อนหน้า (เช่น 1.2, 1.3+2)"' + (s ? ' readonly' : '') + '></div>' +
      '<div class="c sl"><select data-f="link:' + id + '" aria-label="ผูกกับระบบ/งานใน DR"' + (s ? ' disabled><option value="">—</option>' : '>' + linkOptions(it)) + '</select></div>' +
      '<div class="c pc" data-c="planned:' + id + '"></div>' +
      '<div class="c pc act" data-c="actual:' + id + '">' + act + '</div>' +
      '</div>';
  }
  /** a date cell: the Thai short date as text ('20-พ.ย.-26'), the native date input laid over it (opacity 0) so a tap / click opens the picker */
  function dateCell(name, id, ro) {
    return '<div class="c dt' + (ro ? ' ro' : '') + '"><span class="dtx" data-c="' + name + 'x:' + id + '"></span>' +
      '<input type="date" class="dpk" data-f="' + name + ':' + id + '" aria-label="' + (name === 'start' ? 'Start' : 'Finish') + '"' + (ro ? ' readonly' : '') + '></div>';
  }
  function paintDate(el) {
    if (!el) return;
    var c = el.parentNode; setText(c.querySelector('.dtx'), PLAN.fmtTh(el.value));
    c.classList.toggle('ro', !!el.readOnly); c.classList.toggle('auto', el.classList.contains('auto'));
  }
  /** rows shown: everything except the descendants of collapsed summaries */
  function visibleRows(rows) {
    var out = [], hideBelow = -1;
    rows.forEach(function (r) {
      if (hideBelow >= 0 && r.lvl > hideBelow) return;
      hideBelow = -1;
      out.push(r);
      if (r.summary && S.fold[r.id]) hideBelow = r.lvl;
    });
    return out;
  }
  function renderRows() {
    var box = $('#pl_rows'), gb = $('#pl_gbody'); if (!box || !S.plan) return;
    var a = document.activeElement, keep = a && a.dataset && a.dataset.f && box.contains(a) ? a.dataset.f : null, caret = null;
    if (keep) { try { caret = [a.selectionStart, a.selectionEnd]; } catch (e) {} }
    var v = curView(), vis = visibleRows(v.rows), shown = {};
    vis.forEach(function (r) { shown[r.id] = true; });
    S.sel = S.sel.filter(function (id) { return shown[id]; });   // selection never includes hidden rows (spec call 8)
    if (S.anchor && !shown[S.anchor]) S.anchor = S.sel[S.sel.length - 1] || null;
    box.innerHTML = vis.map(function (r) { return rowHtml(r, itemAt(r.id)); }).join('');
    gb.innerHTML = vis.map(function (r) { return '<div class="g-row' + (r.summary ? ' summary' : '') + '" data-row="' + esc(r.id) + '"></div>'; }).join('');
    paintLive(v);
    paintSel();
    if (keep) {
      var el = box.querySelector('[data-f="' + keep + '"]');
      if (el) { el.focus({ preventScroll: true }); if (caret && caret[0] != null) { try { el.setSelectionRange(caret[0], caret[1]); } catch (e) {} } }
    }
  }
  function paintStatus(busy) {
    var el = $('#pl_status'); if (!el) return;
    var t, cls;
    if (busy) { t = busy; cls = 'cwait'; }
    else if (S.conflict) { t = 'ยังไม่ได้บันทึก — มีฉบับใหม่กว่าบนระบบ'; cls = 'cbad'; }
    else if (S.dirty) { t = 'มีการแก้ไข — บันทึกอัตโนมัติ'; cls = 'cwait'; }
    else if (!S.base || !S.base.exists) { t = 'ยังไม่บันทึก'; cls = 'cwait'; }
    else { t = 'บันทึกแล้ว'; cls = 'cok'; }
    el.className = 'chip ' + cls; el.textContent = t;
  }
  function paintConflict() {
    var el = $('#pl_conflict'); if (!el) return;
    var c = S.conflict;
    if (!c) { el.innerHTML = ''; el.className = ''; el.removeAttribute('role'); return; }
    var r = c.row, who = r.updatedBy || 'คนอื่น', at = '';
    try { at = r.updatedAt ? new Date(r.updatedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : ''; } catch (e) {}
    el.className = 'banner'; el.setAttribute('role', 'alert');
    el.innerHTML = '<span><b>มีคนบันทึกแผนนี้หลังจากที่คุณเปิด</b> — ' + esc(who) + (at ? ' เวลา ' + esc(at) : '') + '</span>' +
      '<button type="button" class="btn" id="pl_cf_load">โหลดฉบับล่าสุด</button><button type="button" class="btn pri" id="pl_cf_over">บันทึกทับ</button>';
  }
  function msg(t, ok) { S.note = { t: t || '', ok: !!ok }; paintMsg(); }
  function paintMsg() {
    var el = $('#pl_msg'); if (!el) return;
    el.textContent = S.note.t; el.style.color = S.note.ok ? 'var(--ok)' : 'var(--bad)';
  }

  /* ---------------- selection ---------------- */
  function shownIds() { return $$('#pl_rows [data-row]').map(function (e) { return e.dataset.row; }); }
  function select(ids) {
    var vis = shownIds();
    S.sel = (ids || []).filter(function (id, k, a) { return vis.indexOf(id) >= 0 && a.indexOf(id) === k; });
    S.anchor = S.sel[S.sel.length - 1] || null;
    dropPending(); paintSel();
  }
  function paintSel() {
    $$('#pl_split [data-row]').forEach(function (e) { e.classList.toggle('sel', S.sel.indexOf(e.dataset.row) >= 0); });
    paintBars();                                         // the selected task bar carries the resize handles
    paintTools();
  }
  /** click / tap on a row: Shift = range from the anchor, Ctrl/⌘ or the เลือกหลายแถว toggle = add/remove, else this row only.
   *  A click into a cell's field never removes the row from a multi-selection. */
  function onRowClick(id, e, inField) {
    if (e.shiftKey && S.anchor) {
      var vis = shownIds(), i = vis.indexOf(S.anchor), j = vis.indexOf(id);
      if (i >= 0 && j >= 0) { S.sel = vis.slice(Math.min(i, j), Math.max(i, j) + 1); dropPending(); paintSel(); return; }
    }
    var k = S.sel.indexOf(id);
    if (e.ctrlKey || e.metaKey || S.multi) {
      if (k < 0) S.sel.push(id); else if (!inField) S.sel.splice(k, 1);
      S.anchor = id;
    } else if (!(inField && k >= 0 && S.sel.length === 1)) { S.sel = [id]; S.anchor = id; }
    else return;
    dropPending(); paintSel();
  }
  function selInOrder() {
    var set = {}; S.sel.forEach(function (id) { set[id] = true; });
    return S.plan.items.filter(function (it) { return set[it.id]; }).map(function (it) { return it.id; });
  }
  function paintTools() {
    if (!$('#pl_add') || !S.plan) return;
    var n = S.sel.length, items = S.plan.items;
    function dis(id, d) { var b = $('#' + id); if (b) b.disabled = !!d; }
    dis('pl_del', !n); dis('pl_hl', !n); dis('pl_unlink', !n); dis('pl_link', n < 2);
    dis('pl_indent', !n || !!PLAN.indent(items, S.sel).error);
    dis('pl_outdent', !n || !!PLAN.outdent(items, S.sel).error);
    dis('pl_up', n !== 1 || !!PLAN.moveUp(items, S.sel[0]).error);
    dis('pl_down', n !== 1 || !!PLAN.moveDown(items, S.sel[0]).error);
    var m = $('#pl_multi'); m.setAttribute('aria-pressed', String(S.multi)); m.textContent = S.multi ? 'เลือกหลายแถว ✓' : 'เลือกหลายแถว';
    var off = $('#pl_multi_off'); if (off) off.hidden = !S.multi;
  }

  /* ---------------- plan vs actual (from the Daily Report) ---------------- */
  /** DR bundle of the open project: rebuilt only when x_daily / x_drcfg / the project changed (S.bver), never per keystroke */
  var BC = { ver: -1, pid: null, P: null };
  function bundle() {
    if (BC.ver !== S.bver || BC.pid !== S.pid) { BC = { ver: S.bver, pid: S.pid, P: DASH.bundle({ x_daily: S.daily, x_drcfg: S.rows, x_issues: [], doclog: [] }, S.pid) }; }
    return BC.P;
  }
  function curView() { return PLAN.view(S.plan, bundle(), todayISO()); }
  function actualText(v) {
    var st = v.link && v.link.state;
    if (st === 'nosys') return MSG_NOSYS;
    if (st === 'notask') return MSG_NOTASK;
    if (st === 'noreport') return MSG_NOREP;
    if (v.actual === null || v.actual === undefined) return '–';
    return String(Math.round(v.actual)) + (v.behind ? ' · ช้า ' + v.gap + '%' : '');
  }
  /** a field the user is in, or one left red, keeps what was typed */
  function setIn(row, name, value) {
    var el = row.querySelector('[data-f^="' + name + ':"]'); if (!el) return null;
    value = value == null ? '' : String(value);
    if (el !== document.activeElement && !el.classList.contains('bad') && el.value !== value) el.value = value;
    return el;
  }
  function setText(el, t) { if (el && el.textContent !== t) el.textContent = t; }
  /** every computed value of the shown rows (numbers, scheduled dates, roll-ups, plan / actual, behind) + #pl_total + the chart header */
  function paintLive(v) {
    if (!$('#pl_rows') || !S.plan) return;
    v = v || curView();
    var ready = S.dailyLoaded, by = {};
    v.rows.forEach(function (r) { by[r.id] = r; });
    $$('#pl_rows [data-row]').forEach(function (tr) {
      var r = by[tr.dataset.row], it = itemAt(tr.dataset.row); if (!r || !it) return;
      setText(tr.querySelector('[data-c^="no:"]'), r.no || '');
      if (r.summary) {
        setIn(tr, 'dur', r.dur); paintDate(setIn(tr, 'start', r.start)); paintDate(setIn(tr, 'finish', r.finish)); setIn(tr, 'preds', '');
      } else {
        setIn(tr, 'dur', it.dur); paintDate(setIn(tr, 'finish', PLAN.finishOf(it) || '')); setIn(tr, 'preds', r.predText);
        var st = setIn(tr, 'start', ISO.test(it.start || '') ? it.start : '');
        var auto = r.preds.some(function (p) { return p.usable; });   // G6: computed from the predecessors, not typed
        if (st) { st.readOnly = auto; st.classList.toggle('auto', auto); st.title = auto ? 'คำนวณจากงานก่อนหน้า' : ''; paintDate(st); }
      }
      var pl = tr.querySelector('[data-c^="planned:"]'), ac = tr.querySelector('[data-c^="actual:"]'), gp = tr.querySelector('.bh');
      var nd = !r.summary && !r.dated;                       // an undated task says what is missing
      setText(pl, nd ? MSG_NODATE : r.planned === null ? '' : String(Math.round(r.planned)));
      if (pl) pl.classList.toggle('nodate', nd);
      var behind = !!(ready && r.behind);
      tr.classList.toggle('behind', behind); tr.classList.toggle('hl', !!r.hl);
      if (gp) setText(gp, behind ? ' · ช้า ' + r.gap + '%' : '');
      else if (ac) {
        var t = !ready && r.link ? 'กำลังโหลด…' : (ready || !r.link ? actualText(r) : '');
        if (r.summary && !ready) t = '';
        setText(ac, t);
      }
    });
    $$('#pl_gbody [data-row]').forEach(function (g) {
      var r = by[g.dataset.row]; if (!r) return;
      g.classList.toggle('behind', !!(ready && r.behind)); g.classList.toggle('hl', !!r.hl);
    });
    var tot = $('#pl_total');
    if (tot) {
      var t = v.total, s = '';
      if (ready && t && t.planned !== null) s = 'แผน ' + Math.round(t.planned) + '% · จริง ' + (t.actual === null ? '–' : Math.round(t.actual) + '%') + (t.behind ? ' (ช้า ' + t.gap + '%)' : '');
      setText(tot, s);
    }
    paintChart(v);
  }
  function zoomPx() { return ZOOM[S.zoom] || ZOOM.week; }
  /** Gantt pane: width of the timeline (span days x px/day, at least the pane), the month header, bars, arrows, today line */
  function paintChart(v) {
    var ch = $('#pl_chart'), hd = $('#pl_ghead'), pane = $('#pl_gantt'); if (!ch || !hd) return;
    var months = PLAN.months(v.span), px = zoomPx(), n = v.span ? PLAN.daysBetween(v.span.from, v.span.to) + 1 : 0;
    var W = Math.max(n * px, pane.clientWidth || 0), key = (v.span ? v.span.from + '|' + v.span.to : '') + '|' + px;
    S.view = v;
    ch.style.width = W + 'px';
    if (hd.dataset.k !== key) {
      hd.dataset.k = key;
      hd.innerHTML = months.map(function (mo) { return '<div class="g-month" style="left:' + mo.from * px + 'px;width:' + (mo.to - mo.from + 1) * px + 'px">' + esc(mo.label) + '</div>'; }).join('') + dayTicks(v.span, n, px);
    }
    paintBars();
  }
  /** second header row: the day of month for every day (zoom วัน), for every Monday (สัปดาห์); nothing at เดือน */
  function dayTicks(sp, n, px) {
    if (!sp || px < 6) return '';
    var out = '', step = px >= 20 ? 1 : 7, d0 = new Date(sp.from + 'T00:00:00Z');
    for (var i = 0; i < n; i++) {
      var d = new Date(d0.getTime() + i * 864e5), wd = d.getUTCDay();
      if (step === 7 && wd !== 1) continue;
      out += '<div class="g-day' + (step === 1 && (wd === 0 || wd === 6) ? ' we' : '') + '" style="left:' + i * px + 'px;width:' + step * px + 'px">' + d.getUTCDate() + '</div>';
    }
    return out;
  }
  /** x (px from the chart's left edge) of the start of day iso */
  function xOf(iso, sp) { return PLAN.daysBetween(sp.from, iso) * zoomPx(); }
  function box(l, w) { return 'left:' + (+l.toFixed(2)) + 'px;width:' + (+w.toFixed(2)) + 'px'; }
  /** the bars of one row: plan bar (.g-bar, a task) or summary bar (.g-sum), actual bar (.g-act); handles in the selected task bar */
  function barHtml(r, sp, px, ready, today) {
    var id = esc(r.id), h = '';
    if (r.summary) {
      if (r.start && r.finish) h += '<div class="g-sum" data-id="' + id + '" style="' + box(xOf(r.start, sp), (PLAN.daysBetween(r.start, r.finish) + 1) * px) + '"></div>';
      return h;
    }
    if (r.start && r.dur >= 1) {
      var w = r.dur * px, sel = S.sel.indexOf(r.id) >= 0;
      h += '<div class="g-bar' + (ready && r.behind ? ' behind' : '') + (w < 36 ? ' narrow' : '') + '" data-id="' + id + '" style="' + box(xOf(r.start, sp), w) + '">' +
        (sel ? '<span class="g-h-start"></span><span class="g-h-end"></span>' : '') + '</div>';
    }
    if (r.actualStart) {
      var a = Math.max(0, xOf(r.actualStart, sp)), e = xOf(r.actualFinish || today, sp) + px;
      if (e > a) h += '<div class="g-act" data-id="' + id + '" style="' + box(a, e - a) + '"></div>';
    }
    return h;
  }
  /** bars of the shown rows (a row is only rewritten when its bars changed), then the arrows and the today line */
  function paintBars() {
    var v = S.view, gb = $('#pl_gbody'); if (!v || !gb) return;
    var sp = v.span, px = zoomPx(), ready = S.dailyLoaded, today = todayISO(), by = {};
    v.rows.forEach(function (r) { by[r.id] = r; });
    $$('#pl_gbody .g-row').forEach(function (g) {
      var r = by[g.dataset.row], h = sp && r ? barHtml(r, sp, px, ready, today) : '';
      if (g._h !== h) { g._h = h; g.innerHTML = h; }
    });
    paintArrows(v, by);
    var tl = $('#pl_today_line'), on = !!(sp && today >= sp.from && today <= sp.to);
    tl.hidden = !on;
    if (on) tl.style.left = (xOf(today, sp) + px / 2) + 'px';
    var tb = $('#pl_today_btn'); if (tb) tb.disabled = !on;
  }
  /** finish-to-start arrows as elbows (pred bar end -> succ bar start), one SVG over the rows. A row hidden under a collapsed summary
   *  is drawn at that summary's bar (spec call 8); links whose predecessor the scheduler ignores (undated) are dashed. */
  function paintArrows(v, by) {
    var gb = $('#pl_gbody'), sp = v.span, px = zoomPx(), svg = $('#pl_arrows');
    if (!svg) {
      gb.insertAdjacentHTML('beforeend', '<svg id="pl_arrows" aria-hidden="true"><defs><marker id="pl_ah" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L8,4 L0,8 z"/></marker></defs><g></g></svg>');
      svg = $('#pl_arrows');
    }
    var rep = {}, idx = {}, k = 0, hideBelow = -1, top = null;
    v.rows.forEach(function (r) {
      if (hideBelow >= 0 && r.lvl > hideBelow) { rep[r.id] = top; return; }
      hideBelow = -1; rep[r.id] = r.id; idx[r.id] = k++;
      if (r.summary && S.fold[r.id]) { hideBelow = r.lvl; top = r.id; }
    });
    var links = {}, order = [];
    if (sp) v.rows.forEach(function (r) {
      r.preds.forEach(function (p) {
        var f = rep[p.id], t = rep[r.id]; if (!f || !t || f === t) return;
        var key = f + '>' + t;
        if (!links[key]) { links[key] = { f: f, t: t, dash: true }; order.push(key); }
        if (p.usable) links[key].dash = false;
      });
    });
    var H = ROW_H / 2, out = order.map(function (key) {
      var L = links[key], F = by[L.f], T = by[L.t];
      var x1 = F.finish ? xOf(F.finish, sp) + px : F.start ? xOf(F.start, sp) : null, x2 = T.start ? xOf(T.start, sp) : null;
      if (x1 === null && x2 === null) return '';
      if (x1 === null) x1 = x2 - 12; if (x2 === null) x2 = x1 + 12;
      var y1 = idx[L.f] * ROW_H + H, y2 = idx[L.t] * ROW_H + H, d;
      if (x2 - x1 >= 12) d = 'M' + r2(x1) + ',' + y1 + ' H' + r2(x1 + 6) + ' V' + y2 + ' H' + r2(x2);
      else {
        var ym = y2 > y1 ? y2 - H : y2 + H;              // turn back along the row boundary next to the successor
        d = 'M' + r2(x1) + ',' + y1 + ' H' + r2(x1 + 6) + ' V' + ym + ' H' + r2(x2 - 8) + ' V' + y2 + ' H' + r2(x2);
      }
      return '<path' + (L.dash ? ' class="dash"' : '') + ' data-from="' + esc(L.f) + '" data-to="' + esc(L.t) + '" d="' + d + '" marker-end="url(#pl_ah)"/>';
    }).join('');
    svg.setAttribute('width', $('#pl_chart').style.width || '0');
    svg.setAttribute('height', String(k * ROW_H));
    var g = svg.querySelector('g'); if (g._h !== out) { g._h = out; g.innerHTML = out; }
  }
  function r2(x) { return Math.round(x * 10) / 10; }

  /* ---------------- zoom / today ---------------- */
  /** px per day 28 / 8 / 2.5; the date at the pane's centre stays at the centre */
  function setZoom(z) {
    if (!Object.prototype.hasOwnProperty.call(ZOOM, z)) return;
    var pane = $('#pl_gantt'), c = pane ? (pane.scrollLeft + pane.clientWidth / 2) / zoomPx() : 0;
    S.zoom = z; lsSet(ZOOM_KEY, z);
    paintZoom();
    if (!pane || !S.plan) return;
    paintChart(S.view || curView());
    pane.scrollLeft = Math.max(0, c * zoomPx() - pane.clientWidth / 2);
  }
  function paintZoom() {
    [['pl_zday', 'day'], ['pl_zweek', 'week'], ['pl_zmonth', 'month']].forEach(function (b) {
      var el = $('#' + b[0]); if (el) el.setAttribute('aria-pressed', String(S.zoom === b[1]));
    });
  }
  /** a plan just opened (page load / project switch): today in view when the span holds it, else the span start */
  function scrollOpen() {
    var pane = $('#pl_gantt'), v = S.view, t = todayISO(); if (!pane || !v || !v.span) return;
    if (t >= v.span.from && t <= v.span.to) scrollToday(); else pane.scrollLeft = 0;
  }
  function scrollToday() {
    var pane = $('#pl_gantt'), v = S.view, t = todayISO(); if (!pane || !v || !v.span) return;
    pane.scrollLeft = Math.max(0, xOf(t, v.span) + zoomPx() / 2 - pane.clientWidth / 2);
  }

  /* ---------------- bar drag (move / start / finish) ---------------- */
  /** Pointer press on a task bar. Touch: only the selected row's bar (elsewhere the finger scrolls: touch-action pan on those bars).
   *  Mouse: any bar; an unselected one is selected and can be dragged in the same gesture. During the drag only the dragged bar moves
   *  (rAF-throttled) and #pl_tip shows the dates; on release PLAN.dragTo + schedule + save, once. Esc / pointercancel restore. */
  function dragStart(e) {
    var el = e.target.closest && e.target.closest('#pl_gbody .g-bar');
    if (!el || DRAG || REO || SPL || !S.plan || e.button > 0) return;
    var id = el.dataset.id, it = itemAt(id), selected = S.sel.indexOf(id) >= 0;
    if (!it || !ISO.test(it.start || '') || !(it.dur >= 1)) return;
    if (e.pointerType === 'touch' && !selected) return;   // a finger on another bar scrolls the pane
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;     // modifier clicks are selection clicks
    e.preventDefault();
    if (!selected) select([id]);
    el = $('#pl_gbody .g-bar[data-id="' + cssq(id) + '"]') || el;   // select() re-painted the bar with its handles
    var h = e.target.classList, mode = h.contains('g-h-start') ? 'start' : h.contains('g-h-end') ? 'finish' : 'move';
    DRAG = {
      id: id, pid: e.pointerId, mode: mode, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY, el: el, live: false, raf: 0, px: zoomPx(),
      touch: e.pointerType === 'touch',
      start: it.start, finish: PLAN.finishOf(it), left: el.style.left, width: el.style.width,
      bx: xOf(it.start, S.view.span), min: minStart(id), s: it.start, f: PLAN.finishOf(it), lim: null
    };
    try { el.setPointerCapture(e.pointerId); } catch (x) {}
  }
  function cssq(s) { return String(s).replace(/["\\]/g, '\\$&'); }
  /** the earliest start a drag can give a linked task (PLAN.earliestStart on the scheduled items), null when unlinked */
  function minStart(id) { return PLAN.earliestStart(S.plan.items, id); }
  function dragMove(e) {
    var D = DRAG; if (!D || e.pointerId !== D.pid) return;
    D.x = e.clientX; D.y = e.clientY;
    if (!D.live) {
      var dx = Math.abs(D.x - D.x0), dy = Math.abs(D.y - D.y0);
      if (D.touch) {                                       // a finger: clearly sideways first (else it is a scroll / a tap); days count from here
        if (dx < TOUCH_MIN || dx <= dy) return;
        D.x0 = D.x;
      } else if (dx < DRAG_MIN) return;
    }
    D.live = true;
    if (e.cancelable) e.preventDefault();
    if (!D.raf) D.raf = requestAnimationFrame(dragFrame);
  }
  /** one frame of the preview: whole days, clamped (finish >= start, a linked task not before its earliest start); only the dragged bar and the tip change */
  function dragFrame() {
    var D = DRAG; if (!D) return;
    D.raf = 0;
    var n = Math.round((D.x - D.x0) / D.px), s = D.start, f = D.finish, lim = null;
    if (D.mode === 'move') { s = PLAN.addDays(D.start, n); f = PLAN.addDays(D.finish, n); }
    else if (D.mode === 'finish') { f = PLAN.addDays(D.finish, n); if (f < s) f = s; }
    else { s = PLAN.addDays(D.start, n); if (s > f) s = f; }
    if (D.mode !== 'finish' && D.min && s < D.min.at) {
      lim = D.min.id;
      if (D.mode === 'move') f = PLAN.addDays(D.min.at, PLAN.daysBetween(s, f));
      s = D.min.at;
    }
    D.s = s; D.f = f; D.lim = lim;
    var px = D.px, l = D.bx + PLAN.daysBetween(D.start, s) * px;
    D.el.style.left = l + 'px'; D.el.style.width = (PLAN.daysBetween(s, f) + 1) * px + 'px';
    var t = $('#pl_tip'), nos = lim ? (S.view.rows.filter(function (x) { return x.id === lim; })[0] || {}).no : '';
    t.textContent = PLAN.fmtTh(s) + ' – ' + PLAN.fmtTh(f) + (lim ? '\n' + MSG_LIMIT + nos : '');
    t.style.left = Math.max(4, D.x + 14) + 'px'; t.style.top = Math.max(4, D.y - 64) + 'px';
    t.hidden = false;
  }
  function dragEnd(e) {
    var D = DRAG; if (!D || (e && e.pointerId !== D.pid)) return;
    if (D.raf) { cancelAnimationFrame(D.raf); D.raf = 0; }
    if (e && e.type === 'pointerup' && D.live) dragFrame();
    DRAG = null; $('#pl_tip').hidden = true;
    if (!e || e.type !== 'pointerup' || !D.live) { dragRestore(D); return; }
    SUPPRESS_CLICK = true; setTimeout(function () { SUPPRESS_CLICK = false; }, 0);
    if (D.s === D.start && D.f === D.finish) { dragRestore(D); return; }
    var row = D.el.closest('.g-row'); if (row) row._h = null;   // the preview's inline left/width must not survive a no-op result
    var r = PLAN.dragTo(S.plan.items, D.id, D.mode, D.s, D.f);
    if (r.error) { dragRestore(D); msg(r.error); return; }
    commit(r.items);
  }
  function dragRestore(D) {
    D.el.style.left = D.left; D.el.style.width = D.width;
    if (S.stale) { S.stale = false; render(); }
  }
  var SUPPRESS_CLICK = false, CANCELLED = null;           // the click that ends a drag (or a drag cancelled by Esc) is not a selection click
  function cancelDrag() {                                 // Esc: restore; the release that follows is swallowed like a drag end
    var pid = DRAG ? DRAG.pid : REO ? REO.pid : null;
    if (DRAG) dragEnd(null); if (REO) reoEnd(null);
    CANCELLED = pid;
  }
  function cancelledUp(e) {
    if (CANCELLED === null || e.pointerId !== CANCELLED) return;
    CANCELLED = null; SUPPRESS_CLICK = true; setTimeout(function () { SUPPRESS_CLICK = false; }, 0);
  }

  /* ---------------- row reorder by the handle (≡) ---------------- */
  /** Drag [data-handle] up / down: a drop line shows the gap; on release PLAN.moveTo(before the row below the gap, lvl of the row above).
   *  Touch: the selected row's handle only (the finger scrolls elsewhere). Dropping at the row's own place changes nothing. */
  function reoStart(e) {
    var h = e.target.closest && e.target.closest('#pl_rows [data-handle]');
    if (!h || DRAG || REO || SPL || !S.plan || e.button > 0) return;
    var id = h.dataset.handle, selected = S.sel.indexOf(id) >= 0, touch = e.pointerType === 'touch';
    if (e.shiftKey || e.ctrlKey || e.metaKey) return;
    if (!touch) { e.preventDefault(); if (!selected || S.sel.length > 1) select([id]); }
    var vis = visibleRows(S.view.rows), k = -1, end;
    vis.forEach(function (r, i) { if (r.id === id) k = i; });
    if (k < 0) return;
    for (end = k + 1; end < vis.length && vis[end].lvl > vis[k].lvl; end++) {}
    REO = { id: id, pid: e.pointerId, x0: e.clientX, y0: e.clientY, y: e.clientY, live: false, raf: 0, vis: vis, k: k, end: end, gap: null, armed: !touch, timer: 0, h: h };
    if (touch) REO.timer = setTimeout(reoArm, HOLD_MS);   // a finger: only a long press arms the reorder, a swipe before that scrolls (touch-action pan-y)
    try { h.setPointerCapture(e.pointerId); } catch (x) {}
  }
  function reoArm() {
    var R = REO; if (!R || R.armed) return;
    R.armed = true; R.timer = 0;
    if (S.sel.length !== 1 || S.sel[0] !== R.id) select([R.id]);
    var row = R.h.closest('[data-row]'); if (row) row.classList.add('reo');
  }
  function reoMove(e) {
    var R = REO; if (!R || e.pointerId !== R.pid) return;
    R.y = e.clientY;
    if (!R.armed) {                                       // moved before the long press: it is a scroll, not a reorder
      if (Math.abs(R.y - R.y0) > HOLD_SLOP || Math.abs(e.clientX - R.x0) > HOLD_SLOP) reoEnd(null);
      return;
    }
    if (!R.live && Math.abs(R.y - R.y0) < DRAG_MIN + 2) return;
    R.live = true;
    if (e.cancelable) e.preventDefault();
    if (!R.raf) R.raf = requestAnimationFrame(reoFrame);
  }
  function reoFrame() {
    var R = REO; if (!R) return;
    R.raf = 0;
    var top = $('#pl_rows').getBoundingClientRect().top, n = R.vis.length;
    R.gap = Math.max(0, Math.min(n, Math.round((R.y - top) / ROW_H)));
    var dl = $('#pl_dropline');
    dl.style.top = ($('#pl_rows').offsetTop + R.gap * ROW_H - 1) + 'px'; dl.hidden = false;   // #pl_rows sits under the sticky header
  }
  function reoEnd(e) {
    var R = REO; if (!R || (e && e.pointerId !== R.pid)) return;
    if (R.raf) { cancelAnimationFrame(R.raf); R.raf = 0; }
    clearTimeout(R.timer);
    if (e && e.type === 'pointerup' && R.live) reoFrame();
    REO = null; $('#pl_dropline').hidden = true;
    var rr = R.h.closest('[data-row]'); if (rr) rr.classList.remove('reo');
    if (!e || e.type !== 'pointerup' || !R.live) { if (S.stale) { S.stale = false; render(); } return; }
    SUPPRESS_CLICK = true; setTimeout(function () { SUPPRESS_CLICK = false; }, 0);
    var g = R.gap;
    if (g === null || (g >= R.k && g <= R.end)) { if (S.stale) { S.stale = false; render(); } return; }   // its own place
    var before = g < R.vis.length ? R.vis[g].id : null, above = R.vis[g - 1];
    var was = clone(S.plan.items), r = PLAN.moveTo(S.plan.items, R.id, before, above ? above.lvl : 0);
    if (refused(r)) return;
    commit(r.items);
    showToast(function () { return clone(was); }, 'ย้ายแล้ว · ');
  }

  /* ---------------- split panes ---------------- */
  /** both panes share the vertical scroll; each scrolls sideways on its own */
  function bindPanes() {
    var g = $('#pl_grid'), c = $('#pl_gantt');
    g.addEventListener('scroll', function () { if (c.scrollTop !== g.scrollTop) c.scrollTop = g.scrollTop; }, { passive: true });
    c.addEventListener('scroll', function () { if (g.scrollTop !== c.scrollTop) g.scrollTop = c.scrollTop; }, { passive: true });
  }
  /** stored fraction (this device), else the default: 55% or enough for Item..ก่อนหน้า, at most 72% */
  function applySplit() {
    var f = +lsGet(SPLIT_KEY), g = $('#pl_grid'), sp = $('#pl_split');
    if (!g || !sp) return;
    if (!(f > 0.1 && f < 0.9)) f = Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, (innerWidth >= WIDE ? gridAll() : gridFirst()) / (sp.clientWidth || 1)));
    g.style.width = (f * 100) + '%';
  }
  function splitMove(e) {
    if (!SPL || e.pointerId !== SPL.id) return;
    e.preventDefault();
    var sw = SPL.split.clientWidth, w = Math.max(160, Math.min(sw - 172, SPL.w0 + e.clientX - SPL.x0));
    SPL.f = w / sw; $('#pl_grid').style.width = (SPL.f * 100) + '%';
  }
  function splitEnd(e) {
    if (!SPL || e.pointerId !== SPL.id) return;
    var f = SPL.f; SPL = null;
    var s = $('#pl_splitter'); if (s) s.classList.remove('on');
    if (f) lsSet(SPLIT_KEY, f);
    if (S.plan) paintChart(curView());
    if (S.stale) { S.stale = false; render(); }
  }

  /* ---------------- export ---------------- */
  function paintExport() {
    var b = $('#pl_export'); if (!b) return;
    b.disabled = S.exporting; b.textContent = S.exporting ? 'กำลังสร้างไฟล์…' : '⬇ Excel';
  }
  async function doExport() {
    if (S.exporting || !S.plan) return;
    if (!S.dailyLoaded) { msg(S.dailyErr ? MSG_DAILY_ERR : MSG_DAILY_WAIT); return; }
    S.exporting = true; paintExport(); msg('');
    try {
      var p = project(), today = todayISO(), name = (p && p.name) || S.pid;
      var model = PLAN.excelModel(curView(), { project: name, contractor: S.plan.contractor || '' }, today);
      await PLANX.download(model, 'แผนงาน-' + name + '-' + today + '.xlsx');
    } catch (e) { msg('สร้างไฟล์ไม่สำเร็จ: ' + ((e && e.message) || '')); }
    S.exporting = false; paintExport();
  }

  /* ---------------- outline operations (toolbar / keyboard) ---------------- */
  /** a PLAN op succeeded: schedule, save, re-render */
  function commit(items) {
    var r = PLAN.schedule(items);
    S.plan.items = r.error ? items : r.items;
    S.pending = null; paintConfirm();
    if (S.note.t) msg('');                         // a refused op left its reason: the next good one clears it
    edited();
    renderRows();
  }
  function refused(r) { if (r && r.error) { msg(r.error); return true; } return false; }
  function opAdd() {
    if (!S.plan) return;
    var order = selInOrder(), it = { id: PLAN.newId(), lvl: 0, desc: '', start: '', dur: null, hl: false, system: '', task: '', pct: '', preds: [] };
    commit(PLAN.insertBelow(S.plan.items, order.length ? order[order.length - 1] : null, it).items);
    select([it.id]);
    var el = $('[data-f="desc:' + it.id + '"]'); if (el) { el.focus(); el.scrollIntoView({ block: 'nearest' }); }
  }
  function opDelete() {
    if (!S.plan || !S.sel.length) return;
    var r = PLAN.remove(S.plan.items, S.sel);
    S.sel = []; S.anchor = null;
    commit(r.items);
    showToast(r.undo, 'ลบแล้ว · ');
  }
  /** the 5 s undo toast: label 'ลบแล้ว · ' (delete) / 'ย้ายแล้ว · ' (handle reorder); undo() returns the items to restore */
  function showToast(undo, label) {
    var t = $('#pl_toast'); if (!t) return;
    t.querySelector('span').textContent = label;
    clearTimeout(S.undo && S.undo.timer);
    S.undo = { fn: undo, timer: setTimeout(hideToast, UNDO_MS) };
    t.hidden = false;
  }
  function hideToast() {
    if (S.undo) clearTimeout(S.undo.timer);
    S.undo = null;
    var t = $('#pl_toast'); if (t) t.hidden = true;
  }
  function opUndo() {
    if (!S.undo || !S.plan) return;
    var items = S.undo.fn();
    hideToast();
    commit(items);
  }
  /** indent (+1) / outdent (-1): rows that would become summaries and lose data are confirmed first (spec call 1) */
  function opShift(dir) {
    if (!S.plan || !S.sel.length) return;
    var ids = S.sel.slice(), r = dir > 0 ? PLAN.indent(S.plan.items, ids) : PLAN.outdent(S.plan.items, ids);
    if (refused(r)) return;
    if (r.converts.length) {
      var nos = PLAN.tree(S.plan.items).nos;
      S.pending = { dir: dir, ids: ids, text: 'งาน ' + r.converts.map(function (id) { return nos[id]; }).join(', ') + ' จะกลายเป็นหมวด — วันที่/การผูก/% ของงานนี้จะหายไป' };
      paintConfirm();
      return;
    }
    applyShift(dir, ids);
  }
  function applyShift(dir, ids) {
    var r = dir > 0 ? PLAN.applyIndent(S.plan.items, ids) : PLAN.applyOutdent(S.plan.items, ids);
    if (refused(r)) { S.pending = null; paintConfirm(); return; }
    commit(r.items);
  }
  function dropPending() { if (S.pending) { S.pending = null; paintConfirm(); } }
  function paintConfirm() {
    var c = $('#pl_confirm'); if (!c) return;
    c.hidden = !S.pending;
    $('#pl_confirm_text').textContent = S.pending ? S.pending.text : '';
  }
  function opMove(dir) {
    if (!S.plan || S.sel.length !== 1) return;
    var r = dir < 0 ? PLAN.moveUp(S.plan.items, S.sel[0]) : PLAN.moveDown(S.plan.items, S.sel[0]);
    if (!refused(r)) commit(r.items);
  }
  function opLink() { if (!S.plan) return; var r = PLAN.link(S.plan.items, S.sel); if (!refused(r)) commit(r.items); }
  function opUnlink() { if (!S.plan || !S.sel.length) return; commit(PLAN.unlink(S.plan.items, S.sel).items); }
  function opHighlight() {
    if (!S.plan || !S.sel.length) return;
    var set = {}; S.sel.forEach(function (id) { set[id] = true; });
    var on = !S.plan.items.filter(function (it) { return set[it.id]; }).every(function (it) { return it.hl; });
    commit(S.plan.items.map(function (it) { return set[it.id] ? Object.assign({}, it, { hl: on }) : it; }));
  }
  function toggleFold(id) {
    if (S.fold[id]) delete S.fold[id]; else S.fold[id] = true;
    var ids = Object.keys(S.fold);
    lsSet(foldKey(), ids.length ? ids : null);
    renderRows();
  }

  /* ---------------- field editing ---------------- */
  function mark(el, bad, text) {
    el.classList.toggle('bad', !!bad);
    if (bad) { el.setAttribute('aria-invalid', 'true'); msg(text); } else el.removeAttribute('aria-invalid');
  }
  function unmark(sel) { var el = $(sel); if (el && el.classList.contains('bad')) mark(el, false); }
  /** a valid edit: clear the red state of the field (and the message it left) and save */
  function ok(el) { if (el.classList.contains('bad')) { mark(el, false); msg(''); } edited(); }
  /** after a date / duration / predecessor edit the whole chain moves (G6) */
  function reschedule() { var r = PLAN.schedule(S.plan.items); if (!r.error) S.plan.items = r.items; }
  function onField(t) {
    var f = t.dataset && t.dataset.f; if (!f || !S.plan || t.readOnly) return;
    var c = f.indexOf(':'), name = f.slice(0, c), id = f.slice(c + 1), it = itemAt(id), v;
    if (!it) return;
    if (name === 'desc') { it.desc = t.value; edited(); return; }
    if (name === 'start') { it.start = t.value || ''; reschedule(); ok(t); return; }   // Start keeps Duration: Finish moves
    if (name === 'dur') {
      v = t.value.trim();
      if (!/^\d+$/.test(v) || +v < 1) { mark(t, true, MSG_DUR); return; }
      it.dur = +v; reschedule(); ok(t); return;
    }
    if (name === 'finish') {
      v = t.value;
      if (!v) { t.value = PLAN.finishOf(it) || ''; return; }   // cleared: the stored Start + Duration stay
      if (!ISO.test(it.start || '')) { mark(t, true, MSG_FIN_NOSTART); return; }
      if (v < it.start) { mark(t, true, MSG_FIN_BEFORE); return; }
      it.dur = PLAN.durFrom(it.start, v);
      unmark('[data-f="dur:' + id + '"]');
      reschedule(); ok(t); return;
    }
    if (name === 'preds') {
      var p = PLAN.parsePreds(t.value, S.plan.items, id);
      if (p.error) { mark(t, true, p.error); return; }
      if (JSON.stringify(p.preds) === JSON.stringify(it.preds || [])) { if (t.classList.contains('bad')) { mark(t, false); msg(''); } return; }   // Enter then blur: once
      it.preds = p.preds; reschedule(); ok(t); return;
    }
    if (name === 'pct') {
      v = t.value.trim();
      if (v !== '' && (!/^\d+$/.test(v) || +v > 100)) { mark(t, true, MSG_PCT); return; }
      it.pct = v === '' ? '' : String(+v); ok(t); return;
    }
    if (name === 'link') {
      var parts = t.value ? t.value.split('\u0001') : ['', ''];
      it.system = parts[0] || ''; it.task = parts[1] || '';
      edited(); renderRows(); return;
    }
  }
  function onHeader(t) {
    var p = S.plan; if (!p) return;
    if (t.id === 'pl_contractor') { p.contractor = t.value; edited(); return; }
    var v = t.value || '', s = t.id === 'pl_cstart' ? v : p.contractStart, fin = t.id === 'pl_cfinish' ? v : p.contractFinish;
    if (s && fin && fin < s) { mark(t, true, MSG_FIN_BEFORE); return; }
    if (t.id === 'pl_cstart') p.contractStart = v; else p.contractFinish = v;
    unmark(t.id === 'pl_cstart' ? '#pl_cfinish' : '#pl_cstart');
    ok(t);
  }

  /* ---------------- events ---------------- */
  document.addEventListener('pointerdown', function (e) {
    var h = e.target.closest && e.target.closest('#pl_splitter');
    if (!h || SPL || e.button > 0) return;
    e.preventDefault();
    SPL = { id: e.pointerId, x0: e.clientX, w0: $('#pl_grid').getBoundingClientRect().width, split: $('#pl_split'), f: 0 };
    h.classList.add('on');
    try { h.setPointerCapture(e.pointerId); } catch (x) {}
  });
  document.addEventListener('pointermove', splitMove);
  document.addEventListener('pointerup', splitEnd);
  document.addEventListener('pointercancel', splitEnd);
  window.addEventListener('blur', function () { if (SPL) splitEnd({ pointerId: SPL.id }); if (DRAG) dragEnd(null); if (REO) reoEnd(null); });
  document.addEventListener('pointerdown', dragStart);
  document.addEventListener('pointerdown', reoStart);
  document.addEventListener('pointermove', dragMove, { passive: false });
  document.addEventListener('pointermove', reoMove, { passive: false });
  ['pointerup', 'pointercancel'].forEach(function (t) { document.addEventListener(t, dragEnd); document.addEventListener(t, reoEnd); });
  document.addEventListener('pointerup', cancelledUp);
  document.addEventListener('touchmove', function (e) {
    if (((DRAG && DRAG.live) || (REO && REO.armed)) && e.cancelable) e.preventDefault();
  }, { passive: false });
  document.addEventListener('pointercancel', function () { CANCELLED = null; });
  document.addEventListener('click', function (e) { if (SUPPRESS_CLICK) { SUPPRESS_CLICK = false; e.stopPropagation(); e.preventDefault(); } }, true);
  function onInput(e) {
    var t = e.target;
    if (t.id === 'pl_contractor' || t.id === 'pl_cstart' || t.id === 'pl_cfinish') { onHeader(t); return; }
    if (t.dataset && t.dataset.f && t.dataset.f.indexOf('link:') !== 0 && t.closest('#pl_rows')) {
      if (e.type === 'input' && t.dataset.f.indexOf('preds:') === 0) return;   // ก่อนหน้า: parsed on Enter / change, not while typing
      onField(t);
      if (t.classList.contains('dpk')) paintDate(t);
    }
  }
  document.addEventListener('input', onInput);
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'proj') { switchProject(t.value); return; }
    if (t.dataset && t.dataset.f && t.dataset.f.indexOf('link:') === 0) { onField(t); return; }
    if (t.id === 'pl_cstart' || t.id === 'pl_cfinish' || (t.dataset && t.dataset.f && /^(start|finish|dur|pct|preds):/.test(t.dataset.f) && t.closest('#pl_rows'))) onInput(e);
  });
  var OPS = {
    pl_add: opAdd, pl_del: opDelete, pl_indent: function () { opShift(1); }, pl_outdent: function () { opShift(-1); },
    pl_up: function () { opMove(-1); }, pl_down: function () { opMove(1); }, pl_link: opLink, pl_unlink: opUnlink, pl_hl: opHighlight,
    pl_export: doExport, pl_undo: opUndo,
    pl_multi: function () { S.multi = !S.multi; paintTools(); },
    pl_multi_off: function () { S.multi = false; paintTools(); },
    pl_more: function () { moreMenu($('#pl_more_menu').hidden); },
    pl_zday: function () { setZoom('day'); }, pl_zweek: function () { setZoom('week'); }, pl_zmonth: function () { setZoom('month'); },
    pl_today_btn: scrollToday,
    pl_confirm_ok: function () { var p = S.pending; if (p) applyShift(p.dir, p.ids); },
    pl_confirm_cancel: function () { S.pending = null; paintConfirm(); }
  };
  /** the "⋯ เพิ่มเติม" menu: less-used outline actions; closes on a choice, an outside click or Esc */
  function moreMenu(open) {
    var m = $('#pl_more_menu'), b = $('#pl_more'); if (!m || !b) return;
    m.hidden = !open; b.setAttribute('aria-expanded', String(!!open));
    if (open) { var f = m.querySelector('button:not([disabled])'); if (f) f.focus(); }
  }
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && $('#pl_more_menu') && !$('#pl_more_menu').hidden) { moreMenu(false); $('#pl_more').focus(); }
  });
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button');
    var menu = $('#pl_more_menu');
    if (menu && !menu.hidden && !(b && b.id === 'pl_more')) moreMenu(false);
    if (b && OPS[b.id]) { OPS[b.id](); return; }
    if (b && b.dataset.fold) { toggleFold(b.dataset.fold); return; }
    if (b && b.id === 'pl_cf_load') {
      var row = S.conflict && S.conflict.row; if (!row) return;
      lsSet(pendKey(), null); S.conflict = null; S.dirty = false; S.pending = null; hideToast(); loadRow(row); render(); msg('โหลดฉบับล่าสุดแล้ว', true); return;
    }
    if (b && b.id === 'pl_cf_over') {
      var c = S.conflict; if (!c) return;
      S.base.id = c.row.id; S.base.updatedAt = c.row.updatedAt || ''; S.base.exists = true; S.conflict = null;
      paintConflict();
      savePlan(true).then(function (okk) { if (okk) msg('บันทึกทับแล้ว ✓', true); });
      return;
    }
    if (b) return;
    var r = e.target.closest && e.target.closest('#pl_split [data-row]');
    PTR = false;
    if (!r) return;
    var dp = e.target.closest('input.dpk');               // desktop: a click anywhere on a date cell opens the picker (touch opens it natively)
    if (dp && !dp.readOnly && e.pointerType !== 'touch' && dp.showPicker) { try { dp.showPicker(); } catch (x) {} }
    onRowClick(r.dataset.row, e, !!e.target.closest('input,select'));
  });
  var PTR = false;                                        // focus coming from a pointer: the click (onRowClick) decides the selection
  document.addEventListener('pointerdown', function (e) { PTR = !!(e.target.closest && e.target.closest('#pl_rows')); }, true);
  document.addEventListener('focusin', function (e) {   // keyboard (Tab) into a row's field selects that row
    if (PTR) return;
    var r = e.target.closest && /^(INPUT|SELECT)$/.test(e.target.tagName) && e.target.closest('#pl_rows [data-row]');
    if (r && S.sel.indexOf(r.dataset.row) < 0 && !S.multi) { S.sel = [r.dataset.row]; S.anchor = r.dataset.row; dropPending(); paintSel(); }
  });
  document.addEventListener('keydown', function (e) {
    PTR = false;
    if (e.key === 'Escape' && (DRAG || REO)) { e.preventDefault(); cancelDrag(); return; }
    if (!S.plan || !$('#pl_split') || e.defaultPrevented) return;
    var a = document.activeElement, inField = !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
    if (a && a.closest && a.closest('#gdbgate,.gdbbar')) return;
    if (e.altKey && e.shiftKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      if (inField && !a.readOnly && !a.disabled) return;    // in an editable field the keys belong to the field (text selection)
      e.preventDefault(); opShift(e.key === 'ArrowRight' ? 1 : -1); return; }
    if (e.key === 'Enter' && a && a.dataset && /^preds:/.test(a.dataset.f || '')) { e.preventDefault(); onField(a); return; }   // ก่อนหน้า commits on Enter / leaving the cell
    if (e.key === 'Enter' && a && a.classList.contains('dpk') && !a.readOnly && a.showPicker) { e.preventDefault(); try { a.showPicker(); } catch (x) {} return; }
    if (e.key === 'Insert' && !e.altKey && !e.ctrlKey && !e.metaKey) { e.preventDefault(); opAdd(); return; }
    if (e.key === 'Delete' && !inField && S.sel.length) { e.preventDefault(); opDelete(); return; }   // in a cell Delete edits the text
  });
  document.addEventListener('focusout', function () {
    if (S.stale) setTimeout(function () { if (S.stale && !typing() && !SPL) { S.stale = false; render(); } }, 0);
  });
  var rsz = 0;
  window.addEventListener('resize', function () { clearTimeout(rsz); rsz = setTimeout(function () { if (S.plan && $('#pl_chart')) { applySplit(); paintChart(curView()); } }, 150); });
  async function switchProject(id) {
    await flush();
    S.pid = id; S.note = { t: '', ok: true };
    var p = project(); lsSet('mep-curproj', id ? { id: id, name: p ? p.name || id : id } : null);
    openPlan(); render();
  }

  /* ---------------- sign-in (same gate as the Daily Report) ---------------- */
  var UI = { gate: null, bar: null, done: new WeakSet() };
  function gBtn(box) { if (!box || UI.done.has(box)) return; UI.done.add(box); try { GDB.renderButton(box); } catch (e) {} }
  function gate(show, text, googleBtn) {
    var g = UI.gate;
    if (!g && show) {
      g = UI.gate = document.createElement('div'); g.id = 'gdbgate';
      g.innerHTML = '<div class="lmcard"><img alt=""><h3>TEPUIA 75</h3><p class="sub">แผนงาน</p><button type="button" class="btn pri" id="gdbsignin">เข้าสู่ระบบด้วย Google</button><div id="gdbgbtn"></div><p class="err" id="gdbmsg"></p><a id="gatehome" href="./" style="display:inline-block;margin-top:10px;min-height:44px;line-height:44px;padding:0 12px;color:inherit;opacity:.8;text-decoration:underline">⌂ กลับหน้าแรก</a></div>';
      var logo = document.querySelector('.brand img'); g.querySelector('img').src = logo ? logo.getAttribute('src') : '';
      document.body.appendChild(g);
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
      b.innerHTML = '<b>เข้าสู่ระบบอีกครั้ง</b><span>การเข้าสู่ระบบหมดอายุ — ค่าที่กรอกยังอยู่ในเครื่อง และจะบันทึกต่อหลังเข้าสู่ระบบ</span><div class="gdbbarbtn"></div>';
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
    var u = GDB.user(), email = await u.id(); if (!email) return;
    var name = '', admin = false;
    try { var pr = await u.profiles([email]); name = (pr[email] && pr[email].name) || ''; } catch (e) {}
    try { admin = await u.can('admin'); } catch (e) {}
    S.me = { email: email, name: name || email, admin: !!admin };
    gate(false); bar(false);
    subscribe();
    render();
    if (S.dirty) queueSave();                            // edits made while signed out
  }
  function boot() {
    var C = window.TEPUIA_CONFIG || {};
    if (!C.execUrl || !C.clientId || !window.GDB) {
      $('#panel').innerHTML = '<p class="empty">หน้านี้ใช้กับระบบ Google ของทีมเท่านั้น — ยังไม่ได้ตั้งค่า (site/config.js)</p>';
      return;
    }
    DB = GDB.db();
    USERMENU.mount($('#who'), {   // name + sign-out: unsent edits are pushed first; else the confirm prompt
      beforeSignOut: async function () { if (S.dirty || S.saving) await flush(); return !(S.dirty || S.saving); },
      afterSignOut: function () { leaving = true; location.reload(); }
    });
    ['#homelink', '#defectlink'].forEach(function (sel) {   // หน้าแรก / Defect: save pending edits first
      $(sel).addEventListener('click', function (e) {
        if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   // new tab / window: this page stays open
        e.preventDefault(); leaveTo(this.getAttribute('href'));
      });
    });
    window.addEventListener('beforeunload', function (e) {   // unsaved edits (autosave waits DEBOUNCE_MS): ask first
      if (leaving || !(S.dirty || S.saving)) return;
      e.preventDefault(); e.returnValue = ''; return '';
    });
    gate(true);
    GDB.onAuth(function (ev) {
      if (ev === 'ok') { signedIn(); return; }
      if (ev === 'expired') { bar(true); return; }
      if (ev === 'denied') {
        subscribed = false; S.me = null; bar(false);
        S.loaded = false; S.projLoaded = false;
        gate(true, 'บัญชีนี้ยังไม่ได้รับอนุญาต — ติดต่อผู้ดูแล', true); render();
      }
    });
    var was = GDB.status();
    GDB.onStatus(function (s) { if (s === 'ok' && was === 'offline' && S.dirty) queueSave(); was = s; });
    GDB.init({ execUrl: C.execUrl, clientId: C.clientId, pollMs: C.pollMs }).then(gdbSignIn, function () {
      gate(true, 'โหลดระบบเข้าสู่ระบบของ Google ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วรีเฟรชหน้านี้');
    });
  }

  window.PL = { _S: S, select: select, view: curView, itemAt: itemAt, linkOptions: linkOptions, render: render, renderRows: renderRows, paintLive: paintLive, paintChart: paintChart, zoomPx: zoomPx,
    _drag: function () { return DRAG; } };
  boot();
})();
