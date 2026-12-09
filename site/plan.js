/* แผนงาน page (plan.html) on the Google backend (GDB, site/gdb.js): one schedule per project.
 * Row: x_drcfg doc DRC.docId('sch', projectId) = {type:'sched', projectId, contractor, contractStart, contractFinish,
 *      items:[{id, kind:'group'|'task', desc, start, dur, hl, system, task, pct}], rev, updatedBy} (+ updatedAt from the backend).
 * Start and Duration are stored, Finish is derived (PLAN.finishOf). Pure logic lives in plan-core.js (PLAN).
 * Save: autosave after DEBOUNCE_MS, get-before-set; a newer row by someone else -> conflict bar (#pl_conflict), never a silent overwrite.
 * DOM contract (Task 5 builds on it): #pl_contractor #pl_cstart #pl_cfinish, #pl_table tr[data-id] with [data-f="desc|start|dur|finish|pct|hl|link:<id>"],
 *      [data-del="<id>"] [data-drag="<id>"], #pl_addgroup #pl_addtask, #pl_status #pl_msg #pl_total, cells td[data-c="<col>:<id>"] for plan/actual.
 */
(function () {
  'use strict';
  var DEBOUNCE_MS = 5000;
  var COL = 'x_drcfg';
  var MSG_FIN_BEFORE = 'วันเสร็จต้องไม่ก่อนวันเริ่ม', MSG_FIN_NOSTART = 'ใส่วันเริ่มก่อน';
  var MSG_DUR = 'จำนวนวันต้องเป็นจำนวนเต็มตั้งแต่ 1', MSG_PCT = '% ต้องเป็นจำนวนเต็ม 0–100';
  var MSG_DAILY_WAIT = 'กำลังโหลดรายงานประจำวัน — ลองอีกครั้งในอีกสักครู่', MSG_DAILY_ERR = 'โหลดรายงานประจำวันไม่สำเร็จ — ลองรีเฟรช';
  var XWAIT = 'ยังโหลดข้อมูลจากระบบไม่เสร็จ — ยังไม่ได้บันทึก รอสักครู่แล้วลองอีกครั้ง';
  var ISO = /^\d{4}-\d\d-\d\d$/;

  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  var thSort = function (a, b) { return String(a).localeCompare(String(b), 'th'); };
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function rev() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function newId() { return 'i' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }

  var S = {
    me: null, projects: [], projLoaded: false, pid: '', rows: [], loaded: false,
    daily: [], dailyLoaded: false, exporting: false,
    plan: null, base: null, dirty: false, editSeq: 0, ourRevs: {}, conflict: null,
    bver: 0, dailyErr: false, saving: null, saveAgain: null, timer: null, note: { t: '', ok: true }, delAsk: ''
  };
  var DB = null, subscribed = false, DRAG = null;
  var MSG_NODATE = 'ใส่วันเริ่ม/จำนวนวัน', MSG_NOSYS = 'ไม่พบระบบนี้', MSG_NOTASK = 'ไม่พบงานนี้ในระบบ', MSG_NOREP = 'ยังไม่มีรายงาน';
  function todayISO() { return new Date().toLocaleDateString('sv-SE'); }

  /* ---------------- state ---------------- */
  function docId() { return DRC.docId('sch', S.pid); }
  function pendKey() { return 'plan-pend:' + S.pid; }
  function rowOf() { var id = docId(); return S.rows.filter(function (r) { return r.id === id; })[0] || null; }
  function project() { return S.projects.filter(function (p) { return p.id === S.pid; })[0] || null; }
  function planOf(row) {
    return {
      contractor: row.contractor || '', contractStart: row.contractStart || '', contractFinish: row.contractFinish || '',
      items: Array.isArray(row.items) ? clone(row.items) : []
    };
  }
  function loadRow(row) {
    S.plan = planOf(row);
    S.base = { id: row.id, updatedAt: row.updatedAt || '', exists: true };
  }
  function openPlan() {
    clearTimeout(S.timer);
    S.conflict = null; S.dirty = false; S.delAsk = '';
    if (!S.pid || !S.loaded) { S.plan = null; S.base = null; return; }
    var row = rowOf();
    if (row) loadRow(row);
    else { S.plan = { contractor: '', contractStart: '', contractFinish: '', items: [] }; S.base = { id: docId(), updatedAt: '', exists: false }; }
    var p = lsGet(pendKey());                           // edits not yet on the server (offline / tab closed)
    if (p && p.plan) { S.plan = p.plan; S.base = p.base || S.base; S.dirty = true; schedule(); }
  }
  function newerOther(srv) {
    if (!srv || S.ourRevs[srv.rev]) return false;
    if (!S.base.exists || srv.id !== S.base.id) return true;
    return String(srv.updatedAt || '') > String(S.base.updatedAt || '');
  }
  function edited() {
    disarmDel();
    S.dirty = true; S.editSeq++;
    lsSet(pendKey(), { plan: S.plan, base: S.base });
    schedule();
    paintStatus();
    paintLive();
  }
  function schedule() {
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
      items: clone(p.items), rev: r, updatedBy: S.me.email
    });
    try { await ref.set(body); } catch (e) { failed(e); return false; }
    var after = null;
    try { var g2 = await ref.get(); if (g2.exists) after = Object.assign({ id: b.id }, g2.data()); } catch (e) { /* the next poll fills updatedAt */ }
    var row = after || Object.assign({ id: b.id, updatedAt: b.updatedAt }, body);
    if (row.rev === r) upsertLocal(row);
    if (S.base !== b) return true;                       // another project was opened meanwhile
    b.exists = true;
    if (after && after.rev === r) b.updatedAt = after.updatedAt;   // someone wrote in between: keep the old base -> conflict next time
    if (S.editSeq === seq) { S.dirty = false; lsSet(key, null); } else schedule();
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
    if (!S.dirty && !S.saving) { loadRow(srv); msg('แผนนี้ถูกแก้จากเครื่องอื่น — โหลดฉบับล่าสุดแล้ว', true); return true; }
    S.conflict = { row: srv }; clearTimeout(S.timer);
    return false;
  }
  function typing() {
    var a = document.activeElement;
    return !!(a && a.closest && a.closest('#panel') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }
  /** Typing in a field: replacing it would close the iPad keyboard, so only the status parts are painted now. */
  function refresh(force) {
    if (DRAG || (!force && typing())) { S.stale = true; renderHeader(); paintConflict(); paintStatus(); if (!DRAG) paintLive(); return; }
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

  /* ---------------- derived (group rows) ---------------- */
  function itemAt(id) { return S.plan.items.filter(function (i) { return i.id === id; })[0] || null; }
  /** {start, finish, dur} of a group: its dated tasks (min start, max finish); nulls when it has none */
  function groupSpan(gi) {
    var items = S.plan.items, s = null, f = null;
    for (var k = gi + 1; k < items.length && items[k].kind !== 'group'; k++) {
      var fin = PLAN.finishOf(items[k]);
      if (!fin) continue;
      if (s === null || items[k].start < s) s = items[k].start;
      if (f === null || fin > f) f = fin;
    }
    return { start: s, finish: f, dur: s && f ? PLAN.durFrom(s, f) : null };
  }

  /* ---------------- render ---------------- */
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
    $('#who').textContent = S.me ? S.me.name + (S.me.admin ? ' · ผู้ดูแล' : '') : '';
  }
  function renderPanel() {
    var box = $('#panel');
    if (!S.me) { box.innerHTML = '<p class="empty">กำลังโหลด…</p>'; return; }
    if (!S.pid) { box.innerHTML = '<p class="empty">เลือกโปรเจกต์ก่อน</p>'; return; }
    if (!S.loaded || !S.plan) { box.innerHTML = '<p class="empty">กำลังโหลด…</p>'; return; }
    var p = S.plan;
    box.innerHTML =
      '<div class="plhd">' +
        '<label class="f w">Contractor<input id="pl_contractor" value="' + esc(p.contractor) + '" autocomplete="off"></label>' +
        '<label class="f">สัญญา เริ่ม<input type="date" id="pl_cstart" value="' + esc(p.contractStart) + '"></label>' +
        '<span class="dash">–</span>' +
        '<label class="f">สัญญา เสร็จ<input type="date" id="pl_cfinish" value="' + esc(p.contractFinish) + '"></label>' +
        '<span id="pl_total"></span>' +
      '</div>' +
      '<div id="pl_conflict"></div>' +
      '<div class="gridwrap"><table id="pl_table"><thead><tr>' +
        '<th>Item</th><th>Description</th><th>Dur</th><th>Start</th><th>Finish</th><th>ระบบ/งาน</th><th>แผน %</th><th>จริง %</th><th>ไฮไลต์</th><th></th>' +
      '</tr></thead><tbody></tbody></table></div>' +
      '<div class="pl-actions"><button type="button" class="btn" id="pl_addgroup">+ หมวด</button><button type="button" class="btn pri" id="pl_addtask">+ งาน</button>' +
      '<button type="button" class="btn" id="pl_export">Export Excel</button>' +
      '<span id="pl_status" class="chip cwait"></span><span id="pl_msg"></span></div>' +
      '<h3>ไทม์ไลน์</h3><div id="pl_tl"></div>';
    renderTable();
    paintConflict(); paintStatus(); paintMsg(); paintExport();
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
  function rowHtml(it, no) {
    var id = esc(it.id);
    var drag = '<button type="button" class="drh" data-drag="' + id + '" aria-label="ลากเพื่อจัดลำดับ" title="ลากเพื่อจัดลำดับ">≡</button> ';
    var del = '<button type="button" class="del" data-del="' + id + '" aria-label="ลบ" title="ลบ">' + (S.delAsk === it.id ? 'ลบ?' : '✕') + '</button>';
    if (it.kind === 'group') {
      return '<tr data-id="' + id + '" class="group"><td class="no">' + esc(no) + '</td>' +
        '<td class="d"><input data-f="desc:' + id + '" value="' + esc(it.desc) + '" placeholder="ชื่อหมวด" autocomplete="off" aria-label="ชื่อหมวด"></td>' +
        '<td class="ro" data-c="dur:' + id + '"></td><td class="ro" data-c="start:' + id + '"></td><td class="ro" data-c="finish:' + id + '"></td>' +
        '<td class="sel"></td><td class="pc" data-c="planned:' + id + '"></td><td class="pc act" data-c="actual:' + id + '"></td><td></td>' +
        '<td class="act2">' + drag + del + '</td></tr>';
    }
    var fin = PLAN.finishOf(it) || '';
    var linked = !!it.system;
    return '<tr data-id="' + id + '" class="task' + (it.hl ? ' hl' : '') + '"><td class="no">' + esc(no) + '</td>' +
      '<td class="d"><input data-f="desc:' + id + '" value="' + esc(it.desc) + '" placeholder="รายละเอียดงาน" autocomplete="off" aria-label="Description"></td>' +
      '<td class="n"><input data-f="dur:' + id + '" inputmode="numeric" value="' + esc(it.dur == null ? '' : it.dur) + '" autocomplete="off" aria-label="Duration (days)"></td>' +
      '<td class="dt"><input type="date" data-f="start:' + id + '" value="' + esc(ISO.test(it.start || '') ? it.start : '') + '" aria-label="Start"></td>' +
      '<td class="dt"><input type="date" data-f="finish:' + id + '" value="' + esc(fin) + '" aria-label="Finish"></td>' +
      '<td class="sel"><select data-f="link:' + id + '" aria-label="ผูกกับระบบ/งานใน DR">' + linkOptions(it) + '</select></td>' +
      '<td class="pc" data-c="planned:' + id + '"></td>' +
      '<td class="pct pc act" data-c="actual:' + id + '">' + (linked ? '' : '<input data-f="pct:' + id + '" inputmode="numeric" value="' + esc(it.pct == null ? '' : it.pct) + '" autocomplete="off" aria-label="% จริง"><span class="bh" data-c="gap:' + id + '"></span>') + '</td>' +
      '<td class="hlc"><label class="hlb"><input type="checkbox" data-f="hl:' + id + '"' + (it.hl ? ' checked' : '') + ' aria-label="ไฮไลต์แถว"></label></td>' +
      '<td class="act2">' + drag + del + '</td></tr>';
  }
  function renderTable() {
    var tb = $('#pl_table tbody'); if (!tb || !S.plan) return;
    var nums = {}; PLAN.number(S.plan.items).forEach(function (n) { nums[n.id] = n.no; });
    tb.innerHTML = S.plan.items.map(function (it) { return rowHtml(it, nums[it.id]); }).join('');
    paintGroups();
    paintLive();
  }
  /** group rows: Start / Finish / Dur derived from their dated tasks (read-only) */
  function paintGroups() {
    S.plan.items.forEach(function (it, gi) {
      if (it.kind !== 'group') return;
      var sp = groupSpan(gi), id = it.id;
      [['dur', sp.dur == null ? '' : String(sp.dur)], ['start', PLAN.fmtTh(sp.start)], ['finish', PLAN.fmtTh(sp.finish)]].forEach(function (c) {
        var td = document.querySelector('#pl_table td[data-c="' + c[0] + ':' + id + '"]');
        if (td && td.textContent !== c[1]) td.textContent = c[1];
      });
    });
  }
  function paintNumbers() {
    var nums = {}; PLAN.number(S.plan.items).forEach(function (n) { nums[n.id] = n.no; });
    [].forEach.call(document.querySelectorAll('#pl_table tbody tr'), function (tr) { var td = tr.querySelector('td.no'); if (td) td.textContent = nums[tr.dataset.id] || ''; });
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

  /* ---------------- plan vs actual (from the Daily Report) ---------------- */
  var tlTimer = 0;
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
  function paintLive() {
    var tb = $('#pl_table'); if (!tb || !S.plan) return;
    var v = curView(), ready = S.dailyLoaded, by = {};
    v.rows.forEach(function (r) { by[r.id] = r; });
    [].forEach.call(tb.querySelectorAll('tbody tr'), function (tr) {
      var r = by[tr.dataset.id]; if (!r) return;
      var pl = tr.querySelector('[data-c^="planned:"]'), ac = tr.querySelector('[data-c^="actual:"]'), gp = tr.querySelector('.bh');
      var nd = r.kind === 'task' && !r.dated;                 // spec call 2: an undated task says what is missing
      var pt = nd ? MSG_NODATE : r.planned === null ? '' : String(Math.round(r.planned));
      if (pl && pl.textContent !== pt) pl.textContent = pt;
      if (pl) pl.classList.toggle('nodate', nd);
      var behind = ready && r.behind;
      tr.classList.toggle('behind', !!behind);
      if (gp) { var g = behind ? ' · ช้า ' + r.gap + '%' : ''; if (gp.textContent !== g) gp.textContent = g; }
      else if (ac) {
        var t = !ready && r.link ? 'กำลังโหลด…' : (ready || !r.link ? actualText(r) : '');
        if (r.kind === 'group' && !ready) t = '';
        if (ac.textContent !== t) ac.textContent = t;
      }
    });
    var tot = $('#pl_total');
    if (tot) {
      var t = v.total, s = '';
      if (ready && t && t.planned !== null) s = 'แผน ' + Math.round(t.planned) + '% · จริง ' + (t.actual === null ? '–' : Math.round(t.actual) + '%') + (t.behind ? ' (ช้า ' + t.gap + '%)' : '');
      if (tot.textContent !== s) tot.textContent = s;
    }
    paintTimeline(v);
  }
  function paintTimeline(v) {
    var box = $('#pl_tl'); if (!box) return;
    v = v || curView();
    var m = PLAN.excelModel(v, { project: '', contractor: '' }, todayISO()), n = m.days.length;
    if (!v.span || !n) { if (box.dataset.k !== 'empty') { box.dataset.k = 'empty'; box.innerHTML = '<p class="empty">ยังไม่มีวันที่</p>'; } return; }
    var LW = 190, avail = Math.max(300, ($('#panel').clientWidth || 900) - 4 - LW), px = Math.max(6, Math.floor(avail / n)), W = n * px;
    var from = v.span.from, ready = S.dailyLoaded, today = todayISO();
    var idx = function (d) { return PLAN.daysBetween(from, d); };
    var h = '<div class="tl-in" style="width:' + (LW + W) + 'px"><div class="tl-head"><div class="tl-lab"></div><div class="tl-months" style="width:' + W + 'px">' +
      m.months.map(function (mo) { return '<div class="tl-month" style="left:' + mo.from * px + 'px;width:' + (mo.to - mo.from + 1) * px + 'px">' + esc(mo.label) + '</div>'; }).join('') + '</div></div>';
    function row(id, label, cls, s, f, act) {
      var bars = '';
      if (s && f) bars += '<div class="tl-plan ' + cls + '" data-id="' + esc(id) + '" style="left:' + idx(s) * px + 'px;width:' + (idx(f) - idx(s) + 1) * px + 'px"></div>';
      if (act && act.s) {
        var e = act.f || today; if (e > v.span.to) e = v.span.to; if (e < act.s) e = act.s;
        bars += '<div class="tl-actual" data-id="' + esc(id) + '" style="left:' + idx(act.s) * px + 'px;width:' + (idx(e) - idx(act.s) + 1) * px + 'px"></div>';
      }
      return '<div class="tl-row' + (cls === 'g' ? ' tl-grp' : '') + '" data-id="' + esc(id) + '"><div class="tl-lab" title="' + esc(label) + '">' + esc(label) + '</div><div class="tl-track" style="width:' + W + 'px">' + bars + '</div></div>';
    }
    if (v.contract) h += row('contract', 'สัญญา', 'c', v.contract.start, v.contract.finish, null);
    v.rows.forEach(function (r) {
      h += row(r.id, (r.no ? r.no + ' ' : '') + (r.desc || ''), r.kind === 'group' ? 'g' : 't', r.start, r.finish,
        ready && r.kind === 'task' && r.actualStart ? { s: r.actualStart, f: r.actualFinish } : null);
    });
    if (m.todayIdx !== null && m.todayIdx !== undefined) h += '<div id="pl_today" style="left:' + (LW + m.todayIdx * px + Math.floor(px / 2) - 1) + 'px"></div>';
    h += '</div>';
    var sl = box.scrollLeft;
    box.dataset.k = 'tl'; box.innerHTML = h; box.scrollLeft = sl;
  }
  window.addEventListener('resize', function () { clearTimeout(tlTimer); tlTimer = setTimeout(function () { if (S.plan) paintTimeline(); }, 150); });

  /* ---------------- export ---------------- */
  function paintExport() {
    var b = $('#pl_export'); if (!b) return;
    b.disabled = S.exporting; b.textContent = S.exporting ? 'กำลังสร้างไฟล์…' : 'Export Excel';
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

  /* ---------------- editing ---------------- */
  function mark(el, bad, text) {
    el.classList.toggle('bad', !!bad);
    if (bad) { el.setAttribute('aria-invalid', 'true'); msg(text); } else el.removeAttribute('aria-invalid');
  }
  function setFinishInput(it) {
    var el = document.querySelector('[data-f="finish:' + it.id + '"]'); if (!el) return;
    el.value = PLAN.finishOf(it) || ''; el.classList.remove('bad'); el.removeAttribute('aria-invalid');
  }
  /** a valid edit: clear the red state of the field (and the message it left) and save */
  function ok(el) { if (el.classList.contains('bad')) { mark(el, false); msg(''); } edited(); }
  function onField(t) {
    var f = t.dataset && t.dataset.f; if (!f || !S.plan) return;
    var c = f.indexOf(':'), name = f.slice(0, c), it = itemAt(f.slice(c + 1)), v;
    if (!it) return;
    if (name === 'desc') { it.desc = t.value; edited(); return; }
    if (name === 'start') {
      it.start = t.value || '';
      setFinishInput(it);                                 // Start keeps Duration: Finish moves
      ok(t); paintGroups(); return;
    }
    if (name === 'dur') {
      v = t.value.trim();
      if (!/^\d+$/.test(v) || +v < 1) { mark(t, true, MSG_DUR); return; }
      it.dur = +v; setFinishInput(it); ok(t); paintGroups(); return;
    }
    if (name === 'finish') {
      v = t.value;
      if (!v) { setFinishInput(it); return; }              // cleared: the stored Start + Duration stay
      if (!ISO.test(it.start || '')) { mark(t, true, MSG_FIN_NOSTART); return; }
      if (v < it.start) { mark(t, true, MSG_FIN_BEFORE); return; }
      it.dur = PLAN.durFrom(it.start, v);
      var d = document.querySelector('[data-f="dur:' + it.id + '"]'); if (d) { d.value = it.dur; d.classList.remove('bad'); d.removeAttribute('aria-invalid'); }
      ok(t); paintGroups(); return;
    }
    if (name === 'pct') {
      v = t.value.trim();
      if (v !== '' && (!/^\d+$/.test(v) || +v > 100)) { mark(t, true, MSG_PCT); return; }
      it.pct = v === '' ? '' : String(+v); ok(t); return;
    }
    if (name === 'hl') {
      it.hl = !!t.checked;
      var tr = t.closest('tr'); if (tr) tr.classList.toggle('hl', it.hl);
      edited(); return;
    }
    if (name === 'link') {
      var parts = t.value ? t.value.split('\u0001') : ['', ''];
      it.system = parts[0] || ''; it.task = parts[1] || '';
      edited(); renderTable(); return;
    }
  }
  function onHeader(t) {
    var p = S.plan; if (!p) return;
    if (t.id === 'pl_contractor') { p.contractor = t.value; edited(); return; }
    var v = t.value || '', s = t.id === 'pl_cstart' ? v : p.contractStart, fin = t.id === 'pl_cfinish' ? v : p.contractFinish;
    if (s && fin && fin < s) { mark(t, true, MSG_FIN_BEFORE); return; }
    if (t.id === 'pl_cstart') p.contractStart = v; else p.contractFinish = v;
    var o = $(t.id === 'pl_cstart' ? '#pl_cfinish' : '#pl_cstart'); if (o && o.classList.contains('bad')) { mark(o, false); }
    ok(t);
  }
  function addItem(kind) {
    if (!S.plan) return;
    var it = { id: newId(), kind: kind, desc: '', start: '', dur: null, hl: false, system: '', task: '', pct: '' };
    S.plan.items.push(it);
    edited(); renderTable();
    var el = document.querySelector('[data-f="desc:' + it.id + '"]'); if (el) el.focus();
  }
  /** the group "ลบ?" confirmation lasts for the next press of the same button only: any other click or edit cancels it */
  function disarmDel() {
    if (!S.delAsk) return;
    var b = document.querySelector('[data-del="' + S.delAsk + '"]');
    S.delAsk = '';
    if (b) b.textContent = '✕';
  }
  function delItem(id) {
    var items = S.plan.items, i = items.findIndex(function (x) { return x.id === id; });
    if (i < 0) return;
    var n = 1;
    if (items[i].kind === 'group') { while (i + n < items.length && items[i + n].kind !== 'group') n++; }
    if (n > 1 && S.delAsk !== id) { S.delAsk = id; renderTable(); return; }   // a group with tasks: press again to delete them all
    S.delAsk = '';
    items.splice(i, n);
    edited(); renderTable();
  }

  /* ---------------- drag to reorder ---------------- */
  /** the dragged row and, for a group, the tasks that follow it */
  function blockOf(tr) {
    var b = [tr];
    if (tr.classList.contains('group')) { var n = tr.nextElementSibling; while (n && !n.classList.contains('group')) { b.push(n); n = n.nextElementSibling; } }
    return b;
  }
  function placeBlock(block, before) {
    var tb = block[0].parentNode, rows = [].slice.call(tb.children), i = rows.indexOf(block[0]), n = block.length, j = before ? rows.indexOf(before) : rows.length, k;
    if (j > i + n - 1) { for (k = i + n; k < j; k++) tb.insertBefore(rows[k], block[0]); }
    else if (j < i) { var after = block[n - 1].nextSibling; for (k = j; k < i; k++) tb.insertBefore(rows[k], after); }
  }
  function dragEnd(e) {
    if (!DRAG || e.pointerId !== DRAG.id) return;
    var tr = DRAG.tr; DRAG = null;
    tr.classList.remove('drag');
    if (S.plan && tr.parentNode) {
      var order = [].map.call(tr.parentNode.children, function (r) { return r.dataset.id; });
      var cur = S.plan.items.map(function (i) { return i.id; });
      if (order.join('|') !== cur.join('|')) {
        var by = {}; S.plan.items.forEach(function (i) { by[i.id] = i; });
        S.plan.items = order.map(function (id) { return by[id]; });
        edited();
      }
      renderTable();
    }
    if (S.stale) { S.stale = false; render(); }
  }
  function dragMove(e) {
    if (!DRAG || e.pointerId !== DRAG.id) return;
    e.preventDefault();
    var d = DRAG.tr, block = DRAG.block, isGroup = d.classList.contains('group'), before = null, y = e.clientY;
    var rows = [].slice.call(d.parentNode.children).filter(function (r) { return block.indexOf(r) < 0; });
    for (var k = 0; k < rows.length; k++) {
      var r = rows[k], bb = r.getBoundingClientRect();
      if (r.classList.contains('group') && !isGroup) { if (y < bb.top + bb.height / 3) { before = r; break; } continue; }   // onto a group: into it (first)
      if (y < bb.top + bb.height / 2) { before = r; break; }
    }
    if (isGroup) { while (before && !before.classList.contains('group')) before = before.nextElementSibling; }               // a group moves between groups
    placeBlock(block, before);
  }

  /* ---------------- events ---------------- */
  document.addEventListener('pointerdown', function (e) {
    var h = e.target.closest && e.target.closest('[data-drag]');
    if (!h || DRAG || e.button > 0 || !S.plan) return;
    e.preventDefault();
    var tr = h.closest('tr');
    DRAG = { id: e.pointerId, tr: tr, block: blockOf(tr) };
    DRAG.block.forEach(function (r) { r.classList.add('drag'); });
    try { h.setPointerCapture(e.pointerId); } catch (x) {}
  });
  document.addEventListener('pointermove', dragMove);
  document.addEventListener('pointerup', dragEnd);
  document.addEventListener('pointercancel', dragEnd);
  document.addEventListener('lostpointercapture', dragEnd);
  window.addEventListener('blur', function () { if (DRAG) dragEnd({ pointerId: DRAG.id }); });
  function onInput(e) {
    var t = e.target;
    if (t.id === 'pl_contractor' || t.id === 'pl_cstart' || t.id === 'pl_cfinish') { onHeader(t); return; }
    if (t.dataset && t.dataset.f && t.dataset.f.indexOf('link:') !== 0 && t.closest('#pl_table')) onField(t);   // link is handled on change
  }
  document.addEventListener('input', onInput);
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'proj') { switchProject(t.value); return; }
    if (t.dataset && t.dataset.f && t.dataset.f.indexOf('link:') === 0) { onField(t); return; }
    if (t.id === 'pl_cstart' || t.id === 'pl_cfinish' || (t.dataset && t.dataset.f && /^(start|finish|dur|pct):/.test(t.dataset.f) && t.closest('#pl_table'))) onInput(e);
  });
  document.addEventListener('click', function (e) {
    var d = e.target.closest && e.target.closest('[data-del]');
    if (S.delAsk && !(d && d.dataset.del === S.delAsk)) disarmDel();
  }, true);
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button'); if (!b) return;
    if (b.id === 'pl_addgroup') { addItem('group'); return; }
    if (b.id === 'pl_addtask') { addItem('task'); return; }
    if (b.id === 'pl_export') { doExport(); return; }
    if (b.dataset.del) { delItem(b.dataset.del); return; }
    if (b.id === 'pl_cf_load') {
      var row = S.conflict && S.conflict.row; if (!row) return;
      lsSet(pendKey(), null); S.conflict = null; S.dirty = false; loadRow(row); render(); msg('โหลดฉบับล่าสุดแล้ว', true); return;
    }
    if (b.id === 'pl_cf_over') {
      var c = S.conflict; if (!c) return;
      S.base.id = c.row.id; S.base.updatedAt = c.row.updatedAt || ''; S.base.exists = true; S.conflict = null;
      paintConflict();
      savePlan(true).then(function (okk) { if (okk) msg('บันทึกทับแล้ว ✓', true); });
      return;
    }
  });
  document.addEventListener('focusout', function () {
    if (S.stale) setTimeout(function () { if (S.stale && !typing() && !DRAG) { S.stale = false; render(); } }, 0);
  });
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
    if (S.dirty) schedule();                            // edits made while signed out
  }
  function boot() {
    var C = window.TEPUIA_CONFIG || {};
    if (!C.execUrl || !C.clientId || !window.GDB) {
      $('#panel').innerHTML = '<p class="empty">หน้านี้ใช้กับระบบ Google ของทีมเท่านั้น — ยังไม่ได้ตั้งค่า (site/config.js)</p>';
      return;
    }
    DB = GDB.db();
    $('#homelink').addEventListener('click', function (e) {   // หน้าแรก: save pending edits first
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;   // new tab / window: this page stays open
      e.preventDefault(); leaveTo(this.getAttribute('href'));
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
    GDB.onStatus(function (s) { if (s === 'ok' && was === 'offline' && S.dirty) schedule(); was = s; });
    GDB.init({ execUrl: C.execUrl, clientId: C.clientId, pollMs: C.pollMs }).then(gdbSignIn, function () {
      gate(true, 'โหลดระบบเข้าสู่ระบบของ Google ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วรีเฟรชหน้านี้');
    });
  }

  window.PL = { _S: S, renderTable: renderTable, paintLive: paintLive, view: curView, paintGroups: paintGroups, paintNumbers: paintNumbers, groupSpan: groupSpan, itemAt: itemAt, linkOptions: linkOptions };
  boot();
})();
