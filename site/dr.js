/* Daily Report page (dr.html) on the Google backend (GDB, site/gdb.js).
 * One report per projectId + system + date in x_daily ({status:'draft'|'final'});
 * per-system settings in x_drcfg rows {type:'cfg'}; issues in x_issues with `system`.
 * น้ำหนักระบบ: one x_drcfg row per project {type:'proj', projectId, sysWeights:{system: percent}} (ตั้งค่า tab).
 * แบบ plan: x_drcfg rows {type:'plan', projectId, system, name, fileId, w, h, zones:[{area, pts}]},
 * image in Drive (GDB.files, kind 'plan'); upload helpers + zone editor in dr-plan.js (DRP).
 * Pure logic lives in dr-core.js (DRC).
 * ส่ง LINE: a dialog (#shdlg) that renders the ticked plans (DRP.renderProgress) one at a time, keeps each
 * image with the signature of its inputs, and enables `ส่ง LINE` only while every ticked image matches the
 * current report — an edit (or snapshot) makes them stale, which disables the button until the rebuild.
 */
(function () {
  'use strict';
  var DEBOUNCE_MS = 5000;
  var DRTASKS = DRC.DRTASKS;
  var QUICK = ['0', '25', '50', '75', '100'];
  var XWAIT = 'ยังโหลดข้อมูลจากระบบไม่เสร็จ — ยังไม่ได้บันทึก รอสักครู่แล้วลองอีกครั้ง';
  var TABS = [['today', 'กรอกวันนี้'], ['plan', 'แบบ plan'], ['over', 'ภาพรวม'], ['cfg', 'ตั้งค่า']];
  var COLS = ['x_daily', 'x_issues', 'x_drcfg'];

  var has = DRC.has, pk = DRC.key, sysName = DRC.sysName;
  var $ = function (s) { return document.querySelector(s); };
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  var today = function () { return new Date().toLocaleDateString('sv-SE'); };
  var clone = function (o) { return JSON.parse(JSON.stringify(o)); };
  var thSort = function (a, b) { return String(a).localeCompare(String(b), 'th'); };
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }

  var S = {
    me: null, projects: [], projLoaded: false, pid: '', sys: '', tab: 'today',
    rows: { x_daily: [], x_issues: [], x_drcfg: [] }, loaded: { x_daily: false, x_issues: false, x_drcfg: false },
    defects: [], defLoaded: false,                       // x_defects (read only; only on a server with whoami.defectApi)
    form: null, base: null, dirty: false, editSeq: 0, ourRevs: {}, conflict: null,
    saving: null, saveAgain: null, timer: null, activeCell: null,
    pwDraft: null, pwNote: null,                         // น้ำหนักระบบ: unsaved inputs {pid, w, bad}; its message {pid, t, ok}
    addingSys: false, newSys: '', stale: false, note: { t: '', ok: true }, newIss: { text: '', owner: '' }, issOpen: false, lineOpen: false, cfgDraft: null,
    plan: { open: null, add: null, ren: null, del: null },  // open: plan id in the zone editor; add: chosen file; ren/del: row being renamed / confirmed
    att: null, phDel: null,                              // photo being attached ({file, pdf, pages, page, busy, key, running}); photo asking to be deleted
    ovAll: false,                                        // ภาพรวม: every system instead of the open one
    reorder: null                                        // จัดลำดับพื้นที่: {start, order, saving} while the grid is in reorder mode
  };
  var DB = null, subscribed = false;
  var ed = null, edFor = null, zq = {};                 // zone editor + its plan id; per-plan zone save queues
  var MAX_PH = 4, phThumbs = {};                        // photo thumbnails by fileId: {url} | {fail} | {busy}
  var OV = { tok: 0, sig: '', url: '', fail: '', busy: '', used: false };   // ภาพรวม: the latest painted plan (display size)
  var DRAG = null;                                      // the grid row being dragged by its ≡ handle: {id, tr}

  /* ---------------- data helpers ---------------- */
  function ready() { return COLS.every(function (c) { return S.loaded[c]; }); }
  function mine(col) { return S.rows[col].filter(function (r) { return r.projectId === S.pid; }); }
  function ofSys(col, sys) { return mine(col).filter(function (r) { return sysName(r.system) === sys; }); }
  function cfgRows() { return mine('x_drcfg').filter(DRC.isCfgRow); }
  /** the project's one น้ำหนักระบบ row (x_drcfg {type:'proj'}) or null */
  function projRow(pid) { return S.rows.x_drcfg.filter(function (r) { return r.type === 'proj' && r.projectId === pid; })[0] || null; }
  /** the project's settings as DRC.projOverall takes them: {sysWeights} ({} when there is no row) */
  function projCfgOf(pid) { return DRC.projCfgFrom(projRow(pid)); }
  function planRows(sys) {
    return ofSys('x_drcfg', sys).filter(function (r) { return r.type === 'plan'; })
      .sort(function (a, b) { return thSort(a.name || '', b.name || ''); });
  }
  function planRow(id) { return planRows(S.sys).filter(function (r) { return r.id === id; })[0] || null; }
  function systems() {
    var m = {};
    cfgRows().forEach(function (r) { m[sysName(r.system)] = 1; });
    mine('x_daily').forEach(function (r) { m[sysName(r.system)] = 1; });
    return Object.keys(m).sort(thSort);
  }
  function cfgRow(sys) { return cfgRows().filter(function (r) { return sysName(r.system) === sys; })[0] || null; }
  function cfgOf(sys) { return cfgFrom(cfgRow(sys)); }
  /** a settings row (or null) as every caller sees it: missing fields filled with their defaults */
  var cfgFrom = DRC.cfgFrom;
  /** a report as every calculation sees it: only the cells of tasks its area has (DRC.maskReport) */
  function masked(r, sys) { return DRC.maskReport(r, cfgOf(sys || S.sys)); }
  function newest(a, b) { return String(b.date).localeCompare(String(a.date)) || String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')); }
  function reports(sys) { return ofSys('x_daily', sys).sort(newest); }
  function findReport(date, preferId) {
    var list = reports(S.sys).filter(function (r) { return r.date === date; });
    return list.filter(function (r) { return r.id === preferId; })[0] || list[0] || null;
  }
  function prevReport() { var d = S.form && S.form.date; return reports(S.sys).filter(function (r) { return String(r.date) < String(d); })[0] || null; }
  /** the server has the defect ops (whoami.defectApi): the defect block / LINE lines / plan + rename guards exist only then */
  function defectsOn() { return !!(window.GDB && GDB.defects && GDB.defects.supported()); }
  function projDefects(pid) { return S.defects.filter(function (d) { return d.projectId === pid && !d.deleted; }); }
  /** defects of this project + system closed on `date` (the last close, currently closed — DFC.closedOn), by number */
  function closedDefects(date) {
    if (!defectsOn() || !S.defLoaded || !date) return [];
    return projDefects(S.pid).filter(function (d) { return sysName(d.system) === S.sys && DFC.closedOn(d, date); })
      .sort(function (a, b) { return String(a.no || '').localeCompare(String(b.no || '')); });
  }
  function sysIssues() { return ofSys('x_issues', S.sys); }
  function repKey(date) { return S.pid + '|' + S.sys + '|' + date; }
  /** Stable id for a new row; never one already taken (e.g. by a row whose system was renamed). */
  function freshId(prefix, k, col) {
    var id = DRC.docId(prefix, k);
    if (S.rows[col].some(function (r) { return r.id === id; })) id += '-' + Date.now().toString(36);
    return id;
  }
  function project() { return S.projects.filter(function (p) { return p.id === S.pid; })[0] || null; }
  function rev() { return 'r' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); }
  function upsertLocal(col, row) {
    var a = S.rows[col], i = a.findIndex(function (r) { return r.id === row.id; });
    if (i >= 0) a[i] = row; else a.push(row);
  }

  /* ---------------- report state ---------------- */
  function formOf(row) {
    return {
      date: row.date, mpM: row.mpM || '', mpF: row.mpF || '', tFrom: row.tFrom || '', tTo: row.tTo || '',
      prog: Object.assign({}, row.prog || {}), plan: row.plan || '', note: row.note || '',
      photos: photoList(row.photos),
      status: row.status || 'final'                    // prototype rows had no status: they were saved reports
    };
  }
  function carried(date, last) {
    return {
      date: date, mpM: last ? last.mpM || '' : '', mpF: last ? last.mpF || '' : '', tFrom: last ? last.tFrom || '' : '', tTo: last ? last.tTo || '' : '',
      prog: Object.assign({}, (last && last.prog) || {}), plan: '', note: '', photos: [], status: ''   // photos belong to their date
    };
  }
  /** x_daily.photos [{fileId, cap}] — a clean copy (bad entries dropped) */
  function photoList(a) {
    return (Array.isArray(a) ? a : []).filter(function (p) { return p && typeof p.fileId === 'string' && p.fileId; })
      .map(function (p) { return { fileId: p.fileId, cap: String(p.cap == null ? '' : p.cap) }; });
  }
  function loadRow(row) {
    S.form = formOf(row);
    S.base = { id: row.id, updatedAt: row.updatedAt || '', exists: true };
  }
  function pendKey() { return 'dr-pend:' + repKey(S.form.date); }
  function openReport(date) {
    clearTimeout(S.timer);
    S.conflict = null; S.dirty = false; S.activeCell = null;
    var row = findReport(date);
    if (row) loadRow(row);
    else {
      var last = reports(S.sys).filter(function (r) { return String(r.date) < String(date); })[0] || null;
      S.form = carried(date, last);
      S.base = { id: freshId('d', repKey(date), 'x_daily'), updatedAt: '', exists: false };
    }
    var p = lsGet(pendKey());                           // edits not yet on the server (offline / tab closed)
    if (p && p.form) {
      S.form = p.form; S.base = p.base || S.base; S.dirty = true;
      if (!Array.isArray(S.form.photos)) S.form.photos = photoList(row && row.photos);   // kept from before photos existed
      schedule();
    }
    if (S.att && !S.att.running) resetAtt();                 // a PDF page choice belongs to the report it was made on
    S.phDel = null;
  }
  /** a server row of the open report written by someone else after we loaded it */
  function newerOther(srv) {
    if (!srv || S.ourRevs[srv.rev]) return false;
    if (!S.base.exists || srv.id !== S.base.id) return true;
    return String(srv.updatedAt || '') > String(S.base.updatedAt || '');
  }
  function edited() {
    S.dirty = true; S.editSeq++;
    lsSet(pendKey(), { form: S.form, base: S.base });
    schedule();
    paintDerived();
  }
  function schedule() {
    clearTimeout(S.timer);
    if (S.conflict) return;
    S.timer = setTimeout(function () { saveReport(false); }, DEBOUNCE_MS);
  }
  function saveReport(final, force) {
    if (S.saving) {
      S.saveAgain = { final: final || !!(S.saveAgain && S.saveAgain.final), force: force };
      return S.saving;
    }
    S.saving = doSave(final, force).then(function (ok) {
      S.saving = null;
      var again = S.saveAgain; S.saveAgain = null;
      if (again) return saveReport(again.final, again.force);
      return ok;
    }, function () { S.saving = null; return false; });
    return S.saving;
  }
  async function doSave(final, force) {
    if (!S.form || !S.base) return false;
    if (!ready()) { msg(XWAIT); return false; }
    if (S.conflict && !force) { paintConflict(); return false; }
    clearTimeout(S.timer);
    var f = S.form, b = S.base, seq = S.editSeq, key = pendKey(), ref = DB.collection('x_daily').doc(b.id);
    paintStatus('กำลังบันทึก…');
    var srv = null;
    try { var g = await ref.get(); srv = g.exists ? Object.assign({ id: b.id }, g.data()) : null; }
    catch (e) { failed(e); return false; }
    if (!srv && b.exists) {                              // moved away (renamed / deleted): look the key up again
      srv = findReport(f.date, b.id);
      if (srv && srv.id === b.id) srv = null;
    }
    if (!force && newerOther(srv)) {
      if (S.base !== b) return false;
      S.conflict = { row: srv, final: final };
      paintConflict(); paintStatus();
      return false;
    }
    var r = rev(), status = final || (srv && srv.status === 'final') || f.status === 'final' ? 'final' : 'draft';
    S.ourRevs[r] = 1;
    var body = {
      projectId: S.pid, system: S.sys, date: f.date, status: status,
      mpM: f.mpM || '', mpF: f.mpF || '', tFrom: f.tFrom || '', tTo: f.tTo || '',
      prog: clone(f.prog || {}), plan: f.plan || '', note: f.note || '',
      // set() replaces the whole row: the photos must ride along (an edit kept from before photos existed keeps the server's)
      photos: photoList(Array.isArray(f.photos) ? f.photos : srv && srv.photos),
      rev: r, editedEmail: S.me.email, editedName: S.me.name
    };
    try { await ref.set(body); } catch (e) { failed(e); return false; }
    var after = null;
    try { var g2 = await ref.get(); if (g2.exists) after = Object.assign({ id: b.id }, g2.data()); } catch (e) { /* the next poll fills updatedAt */ }
    var row = after || Object.assign({ id: b.id, updatedAt: b.updatedAt }, body);
    if (row.rev === r) upsertLocal('x_daily', row);
    if (S.base !== b) return true;                       // another report was opened meanwhile
    b.exists = true;
    if (after && after.rev === r) b.updatedAt = after.updatedAt;  // someone wrote in between: keep the old base -> conflict next time
    f.status = status;
    if (S.editSeq === seq) { S.dirty = false; lsSet(key, null); } else schedule();
    paintStatus();
    if (final) msg('บันทึกรายงานวันที่ ' + DRC.fmtDate(f.date) + ' แล้ว ✓', true);
    paintText();
    return true;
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
  /** Leave the page (the Dashboard / หน้าแรก links): pending edits are saved first; if that fails, stay and say so. */
  async function leaveTo(href) {
    if (S.dirty || S.saving) {
      await flush();
      if (S.dirty || S.saving) { msg('บันทึกไม่สำเร็จ — ยังไม่ออกจากหน้า'); return; }
    }
    leaving = true;
    location.href = href;
  }
  /** Save pending edits before leaving the open report. */
  async function flush() {
    clearTimeout(S.timer);
    if (S.dirty && !S.conflict) await saveReport(false);
    else if (S.saving) await S.saving;
  }

  /* ---------------- snapshots ---------------- */
  function onRows(col, docs) {
    S.rows[col] = docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
    var first = !S.loaded[col];
    S.loaded[col] = true;
    var reloaded = col === 'x_daily' && S.form && S.base && checkServerCopy();
    if (first && ready()) { pickSystem(); reloaded = true; }
    refresh(reloaded);
  }
  /** Typing in the form: replacing the focused field would close the iPad keyboard, so only the
   *  derived parts are painted now and the full render waits until focus leaves the field. */
  function typing() {
    var a = document.activeElement;
    return !!(a && a.closest && a.closest('#panel') && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName));
  }
  function refresh(force) {
    if (!force && S.tab === 'today' && S.form && typing()) {
      S.stale = true; renderHeader(); renderChips(); paintDerived(); paintConflict();
      return;
    }
    S.stale = false; render();
  }
  function checkServerCopy() {
    var srv = findReport(S.form.date, S.base.id);
    if (!srv) return false;
    if (S.ourRevs[srv.rev]) {
      if (srv.id === S.base.id && String(srv.updatedAt || '') > String(S.base.updatedAt || '')) { S.base.updatedAt = srv.updatedAt; S.base.exists = true; }
      return false;
    }
    if (!newerOther(srv) || S.conflict) return false;
    if (!S.dirty && !S.saving) { loadRow(srv); msg('รายงานนี้ถูกแก้จากเครื่องอื่น — โหลดฉบับล่าสุดแล้ว', true); return true; }
    S.conflict = { row: srv, final: false }; clearTimeout(S.timer);
  }
  function pickSystem() {
    var list = systems(), want = lsGet('dr-sys:' + S.pid);
    S.sys = list.indexOf(want) >= 0 ? want : (list.indexOf(S.sys) >= 0 ? S.sys : (list[0] || ''));
    S.form = null; S.base = null; S.cfgDraft = null;
    if (S.sys) openReport(today());
  }
  function subscribe() {
    if (subscribed) return;
    subscribed = true;
    DB.collection('projects').onSnapshot(function (snap) {
      var picked = false;
      S.projects = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); }).sort(function (a, b) { return thSort(a.name || '', b.name || ''); });
      S.projLoaded = true;
      if (!S.pid) {
        var want = lsGet('dr-proj') || lsGet('mep-curproj');
        var id = want && (want.id || want);
        if (S.projects.some(function (p) { return p.id === id; })) { S.pid = id; if (ready()) { pickSystem(); picked = true; } }
      }
      refresh(picked);
    }, function () {});
    if (defectsOn()) {
      DB.collection('defects').onSnapshot(function (snap) {
        S.defects = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
        S.defLoaded = true; refresh(false);
      }, function () {});                                // a failure just leaves the defect parts out
    }
    COLS.forEach(function (c) {
      DB.collection(c).onSnapshot(function (snap) { onRows(c, snap.docs); }, function (e) { msg('โหลดข้อมูลไม่สำเร็จ: ' + ((e && e.message) || '')); });
    });
  }

  /* ---------------- render ---------------- */
  function render() {
    var a = document.activeElement, f = a && a.getAttribute && a.getAttribute('data-f'), s0 = null, s1 = null;
    if (f) { try { s0 = a.selectionStart; s1 = a.selectionEnd; } catch (e) {} }
    renderHeader(); renderChips(); renderTabs(); renderPanel(); shareSync();
    if (f) {
      var el = document.querySelector('[data-f="' + f.replace(/"/g, '\\"') + '"]');
      if (el && el !== document.activeElement) { el.focus(); try { if (s0 != null) el.setSelectionRange(s0, s1); } catch (e) {} }
    }
  }
  function renderHeader() {
    var sel = $('#proj');
    var opts = '<option value="">' + (S.projLoaded ? 'เลือกโปรเจกต์…' : 'กำลังโหลด…') + '</option>' +
      S.projects.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === S.pid ? ' selected' : '') + '>' + esc(p.name || p.id) + '</option>'; }).join('') +
      (S.projLoaded ? '<option value="__new">+ สร้างโปรเจกต์ใหม่…</option>' : '');
    if (sel.innerHTML !== opts) sel.innerHTML = opts;
    sel.value = S.pid;
  }
  function renderChips() {
    var box = $('#chips');
    if (!S.pid || !ready()) { box.innerHTML = ''; return; }
    box.innerHTML = systems().map(function (s) {
      return '<button type="button" class="chipb' + (s === S.sys ? ' on' : '') + '" data-sys="' + esc(s) + '">' + esc(s) + '</button>';
    }).join('') + (S.addingSys
      ? '<span id="sysadd"><input data-f="newsys" id="sys_name" placeholder="ชื่อระบบ เช่น SI EMERGENCY STOP" value="' + esc(S.newSys) + '" aria-label="ชื่อระบบใหม่"><button type="button" class="btn pri" id="sys_add_ok">เพิ่ม</button><button type="button" class="btn" id="sys_add_x">ยกเลิก</button></span>'
      : '<button type="button" class="chipb add" id="sys_add">+ เพิ่มระบบ</button>');
  }
  function renderTabs() {
    $('#tabs').innerHTML = TABS.map(function (t) { return '<button type="button" data-tab="' + t[0] + '" class="' + (S.tab === t[0] ? 'on' : '') + '">' + t[1] + '</button>'; }).join('');
  }
  function renderPanel() {
    var box = $('#panel');
    if (S.tab !== 'over') ovClear();
    if (!S.me) { box.innerHTML = ''; return; }
    if (DRAG && S.tab === 'today') { S.stale = true; return; }   // a snapshot mid-drag: rebuilt when the drag ends
    if (!S.projLoaded || !ready()) { box.innerHTML = '<p class="empty">กำลังโหลดข้อมูล…</p>'; return; }
    if (!S.pid) { box.innerHTML = '<p class="empty">เลือกโปรเจกต์ด้านบนก่อน</p>'; return; }
    var editing = S.tab === 'plan' && S.sys && S.plan.open && planRow(S.plan.open);
    if (editing && ed && edFor === S.plan.open && box.querySelector('#zed')) return;   // keep the editor (and its zoom) across snapshots
    closeEditor();
    if (S.tab === 'over') { box.innerHTML = overHtml(); ovPump(); return; }
    if (!S.sys) { box.innerHTML = '<p class="empty">ยังไม่มีระบบในโปรเจกต์นี้ — กด “+ เพิ่มระบบ” ด้านบน</p>'; return; }
    if (S.tab === 'plan') {
      if (editing) openEditor(box, editing);
      else { S.plan.open = null; box.innerHTML = planListHtml(); }
      paintMsg(); return;
    }
    box.innerHTML = S.tab === 'cfg' ? cfgHtml() : formHtml();
    if (S.tab === 'today') { paintStatus(); paintConflict(); paintText(); paintStall(); phThumbsLoad(); }
    paintMsg();
  }
  var NA_TD = '<td class="na">—</td>';                // a task the area does not have: not editable, not counted
  function cellHtml(k, v, pv, lock) {
    var st = DRC.stalled(v, pv);
    return '<td class="cell' + (st ? ' stall' : '') + '" data-cell="' + esc(k) + '"><input data-f="p:' + esc(k) + '" value="' + esc(v) + '" placeholder="% หรือ 5/14" autocomplete="off" aria-label="' + esc(k.replace('|', ' ')) + '"' + (lock ? ' disabled' : '') + '>' +
      '<div class="prev">' + prevHtml(v, pv) + '</div>' + (!lock && S.activeCell === k ? quickHtml(v) : '') + '</td>';
  }
  /** areas in the order being arranged: kept ones in that order, then any added meanwhile (another device / a poll) */
  function mergeOrder(order, areas) {
    return order.filter(function (a) { return areas.indexOf(a) >= 0; }).concat(areas.filter(function (a) { return order.indexOf(a) < 0; }));
  }
  function sameList(a, b) { return a.length === b.length && a.every(function (x, i) { return x === b[i]; }); }
  function reorderBtnHtml(n) {
    var R = S.reorder;
    if (!R && n < 2) return '';
    return '<button type="button" class="btn' + (R ? ' pri' : '') + '" id="dr_reorder" aria-pressed="' + !!R + '"' + (R && R.saving ? ' disabled' : '') + '>' + (R ? 'เสร็จ' : 'จัดลำดับพื้นที่') + '</button>';
  }
  function prevHtml(v, pv) { return has(pv) ? 'ก่อนหน้า: ' + esc(DRC.fmtV(pv)) + (DRC.stalled(v, pv) ? '<b class="stallb">ไม่ขยับ</b>' : '') : ''; }
  function quickHtml(v) {
    return '<div class="quick">' + QUICK.map(function (q) { return '<button type="button" data-q="' + q + '" class="' + (String(v).trim() === q ? 'cur' : '') + '">' + q + '</button>'; }).join('') + '</div>';
  }
  function formHtml() {
    var F = S.form, prev = prevReport(), c = cfgOf(S.sys), pp = (prev && prev.prog) || {};
    var I = function (k, label, type, extra) { return '<label class="f"><span>' + label + '</span><input data-f="' + k + '" type="' + type + '" value="' + esc(F[k]) + '"' + (extra || '') + '></label>'; };
    var R = S.reorder, areas = R ? (R.order = mergeOrder(R.order, c.areas)) : c.areas;
    var grid = areas.length
      ? '<div class="gridwrap"><table class="drg' + (R ? ' reorder' : '') + '"><tr><th>พื้นที่</th>' + c.tasks.map(function (t) { return '<th>' + (R ? esc(t) : '<button type="button" class="fillh" data-fillcol="' + esc(t) + '" aria-haspopup="true" title="กรอกทั้งคอลัมน์">' + esc(t) + '</button>') + '</th>'; }).join('') + '</tr>' +
        areas.map(function (a) {
          var own = DRC.areaTasksOf(c, a);
          return '<tr data-area="' + esc(a) + '"><td class="area">' + (R ? '<button type="button" class="drh" data-drh="' + esc(a) + '" aria-label="ลากเพื่อย้าย ' + esc(a) + '">≡</button>' : '<button type="button" class="fillh" data-fillrow="' + esc(a) + '" aria-haspopup="true" title="กรอกทั้งแถว">' + esc(a) + '</button>') + (R ? esc(a) : '') + '</td>' +
            c.tasks.map(function (t) { var k = pk(a, t); return own.indexOf(t) < 0 ? NA_TD : cellHtml(k, F.prog[k] || '', pp[k], !!R); }).join('') + '</tr>';
        }).join('') + '</table></div>'
      : '<p class="hint">ยังไม่มีรายชื่อพื้นที่ของระบบนี้ — ตั้งค่าในแท็บ “ตั้งค่า”</p>';
    var iss = DRC.openIssues(sysIssues()), closed = sysIssues().filter(function (i) { return i.status === 'closed'; })
      .sort(function (a, b) { return String(b.closedAt || '').localeCompare(String(a.closedAt || '')); }).slice(0, 10);
    var issH = '<table class="iss"><tr class="ihead"><th style="width:6%">#</th><th>ปัญหา</th><th style="width:20%">ผู้รับผิดชอบ</th><th style="width:13%">เปิดเมื่อ</th><th style="width:10%">ค้าง (วัน)</th><th style="width:15%"></th></tr>' +
      (iss.map(function (i) {
        var age = DRC.daysBetween(i.opened, F.date);
        return '<tr data-issue="' + esc(i.id) + '"><td>' + esc(i.no) + '</td><td>' + esc(i.text) + '</td><td><input data-f="iso:' + esc(i.id) + '" data-isowner="' + esc(i.id) + '" value="' + esc(i.owner) + '" aria-label="ผู้รับผิดชอบ"></td><td>' + esc(DRC.fmtDate(i.opened)) +
          '</td><td class="age' + (age >= 3 ? ' old' : '') + '">' + (age == null ? '' : age) + '</td><td><button type="button" class="btn" data-isclose="' + esc(i.id) + '">ปิดเรื่อง ✓</button></td></tr>';
      }).join('') || '<tr><td colspan="6" class="hint">ไม่มีปัญหาค้าง</td></tr>') + '</table>' +
      '<div class="addrow"' + (S.issOpen ? '' : ' hidden') + '><input data-f="is:text" placeholder="ปัญหาใหม่ เช่น รางยังไม่มา" aria-label="ปัญหาใหม่" value="' + esc(S.newIss.text) + '"><input data-f="is:owner" placeholder="ผู้รับผิดชอบ" aria-label="ผู้รับผิดชอบปัญหาใหม่" value="' + esc(S.newIss.owner) + '"><button type="button" class="btn" id="is_add">+ เพิ่มปัญหา</button></div>' +
      (closed.length ? '<details class="closed"><summary>ปัญหาที่ปิดแล้วล่าสุด (' + closed.length + ')</summary><ul>' + closed.map(function (i) {
        return '<li>#' + esc(i.no) + ' ' + esc(i.text) + ' — ปิด ' + esc(DRC.fmtDate(i.closedAt)) + ' <button type="button" class="btn" data-isreopen="' + esc(i.id) + '">เปิดใหม่</button></li>';
      }).join('') + '</ul></details>' : '');
    return '<div class="dr-cols"><div class="dr-main"><section class="card"><div class="frow frow-date">' + I('date', 'วันที่', 'date') +
      '</div><div class="stline"><span id="dr_status"></span><span>ระบบ <b>' + esc(S.sys) + '</b>' + (prev ? ' · เทียบกับรายงาน ' + esc(DRC.fmtDate(prev.date)) : ' · ยังไม่มีรายงานก่อนหน้า') + '</span></div>' +
      '<div id="dr_conflict"></div></section>' +
      '<h3>ความคืบหน้า <span id="dr_stall"></span>' + reorderBtnHtml(c.areas.length) + '</h3>' + wWarnHtml(c, 'dr_wwarn') + grid +
      '</div><aside class="dr-side"><section class="card"><div class="frow frow-lab">' +
      I('mpM', 'ช่างชาย ช (คน)', 'number', ' inputmode="numeric" min="0"') + I('mpF', 'ช่างหญิง ญ (คน)', 'number', ' inputmode="numeric" min="0"') +
      I('tFrom', 'เวลาเริ่ม', 'time') + I('tTo', 'เวลาเลิก', 'time') + '</div></section>' +
      closedDefectsHtml(F.date) +
      '<h3>ปัญหาค้าง (' + iss.length + ') <button type="button" class="btn" id="iss_open" aria-expanded="' + S.issOpen + '">+ เพิ่ม</button></h3>' + issH +
      '<h3>แผนพรุ่งนี้ / หมายเหตุ</h3><div class="two"><label class="f"><span>แผนพรุ่งนี้ (บรรทัดละ 1 ข้อ)</span><textarea data-f="plan" rows="4">' + esc(F.plan) + '</textarea></label>' +
      '<label class="f"><span>หมายเหตุ</span><textarea data-f="note" rows="4">' + esc(F.note) + '</textarea></label></div>' +
      '<h3>รูปแนบ <span class="hint">(' + photos().length + '/' + MAX_PH + ' · JPG, PNG หรือ PDF)</span></h3><div id="ph_box">' + photosHtml() + '</div>' +
      '<details id="dr_linebox"' + (S.lineOpen ? ' open' : '') + '><summary>ดูข้อความที่จะส่ง LINE</summary><textarea id="drtext" rows="14" readonly aria-label="ข้อความสำหรับ LINE"></textarea></details>' +
      '</aside></div>' +
      '<div class="actions" id="dr_actions"><button type="button" class="btn" id="dr_new">เริ่มวันใหม่</button><span id="dr_msg" role="status"></span>' +
      '<button type="button" class="btn" id="dr_copy">คัดลอกข้อความ</button><button type="button" class="btn" id="dr_save">บันทึกรายงาน</button>' +
      '<span id="dr_share_slot"><button type="button" class="btn line" id="dr_line">ส่ง LINE</button></span></div>';
  }
  /** read-only block: the defects closed on the report's date in this system (nothing when none, or on an old server) */
  function closedDefectsHtml(date) {
    var l = closedDefects(date);
    if (!l.length) return '';
    return '<h3>defect ที่ปิดวันนี้ (' + l.length + ')</h3><ul class="dfclosed" id="dr_defclosed">' + l.map(function (d) {
      return '<li data-no="' + esc(d.no) + '"><b>' + esc(d.no || 'D-?') + '</b> ' + esc(d.title) + (d.area ? ' <span class="hint">(' + esc(d.area) + ')</span>' : '') + '</li>';
    }).join('') + '</ul>';
  }
  function cfgLines(s) { return String(s || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean); }
  function uniq(a) { return a.filter(function (x, i) { return a.indexOf(x) === i; }); }
  /** the saved weights as the inputs hold them: {task: '20'} */
  function wDraft(c) { var w = {}; Object.keys(c.taskWeights).forEach(function (t) { w[t] = String(c.taskWeights[t]); }); return w; }
  /** น้ำหนักงาน of the tasks listed in the draft: {w: {task: n} (filled ones only), sum, any, bad (not an integer
   *  0–100, or a number field the browser could not read: d.bad[task]), missing: listed tasks left empty} */
  function wCheck(d) { return wCheckOf(uniq(cfgLines(d.tasks)), d.w, d.bad); }
  /** the same check for any list of names (tasks, or the systems of the project) */
  function wCheckOf(names, w, bad) {
    var d = { w: w || {}, bad: bad }, r = { w: {}, sum: 0, any: false, bad: false, missing: [] };
    names.forEach(function (t) {
      var v = String(d.w[t] == null ? '' : d.w[t]).trim();
      if (d.bad && d.bad[t]) { r.any = true; r.bad = true; return; }
      if (!v) { r.missing.push(t); return; }
      r.any = true;
      if (!/^\d+$/.test(v) || +v > 100) { r.bad = true; return; }
      r.w[t] = +v; r.sum += +v;
    });
    if (!r.any) r.missing = [];                          // all empty: every task counts the same
    return r;
  }
  function quoted(list) { return list.map(function (t) { return '“' + t + '”'; }).join(', '); }
  /** the saved settings have weights but not for every task (e.g. one added on the zone sheet): it counts 0 */
  function wWarnHtml(c, id) {
    var u = DRC.unweightedTasks(c);
    return u.length ? '<p class="warn" id="' + id + '">งาน ' + esc(quoted(u)) + ' ยังไม่มีน้ำหนัก — ไม่ถูกนับใน %</p>' : '';
  }
  function wSumHtml(d) {
    var k = wCheck(d), ok = !k.bad && !k.missing.length && (!k.any || k.sum === 100);
    return '<span id="cf_wsum" class="chip ' + (ok ? 'cok' : 'cbad') + '">รวม ' + k.sum + '%</span>';
  }
  function wHtml(d) {
    var tasks = uniq(cfgLines(d.tasks)), w = d.w || {};
    return '<div class="wthead"><b>น้ำหนักงาน (%)</b>' + wSumHtml(d) + '<span class="hint">ต้องรวม 100% · เว้นว่างทั้งหมด = ทุกงานนับเท่ากัน · 0 = ไม่นับ</span></div>' +
      '<div class="wts">' + tasks.map(function (t) {
        return '<label class="f"><span>' + esc(t) + '</span><input type="number" inputmode="numeric" min="0" max="100" step="1" data-f="cfw:' + esc(t) + '" value="' + esc(w[t] == null ? '' : w[t]) + '" aria-label="น้ำหนัก ' + esc(t) + ' (%)"></label>';
      }).join('') + '</div>';
  }
  function cfgHtml() {
    var c = cfgOf(S.sys), left = renLeft(S.sys);
    var d = S.cfgDraft || { sys: left ? left.to : S.sys, areas: c.areas.join('\n'), tasks: c.tasks.join('\n'), w: wDraft(c) };
    return '<section class="card"><p class="hint">ตั้งค่าของระบบ <b>' + esc(S.sys) + '</b> (แต่ละระบบมีรายชื่อพื้นที่และงานของตัวเอง)</p>' +
      (left ? '<p class="warn" id="cf_resume">การเปลี่ยนชื่อเป็น “' + esc(left.to) + '” ยังไม่เสร็จ — กด “บันทึกการตั้งค่า” เพื่อทำต่อ</p>' : '') +
      '<label class="f"><span>ชื่อระบบ</span><input id="cf_sys" data-f="cf:sys" value="' + esc(d.sys) + '"></label><div class="cfg" style="margin-top:10px">' +
      '<label class="f"><span>พื้นที่ (บรรทัดละ 1)</span><textarea id="cf_areas" data-f="cf:areas" rows="10">' + esc(d.areas) + '</textarea></label>' +
      '<label class="f"><span>งาน (บรรทัดละ 1)</span><textarea id="cf_tasks" data-f="cf:tasks" rows="10">' + esc(d.tasks) + '</textarea></label></div>' +
      wWarnHtml(c, 'cf_wwarn') + '<div id="cf_wts">' + wHtml(d) + '</div>' +
      '<div class="actions"><button type="button" class="btn pri" id="cf_save">บันทึกการตั้งค่า</button><span id="cf_msg" role="status"></span></div></section>' +
      pwCardHtml();
  }
  /* น้ำหนักระบบในโปรเจกต์: one weight per system of the project, used for the project's % on the dashboard */
  function pwSaved() { var w = {}, sw = projCfgOf(S.pid).sysWeights; Object.keys(sw).forEach(function (k) { w[k] = String(sw[k]); }); return w; }
  function pwDraft() { return S.pwDraft && S.pwDraft.pid === S.pid ? S.pwDraft : { pid: S.pid, w: pwSaved(), bad: {} }; }
  function pwSumHtml(d) {
    var k = wCheckOf(systems(), d.w, d.bad), ok = !k.bad && !k.missing.length && (!k.any || k.sum === 100);
    return '<span id="pw_sum" class="chip ' + (ok ? 'cok' : 'cbad') + '">รวม ' + k.sum + '%</span>';
  }
  function pwCardHtml() {
    var d = pwDraft(), u = DRC.unweightedSystems(systems(), projCfgOf(S.pid)), n = S.pwNote && S.pwNote.pid === S.pid ? S.pwNote : null;
    return '<section class="card" id="pw_wts"><div class="wthead"><b>น้ำหนักระบบในโปรเจกต์ (%)</b>' + pwSumHtml(d) +
      '<span class="hint">ใช้กับ % รวมโปรเจกต์ · ต้องรวม 100% · เว้นว่างทั้งหมด = ทุกระบบนับเท่ากัน · 0 = ไม่นับ</span></div>' +
      (u.length ? '<p class="warn" id="pw_warn">ระบบ ' + esc(quoted(u)) + ' ยังไม่มีน้ำหนัก — ไม่ถูกนับใน % รวมโปรเจกต์</p>' : '') +
      '<div class="wts">' + systems().map(function (y) {
        return '<label class="f"><span>' + esc(y) + '</span><input type="number" inputmode="numeric" min="0" max="100" step="1" data-f="pw:' + esc(y) + '" value="' + esc(d.w[y] == null ? '' : d.w[y]) + '" aria-label="น้ำหนัก ' + esc(y) + ' (%)"></label>';
      }).join('') + '</div>' +
      '<div class="actions"><button type="button" class="btn pri" id="pw_save">บันทึกน้ำหนักระบบ</button><span id="pw_msg" role="status"' +
      (n ? ' style="color:var(' + (n.ok ? '--ok' : '--bad') + ')">' + esc(n.t) : '>') + '</span></div></section>';
  }
  function planListHtml() {
    var P = S.plan, a = P.add, list = planRows(S.sys);
    var rows = list.map(function (p) {
      var n = (p.zones || []).length, id = esc(p.id), body;
      if (P.ren && P.ren.id === p.id) {
        body = '<input data-f="pl:ren" value="' + esc(P.ren.name) + '" aria-label="ชื่อแบบ"><button type="button" class="btn pri" id="pl_ren_ok">บันทึก</button><button type="button" class="btn" id="pl_ren_x">ยกเลิก</button>';
      } else if (P.del === p.id) {
        body = '<span class="pname">' + esc(p.name) + '</span><span class="plask">ลบแบบนี้ พร้อมโซนและไฟล์ใน Drive?</span><button type="button" class="btn danger" id="pl_del_ok">ลบเลย</button><button type="button" class="btn" id="pl_del_x">ยกเลิก</button>';
      } else {
        body = '<span class="pname">' + esc(p.name || '(ไม่มีชื่อ)') + '</span><span class="hint">' + n + ' โซน</span>' +
          '<button type="button" class="btn pri" data-pledit="' + id + '">แก้โซน</button><button type="button" class="btn" data-plren="' + id + '">เปลี่ยนชื่อ</button><button type="button" class="btn" data-pldel="' + id + '">ลบ</button>';
      }
      return '<li data-plan="' + id + '">' + body + '</li>';
    }).join('');
    var add;
    if (!a) add = '<button type="button" class="btn pri" id="pl_add">+ เพิ่มแบบ (PDF หรือรูป)</button>';
    else {
      var dis = a.busy ? ' disabled' : '';
      add = '<div class="pladd"><span class="hint">ไฟล์: <b>' + esc(a.file.name) + '</b></span>' +
        (a.pdf && a.pages > 1 ? '<label class="f"><span>หน้า</span><select data-f="pl:page"' + dis + '>' +
          Array.from({ length: a.pages }, function (_, i) { return '<option value="' + (i + 1) + '"' + (a.page === i + 1 ? ' selected' : '') + '>หน้า ' + (i + 1) + ' / ' + a.pages + '</option>'; }).join('') + '</select></label>' : '') +
        '<label class="f"><span>ชื่อแบบ</span><input data-f="pl:name" value="' + esc(a.name) + '" placeholder="เช่น ชั้น 1"' + dis + '></label>' +
        '<button type="button" class="btn pri" id="pl_up"' + (a.busy || (a.pdf && !a.pages) ? ' disabled' : '') + '>อัปโหลด</button><button type="button" class="btn" id="pl_add_x"' + dis + '>ยกเลิก</button>' +
        (a.busy ? '<span class="chip cwait">' + esc(a.busy) + '</span>' : '') + '</div>';
    }
    return '<section class="card"><p class="hint">แบบ plan ของระบบ <b>' + esc(S.sys) + '</b> — วาดโซนครั้งเดียว แล้วรายงานจะระบายสีโซนตามความคืบหน้าให้เอง</p>' +
      (rows ? '<ul class="plans">' + rows + '</ul>' : '<p class="hint">ยังไม่มีแบบของระบบนี้</p>') +
      '<div class="pl-actions">' + add + '<span id="pl_msg" role="status"></span></div></section>';
  }
  function openEditor(box, p) {
    box.innerHTML = '<section class="card"><div class="plhead"><button type="button" class="btn" id="pl_back">← รายการแบบ</button><b>' + esc(p.name) + '</b><span id="pl_msg" role="status"></span></div><div id="zed"></div></section>';
    edFor = p.id;
    var sys = S.sys;
    ed = new DRP.ZoneEditor($('#zed'), p, {
      areas: function () { return cfgOf(sys).areas; },
      tasks: function () { return cfgOf(sys).tasks; },
      tasksOf: function (a) { return DRC.areaTasksOf(cfgOf(sys), a); },
      saveArea: function (o) { return saveArea(sys, o); },
      weighted: function () { return Object.keys(cfgOf(sys).taskWeights).length > 0; }
    }, function (z) { saveZones(p.id, z); });
  }
  function closeEditor() { if (ed) { ed.destroy(); ed = null; edFor = null; DRP.clearMemory(); } }   // decoded plans: iPad memory
  function resetPlan() {
    if (S.plan.add && S.plan.add.pdf) DRP.closePdf(S.plan.add.file);
    S.plan = { open: null, add: null, ren: null, del: null };
  }
  function currentReport() { return Object.assign({ system: S.sys }, S.form); }
  function lineText() {
    var p = project();
    var t = DRC.lineText(masked(currentReport()), masked(prevReport()), sysIssues(), cfgOf(S.sys), p ? p.name : '');
    closedDefects(S.form && S.form.date).forEach(function (d) { t += '\n' + 'defect ปิดวันนี้: ' + (d.no || 'D-?') + ' ' + d.title + (d.area ? ' (' + d.area + ')' : ''); });
    return t;
  }
  function paintText() { var t = $('#drtext'); if (t && S.form) { t.value = lineText(); t.rows = Math.max(4, t.value.split('\n').length + 1); } }
  function paintStall() {
    var el = $('#dr_stall'); if (!el || !S.form) return;
    var n = DRC.stalledCount(masked(S.form), masked(prevReport()));
    el.innerHTML = n ? '<span class="chip cwait">ไม่ขยับ ' + n + ' รายการ</span>' : '';
  }
  function paintStatus(busy) {
    if (!S.form || !S.base) return;
    var t, cls;
    if (busy) { t = busy; cls = 'cwait'; }
    else if (S.conflict) { t = 'ยังไม่ได้บันทึก — มีฉบับใหม่กว่าบนระบบ'; cls = 'cbad'; }
    else if (S.dirty) { t = 'มีการแก้ไข — บันทึกร่างอัตโนมัติ'; cls = 'cwait'; }
    else if (!S.base.exists) { t = 'ยังไม่บันทึก'; cls = 'cwait'; }
    else if (S.form.status === 'final') { t = 'บันทึกรายงานแล้ว'; cls = 'cok'; }
    else { t = 'ร่าง (บันทึกอัตโนมัติแล้ว)'; cls = 'cwait'; }
    var el = $('#dr_status'); if (el) { el.className = 'chip ' + cls; el.textContent = t; }
    var sh = SH && $('#sh_saved');                       // the share dialog shows the same save state
    if (sh) {
      if (SH.saveFail && !busy && S.form.status !== 'final') { t = SH.saveFail; cls = 'cbad'; }
      sh.className = 'chip ' + cls; sh.textContent = t;
    }
  }
  function paintConflict() {
    var el = $('#dr_conflict'); if (!el) return;
    var c = S.conflict;
    if (!c) { el.innerHTML = ''; el.className = ''; return; }
    var r = c.row, who = r.editedName || r.enteredName || 'คนอื่น', at = '';
    try { at = r.updatedAt ? new Date(r.updatedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) : ''; } catch (e) {}
    el.className = 'banner'; el.setAttribute('role', 'alert');
    el.innerHTML = '<span><b>มีคนบันทึกรายงานนี้หลังจากที่คุณเปิด</b> — ' + esc(who) + (at ? ' เวลา ' + esc(at) : '') + '</span>' +
      '<button type="button" class="btn" id="dr_cf_load">โหลดฉบับล่าสุด</button><button type="button" class="btn pri" id="dr_cf_over">บันทึกทับ</button>';
  }
  function paintDerived() { paintText(); paintStall(); paintStatus(); shareSync(); }
  function paintCell(k) {
    var td = document.querySelector('td.cell[data-cell="' + k.replace(/"/g, '\\"') + '"]'); if (!td) return;
    var prev = prevReport(), pv = prev && prev.prog ? prev.prog[k] : undefined, v = S.form.prog[k] || '';
    td.classList.toggle('stall', DRC.stalled(v, pv));
    td.querySelector('.prev').innerHTML = prevHtml(v, pv);
    var q = td.querySelector('.quick');
    if (q) q.querySelectorAll('button').forEach(function (b) { b.classList.toggle('cur', b.dataset.q === String(v).trim()); });
  }
  /** row/column fill: every editable cell of an area (or task) gets v ('' clears) as ONE edit */
  function fillKeys(kind, name) {
    var c = cfgOf(S.sys);
    if (kind === 'row') return DRC.areaTasksOf(c, name).map(function (t) { return pk(name, t); });
    return c.areas.filter(function (a) { return DRC.areaTasksOf(c, a).indexOf(name) >= 0; }).map(function (a) { return pk(a, name); });
  }
  /** v: one value for every key, or a {key: value} map (undo). Returns the previous values of the keys that changed
   *  (null when nothing changed: no edit, no toast). */
  function fillCells(keys, v) {
    if (!S.form || S.reorder) return null;
    var prev = {}, n = 0;
    keys.forEach(function (k) {
      var nv = (typeof v === 'object' && v) ? (v[k] || '') : v, ov = S.form.prog[k] || '';
      if (String(nv) === String(ov)) return;
      prev[k] = ov; n++;
      var inp = document.querySelector('[data-f="p:' + k.replace(/"/g, '\\"') + '"]'); if (inp) inp.value = nv;
      if (has(nv)) S.form.prog[k] = nv; else delete S.form.prog[k];
    });
    if (!n) return null;
    edited();
    Object.keys(prev).forEach(paintCell);
    return prev;
  }
  var FILLUNDO = null;
  function closeFillUndo() { if (FILLUNDO) { clearTimeout(FILLUNDO.t); if (FILLUNDO.el.parentNode) FILLUNDO.el.remove(); FILLUNDO = null; } }
  /** after a fill: a toast with ย้อนกลับ restoring exactly those keys (one edit) for ~8 s */
  function showFillUndo(prev) {
    closeFillUndo();
    var n = Object.keys(prev).length, el = document.createElement('div');
    el.id = 'fillundo'; el.className = 'fillundo'; el.setAttribute('role', 'status');
    el.innerHTML = '<span>กรอก ' + n + ' ช่องแล้ว · </span><button type="button" data-fillundo="1">ย้อนกลับ</button>';
    document.body.appendChild(el);
    FILLUNDO = { el: el, prev: prev, form: S.form, t: setTimeout(closeFillUndo, 8000) };
  }
  function doFillUndo() {
    var u = FILLUNDO; closeFillUndo();
    if (u && u.form === S.form) fillCells(Object.keys(u.prev), u.prev);
  }
  function closeFill() { var m = document.getElementById('fillmenu'); if (m) m.remove(); }
  document.addEventListener('scroll', function (e) { var t = e.target; if (t && t.classList && t.classList.contains('gridwrap')) closeFill(); }, true);
  window.addEventListener('resize', closeFill);
  function openFill(btn, kind, name) {
    closeFill(); closeQuick();
    var m = document.createElement('div'); m.id = 'fillmenu'; m.className = 'fillmenu'; m.setAttribute('role', 'menu');
    m.dataset.kind = kind; m.dataset.name = name;
    m.innerHTML = QUICK.concat(['']).map(function (q) { return '<button type="button" role="menuitem" data-fv="' + q + '">' + (q === '' ? 'ล้าง' : q) + '</button>'; }).join('');
    var r = btn.getBoundingClientRect();
    m.style.left = Math.max(4, Math.round(r.left + window.scrollX)) + 'px'; m.style.top = Math.round(r.bottom + window.scrollY + 2) + 'px';
    document.body.appendChild(m);
    m.tabIndex = -1; m.focus();   // never the first value: Enter must not apply one straight away
  }
  function closeQuick() {
    S.activeCell = null;
    document.querySelectorAll('.quick').forEach(function (q) { q.remove(); });
  }
  /** status message under the actions; kept across re-renders (snapshots) until the next one or a switch */
  function msg(t, ok) { S.note = { t: t || '', ok: !!ok }; paintMsg(); }
  function paintMsg() {
    var el = $(S.tab === 'cfg' ? '#cf_msg' : S.tab === 'plan' ? '#pl_msg' : '#dr_msg'); if (!el) return;
    el.textContent = S.note.t; el.style.color = S.note.ok ? 'var(--ok)' : 'var(--bad)';
  }

  /* ---------------- actions ---------------- */
  async function newProject() {
    var name = (window.prompt('ชื่อโปรเจกต์ใหม่') || '').trim();
    if (!name) return;
    if (S.projects.some(function (p) { return (p.name || '').trim() === name; })) { S.note = { t: 'มีโปรเจกต์ชื่อ ' + name + ' อยู่แล้ว', ok: false }; render(); return; }
    var p = { id: 'pj' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), name: name, createdAt: new Date().toISOString() };
    try { await DB.collection('projects').doc(p.id).set(p); }
    catch (e) { S.note = { t: (e && e.code === 'OFFLINE' ? 'เชื่อมต่อระบบไม่ได้' : 'สร้างโปรเจกต์ไม่สำเร็จ' + (e && e.message ? ': ' + e.message : '')) + ' — ลองอีกครั้ง', ok: false }; render(); return; }
    if (!S.projects.some(function (x) { return x.id === p.id; })) S.projects = S.projects.concat([p]);
    switchTo(function () { S.pid = p.id; lsSet('dr-proj', p.id); S.sys = ''; resetPlan(); S.form = null; S.base = null; if (ready()) pickSystem(); S.note = { t: 'สร้างโปรเจกต์ ' + name + ' แล้ว ✓ ต่อไปกด + เพิ่มระบบ', ok: true }; });
  }
  async function switchTo(fn) { await flush(); S.note = { t: '', ok: true }; S.reorder = null; DRAG = null; fn(); render(); }
  function setProg(k, v) {
    v = String(v);
    if (has(v)) S.form.prog[k] = v; else delete S.form.prog[k];
    edited(); paintCell(k);
  }
  async function addSystem() {
    var name = sysName(S.newSys);
    if (!has(S.newSys)) { var i = $('#sys_name'); if (i) i.focus(); return; }
    if (!ready()) { msg(XWAIT); return; }
    if (systems().indexOf(name) < 0) {
      var id = freshId('c', S.pid + '|' + name, 'x_drcfg'), body = { type: 'cfg', projectId: S.pid, system: name, areas: [], tasks: DRTASKS.slice() };
      try { await DB.collection('x_drcfg').doc(id).set(body); } catch (e) { failed(e); return; }
      upsertLocal('x_drcfg', Object.assign({ id: id }, body));
    }
    S.addingSys = false; S.newSys = '';
    var sw = projCfgOf(S.pid).sysWeights, unweighted = Object.keys(sw).length > 0 && !Object.prototype.hasOwnProperty.call(sw, name);
    await switchTo(function () { S.sys = name; lsSet('dr-sys:' + S.pid, name); S.cfgDraft = null; resetPlan(); openReport(today()); });
    if (unweighted) msg('ระบบใหม่ยังไม่มีน้ำหนัก — ตั้งในแท็บ ตั้งค่า');   // น้ำหนักระบบ are set: it is not counted in the project %
  }
  /** the ตั้งค่า tab as shown (no edits yet): its fields and the saved weights */
  function cfgDraftNow() { return { sys: $('#cf_sys').value, areas: $('#cf_areas').value, tasks: $('#cf_tasks').value, w: wDraft(cfgOf(S.sys)) }; }
  /** An unfinished rename of a system (rows moved one by one; see saveCfg): {from, to} | null. */
  function renLeft(sys) { var r = lsGet('dr-ren:' + S.pid); return r && r.from === sys ? r : null; }
  async function saveCfg(btn) {
    if (!ready()) { msg(XWAIT); return; }
    var lines = cfgLines;
    var d = S.cfgDraft || cfgDraftNow();
    document.querySelectorAll('[data-f^="cfw:"]').forEach(function (i) {   // a field the browser could not read (e.g. "1e")
      if (i.validity && i.validity.badInput) { d.bad = d.bad || {}; d.bad[i.dataset.f.slice(4)] = true; }
    });
    var wk = wCheck(d);
    if (wk.bad) { msg('น้ำหนักงานต้องเป็นจำนวนเต็ม 0–100'); return; }
    if (wk.missing.length) { msg('ใส่น้ำหนักงาน ' + quoted(wk.missing) + ' (0 = ไม่นับ)'); return; }
    if (wk.any && wk.sum !== 100) { msg('น้ำหนักงานต้องรวมได้ 100% (ตอนนี้ ' + wk.sum + '%)'); return; }
    var name = sysName(d.sys), old = S.sys, left = renLeft(old), target = name !== old ? cfgRow(name) : null;
    // The target of this system's own unfinished rename already shows up (its moved reports): finish it.
    var resume = !!left && left.to === name && !target;
    // Rows left under an old name with no settings of their own (e.g. saved elsewhere during a rename):
    // moving them into an existing system is allowed; its settings stay as they are.
    var merge = name !== old && !!target && !cfgRow(old);
    if (name !== old && systems().indexOf(name) >= 0 && !resume && !merge) { msg('มีระบบชื่อ “' + name + '” อยู่แล้ว'); return; }
    var body = { type: 'cfg', projectId: S.pid, system: name, areas: lines(d.areas), tasks: lines(d.tasks) };
    var oldRow = cfgRow(old);
    // weights of the tasks still listed only: a renamed / removed task drops its weight
    if (wk.any || (oldRow && oldRow.taskWeights)) body.taskWeights = wk.w;
    if (oldRow && oldRow.areaTasks) {                    // per-area tasks follow the areas that are kept (and a rename)
      var at = cfgOf(old).areaTasks, was = cfgOf(old).tasks;
      // a task added here is added system-wide: it joins every area's own list; a removed task leaves them
      var added = body.tasks.filter(function (t) { return was.indexOf(t) < 0; });
      body.areaTasks = {};
      body.areas.forEach(function (a) {
        if (!Object.prototype.hasOwnProperty.call(at, a)) return;
        var own = Array.isArray(at[a]) ? at[a] : null;
        body.areaTasks[a] = own ? own.filter(function (t) { return body.tasks.indexOf(t) >= 0; })
          .concat(added.filter(function (t) { return own.indexOf(t) < 0; })) : at[a];
      });
    }
    btn.disabled = true;
    var done = 0, total = 0;
    try {
      await flush();
      if (name !== old) {
        // Rename: the system's reports, issues, plans and น้ำหนักระบบ follow — one at a time, the settings row LAST,
        // so a failure part-way leaves the old system (with its settings) to finish from by saving again.
        lsSet('dr-ren:' + S.pid, { from: old, to: name });
        var moves = [];
        ['x_daily', 'x_issues'].forEach(function (col) { ofSys(col, old).forEach(function (r) { moves.push([col, r]); }); });
        planRows(old).forEach(function (r) { moves.push(['x_drcfg', r]); });
        if (defectsOn() && S.defLoaded) projDefects(S.pid).filter(function (d) { return sysName(d.system) === old; }).forEach(function (d) { moves.push(['defects', d]); });   // closed ones too: the server takes {system} alone on a closed defect
        total = moves.length;
        for (var i = 0; i < moves.length; i++) {
          if (total > 1) msg('กำลังย้ายข้อมูลไปยังระบบ “' + name + '” ' + (i + 1) + '/' + total + '…', true);
          if (moves[i][0] === 'defects') await renameDefect(moves[i][1], name);
          else await DB.collection(moves[i][0]).doc(moves[i][1].id).update({ system: name });
          moves[i][1].system = name; done++;
        }
      }
      if (name !== old) await moveSysWeight(old, name);   // before the settings row: a retry finds it moved (no-op)
      if (!merge) await writeCfg(old, body);
      if (name !== old) {
        lsSet('dr-ren:' + S.pid, null);
        S.sys = name; lsSet('dr-sys:' + S.pid, name); resetPlan();
        var date = S.form ? S.form.date : today();
        openReport(date);
      }
      S.cfgDraft = null;
      render();
      msg('บันทึกการตั้งค่าแล้ว ✓', true);
    } catch (e) {
      var why = (e && e.message) || '';
      if (name !== old) {
        render();
        msg('เปลี่ยนชื่อระบบยังไม่เสร็จ (ย้ายแล้ว ' + done + ' จาก ' + total + ' รายการ) — กด “บันทึกการตั้งค่า” อีกครั้งเพื่อทำต่อ' + (why ? ' (' + why + ')' : ''));
      } else msg('บันทึกไม่สำเร็จ: ' + why);
    }
    finally { var b = $('#cf_save'); if (b) b.disabled = false; }
  }
  /** A defect's system follows the rename: one defectEdit (rev from the row); STALE -> re-read the row, retry once (a colleague's
   *  edit never changes what we send). */
  async function renameDefect(d, name) {
    try { await GDB.defects.edit(d.id, { system: name }, d.rev); }
    catch (e) {
      if (!e || e.code !== 'STALE') throw e;
      var g = await DB.collection('defects').doc(d.id).get();
      if (!g.exists) return;                             // gone meanwhile
      var fresh = g.data() || {};
      if (fresh.deleted || sysName(fresh.system) === name) return;
      await GDB.defects.edit(d.id, { system: name }, fresh.rev);
    }
  }
  /** Write a system's settings row: its existing row is updated (never a second one), else the row is created. */
  async function writeCfg(sys, body) {
    var row = cfgRow(sys), id = row ? row.id : freshId('c', S.pid + '|' + sys, 'x_drcfg');
    if (row) await DB.collection('x_drcfg').doc(id).update(body);
    else await DB.collection('x_drcfg').doc(id).set(body);
    upsertLocal('x_drcfg', Object.assign({}, row || { id: id }, body));
  }
  function pwMsg(t, ok) {
    S.pwNote = { pid: S.pid, t: t, ok: !!ok };
    var el = $('#pw_msg'); if (el) { el.textContent = t; el.style.color = ok ? 'var(--ok)' : 'var(--bad)'; }
  }
  /** Write the project's น้ำหนักระบบ row: its one row (found locally, else by its stable id) is read fresh from the
   *  server and merged into, never a second row. fn(sysWeights of the fresh row) -> the new sysWeights, or null: no write. */
  async function writeProj(pid, fn) {
    var row = projRow(pid), id = row ? row.id : DRC.docId('pw', pid);
    var g = await DB.collection('x_drcfg').doc(id).get(), fresh = g.exists ? Object.assign({ id: id }, g.data()) : null;
    var cur = fresh && fresh.sysWeights && typeof fresh.sysWeights === 'object' && !Array.isArray(fresh.sysWeights) ? fresh.sysWeights : {};
    var sw = fn(Object.assign({}, cur), !!fresh);
    if (!sw) return;
    if (fresh) await DB.collection('x_drcfg').doc(id).update({ sysWeights: sw });
    else await DB.collection('x_drcfg').doc(id).set({ type: 'proj', projectId: pid, sysWeights: sw });
    upsertLocal('x_drcfg', Object.assign(fresh || { id: id, type: 'proj', projectId: pid }, { sysWeights: sw }));
  }
  /** บันทึกน้ำหนักระบบ: the weights of the systems listed (integers 0–100, total 100, or all empty: {}) */
  async function saveProjWeights(btn) {
    if (!ready()) { pwMsg(XWAIT); return; }
    var d = pwDraft(), pid = S.pid;
    document.querySelectorAll('[data-f^="pw:"]').forEach(function (i) {
      if (i.validity && i.validity.badInput) d.bad[i.dataset.f.slice(3)] = true;
    });
    var k = wCheckOf(systems(), d.w, d.bad);
    if (k.bad) { pwMsg('น้ำหนักระบบต้องเป็นจำนวนเต็ม 0–100'); return; }
    if (k.missing.length) { pwMsg('ใส่น้ำหนักระบบ ' + quoted(k.missing) + ' (0 = ไม่นับ)'); return; }
    if (k.any && k.sum !== 100) { pwMsg('น้ำหนักระบบต้องรวมได้ 100% (ตอนนี้ ' + k.sum + '%)'); return; }
    btn.disabled = true;
    try {
      await writeProj(pid, function (cur, exists) { return exists || k.any ? k.w : null; });
      if (S.pwDraft === d || (S.pwDraft && S.pwDraft.pid === pid)) S.pwDraft = null;
      render();
      pwMsg('บันทึกน้ำหนักระบบแล้ว ✓', true);
    } catch (e) { pwMsg('บันทึกไม่สำเร็จ: ' + ((e && e.message) || '')); }
    finally { var b = $('#pw_save'); if (b) b.disabled = false; }
  }
  /** a renamed system takes its น้ำหนักระบบ along; renamed into a system that has a weight too (a merge), the two
   *  are added up, so the total stays the same */
  function moveWeight(w, from, to) {
    if (!Object.prototype.hasOwnProperty.call(w, from)) return false;
    var a = String(w[from] == null ? '' : w[from]).trim(), b = String(w[to] == null ? '' : w[to]).trim();
    if (a !== '') w[to] = b === '' ? w[from] : (+b || 0) + (+a || 0);
    delete w[from];
    return true;
  }
  async function moveSysWeight(from, to) {
    var dr = S.pwDraft && S.pwDraft.pid === S.pid ? S.pwDraft : null;
    if (dr && moveWeight(dr.w, from, to)) { dr.w[to] = dr.w[to] == null ? dr.w[to] : String(dr.w[to]); delete dr.bad[from]; }
    await writeProj(S.pid, function (cur, exists) { return exists && moveWeight(cur, from, to) ? cur : null; });
  }
  /** The zone sheet (แบบ plan): add the area and new tasks to the system's settings and set the area's tasks
   *  (o.tasks; all of them -> no areaTasks key). The settings row is read fresh from the server first and
   *  merged into (another device may have added areas since the last poll). A task new to the system joins
   *  this area only: other areas keep the tasks they had. Rejects when the row could not be read or written. */
  async function saveArea(sys, o) {
    if (!ready()) throw new Error(XWAIT);
    var area = String(o.area || '').trim();
    if (!area) throw new Error('ไม่มีชื่อพื้นที่');
    var row = cfgRow(sys), fresh = row;
    if (row) { var g = await DB.collection('x_drcfg').doc(row.id).get(); if (g.exists) fresh = Object.assign({ id: row.id }, g.data()); }
    var c = cfgFrom(fresh);
    var areas = c.areas.slice(), tasks = c.tasks.slice(), at = Object.assign({}, c.areaTasks);
    (o.newTasks || []).forEach(function (t) { t = String(t).trim(); if (t && tasks.indexOf(t) < 0) tasks.push(t); });
    if (tasks.length > c.tasks.length) {                 // other areas with "all tasks" keep the old set, not the new column
      c.areas.forEach(function (a) { if (a !== area && !Array.isArray(at[a])) at[a] = c.tasks.slice(); });
    }
    if (areas.indexOf(area) < 0) areas.push(area);
    var own = tasks.filter(function (t) { return (o.tasks || []).indexOf(t) >= 0; });
    if (own.length === tasks.length) delete at[area]; else at[area] = own;
    await writeCfg(sys, { type: 'cfg', projectId: S.pid, system: sys, areas: areas, tasks: tasks, areaTasks: at });
    if (sys === S.sys) rebaseDraftAdd(c.areas.indexOf(area) < 0 ? [area] : [], tasks.slice(c.tasks.length));
  }
  /** an unsaved ตั้งค่า draft of the system takes what the zone sheet just added (its area, its new tasks) at the end,
   *  so saving the draft later does not drop them */
  function rebaseDraftAdd(newAreas, newTasks) {
    var d = S.cfgDraft; if (!d) return;
    var add = function (txt, items) {
      var mine = String(txt || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
      items.forEach(function (x) { if (mine.indexOf(x) < 0) mine.push(x); });
      return mine.join('\n');
    };
    d.areas = add(d.areas, newAreas);
    d.tasks = add(d.tasks, newTasks);
  }
  /** จัดลำดับพื้นที่ → เสร็จ: save the arranged order as cfg.areas only. The settings row is read fresh first
   *  (like saveArea) and areas added there meanwhile are kept, after the arranged ones. Nothing is written when the
   *  order did not change. On failure the grid stays in reorder mode so เสร็จ can be pressed again. */
  async function saveOrder() {
    var R = S.reorder, sys = S.sys;
    if (!R || R.saving) return;
    var LOST = 'บันทึกลำดับพื้นที่ไม่ได้ — ไม่พบการตั้งค่าของระบบนี้ (อาจถูกลบหรือเปลี่ยนชื่อจากเครื่องอื่น) — โหลดหน้าใหม่แล้วลองอีกครั้ง';
    if (!cfgRow(sys)) { S.reorder = null; msg(LOST); render(); return; }
    if (sameList(mergeOrder(R.order, R.start), R.start)) { S.reorder = null; render(); return; }
    if (!ready()) { msg(XWAIT); return; }
    R.saving = true; render();
    try {
      var row = cfgRow(sys), g = row ? await DB.collection('x_drcfg').doc(row.id).get() : null;
      if (!g || !g.exists) { if (S.reorder === R) S.reorder = null; msg(LOST); render(); return; }
      var fresh = Object.assign({ id: row.id }, g.data());
      upsertLocal('x_drcfg', fresh);
      var cur = cfgFrom(fresh).areas, areas = mergeOrder(R.order, cur);
      if (!sameList(areas, cur)) { await writeCfg(sys, { areas: areas }); rebaseDraft(R.start, areas); }
      if (S.reorder === R) S.reorder = null;
      msg('บันทึกลำดับพื้นที่แล้ว ✓', true);
    } catch (e) {
      R.saving = false;
      msg('บันทึกลำดับพื้นที่ไม่สำเร็จ' + (e && e.code === 'OFFLINE' ? ' — เชื่อมต่อระบบไม่ได้' : '') + ' — กด “เสร็จ” เพื่อลองอีกครั้ง');
    }
    render();
  }
  /** an unsaved ตั้งค่า draft takes the saved order: areas it removed stay out, areas it added stay at the end
   *  (an area new since the mode began, unknown to the draft, is kept) */
  function rebaseDraft(start, areas) {
    var d = S.cfgDraft; if (!d) return;
    var mine = String(d.areas || '').split('\n').map(function (x) { return x.trim(); }).filter(Boolean);
    var kept = areas.filter(function (a) { return mine.indexOf(a) >= 0 || start.indexOf(a) < 0; });
    d.areas = kept.concat(mine.filter(function (a) { return kept.indexOf(a) < 0; })).join('\n');
  }
  /** move grid row d before row b (null: to the end) by moving the rows around it — d itself stays in the
   *  document, so the pointer capture of its handle is not lost */
  function placeRow(d, b) {
    var tb = d.parentNode, rows = [].slice.call(tb.children), i = rows.indexOf(d), j = b ? rows.indexOf(b) : rows.length, k;
    if (j > i) { for (k = i + 1; k < j; k++) tb.insertBefore(rows[k], d); }
    else if (j < i) { var after = d.nextSibling; for (k = j; k < i; k++) tb.insertBefore(rows[k], after); }
  }
  function dragEnd(e) {
    if (!DRAG || e.pointerId !== DRAG.id) return;
    var tr = DRAG.tr; DRAG = null;
    tr.classList.remove('drag');
    if (S.reorder && tr.parentNode) S.reorder.order = [].slice.call(tr.parentNode.querySelectorAll('tr[data-area]')).map(function (r) { return r.dataset.area; });
    if (S.stale) { S.stale = false; render(); }
  }
  async function addIssue(btn) {
    var tx = S.newIss.text.trim();
    if (!tx) { var i = document.querySelector('[data-f="is:text"]'); if (i) i.focus(); return; }
    if (!ready()) { msg(XWAIT); return; }
    var no = sysIssues().reduce(function (m, i) { return Math.max(m, +i.no || 0); }, 0) + 1;
    var body = { projectId: S.pid, system: S.sys, no: no, text: tx, owner: S.newIss.owner.trim(), opened: S.form.date || today(), status: 'open', closedAt: '' };
    btn.disabled = true;
    try {
      var r = await DB.collection('x_issues').add(body);
      upsertLocal('x_issues', Object.assign({ id: r.id }, body));
      S.newIss = { text: '', owner: '' };
      render();
    } catch (e) { btn.disabled = false; msg('เพิ่มปัญหาไม่สำเร็จ: ' + ((e && e.message) || '')); }
  }
  async function patchIssue(id, patch) {
    if (!ready()) { msg(XWAIT); return; }
    try {
      await DB.collection('x_issues').doc(id).update(patch);
      var r = S.rows.x_issues.filter(function (x) { return x.id === id; })[0];
      if (r) Object.assign(r, patch);
      render();
    } catch (e) { msg('บันทึกไม่สำเร็จ: ' + ((e && e.message) || '')); }
  }
  /* ---------------- แบบ plan actions ---------------- */
  function planErr(e, what) {
    var c = e && e.code;
    if (c === 'OFFLINE') return 'เชื่อมต่อไม่ได้ — ยัง' + what + 'ไม่สำเร็จ ลองอีกครั้ง';
    if (c === 'AUTH') return 'การเข้าสู่ระบบหมดอายุ — เข้าสู่ระบบอีกครั้งแล้วลองใหม่';
    return what + 'ไม่สำเร็จ: ' + ((e && e.message) || '');
  }
  async function choosePlanFile(file) {
    if (!file) return;
    var pdf = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name);
    resetPlan();
    S.plan.add = { file: file, pdf: pdf, pages: pdf ? 0 : 1, page: 1, name: file.name.replace(/\.[^.]+$/, ''), busy: pdf ? 'กำลังเปิด PDF…' : '' };
    S.note = { t: '', ok: true }; render();
    if (!pdf) return;
    try {
      var n = await DRP.pdfPageCount(file);
      if (S.plan.add && S.plan.add.file === file) { S.plan.add.pages = n; S.plan.add.busy = ''; }
    } catch (e) {
      if (S.plan.add && S.plan.add.file === file) resetPlan();
      msg(e.message);
    }
    render();
  }
  async function uploadPlan() {
    var a = S.plan.add;
    if (!a || a.busy) return;
    if (!ready()) { msg(XWAIT); return; }
    var pid = S.pid, sys = S.sys, name = String(a.name || '').trim() || a.file.name.replace(/\.[^.]+$/, '') || 'แบบ';
    var step = function (t) { a.busy = t; if (S.plan.add === a) render(); };
    try {
      if (!a.up) {                                       // a retry after a failed row write reuses the uploaded file
        step('กำลังแปลงไฟล์…');
        var blob = a.pdf ? await DRP.pdfPageToBlob(a.file, a.page) : await DRP.imageFileToBlob(a.file);
        if (blob.size > DRP.maxBytes || ['image/jpeg', 'image/png'].indexOf(blob.type) < 0) throw new Error('ไฟล์ต้องเป็น JPG/PNG ไม่เกิน 4 MB');
        var sz = await DRP.imageSize(blob);
        step('กำลังอัปโหลด…');
        var r = await GDB.files.upload('plan', blob, { projectId: pid, system: sys, name: name });
        // cache it before the editor opens (so it reads the cache), but never wait long: a hung
        // IndexedDB must not hold up the upload — the editor then downloads the plan instead
        await Promise.race([DRP.cachePut(r.id, blob).catch(function () {}), new Promise(function (res) { setTimeout(res, 1500); })]);
        a.up = { fileId: r.id, w: sz.w, h: sz.h };
      }
      step('กำลังบันทึก…');
      // A retry after an ambiguous failure (the server may have written the row) must not add a twin:
      // reuse the id picked the first time, and stop if a row for this file already arrived.
      var have = mine('x_drcfg').filter(function (r) { return r.type === 'plan' && r.fileId === a.up.fileId; })[0];
      var id = have ? have.id : a.up.rowId || (a.up.rowId = freshId('p', pid + '|' + sys + '|' + a.up.fileId, 'x_drcfg'));
      if (!have) {
        var body = { type: 'plan', projectId: pid, system: sys, name: name, fileId: a.up.fileId, w: a.up.w, h: a.up.h, zones: [] };
        await DB.collection('x_drcfg').doc(id).set(body);
        upsertLocal('x_drcfg', Object.assign({ id: id }, body));
      }
      if (a.pdf) DRP.closePdf(a.file);
      if (S.plan.add === a) { S.plan.add = null; S.plan.open = id; }
      msg('เพิ่มแบบแล้ว ✓ — แตะ “+ วาดโซน” เพื่อวาดโซน', true);
    } catch (e) {
      a.busy = '';
      msg(planErr(e, 'อัปโหลด'));
    }
    render();
  }
  async function renamePlan() {
    var R = S.plan.ren, name = R && String(R.name || '').trim();
    if (!R) return;
    if (!name) { var i = document.querySelector('[data-f="pl:ren"]'); if (i) i.focus(); return; }
    if (!ready()) { msg(XWAIT); return; }
    try {
      await DB.collection('x_drcfg').doc(R.id).update({ name: name });
      var r = S.rows.x_drcfg.filter(function (x) { return x.id === R.id; })[0]; if (r) r.name = name;
      S.plan.ren = null; msg('เปลี่ยนชื่อแล้ว ✓', true);
    } catch (e) { msg(planErr(e, 'เปลี่ยนชื่อ')); }
    render();
  }
  async function deletePlan(id) {
    var p = planRow(id);
    S.plan.del = null;
    if (!p) { render(); return; }
    if (!ready()) { msg(XWAIT); return; }
    if (defectsOn()) {                                   // a drawing that still carries defects stays (their pins live on it)
      if (!S.defLoaded) { msg(XWAIT); render(); return; }
      var nd = DFC.filter(S.defects, { planId: id }).length;
      if (nd) { msg('แบบนี้มี defect ' + nd + ' รายการ — ย้ายหรือลบ defect ก่อน'); render(); return; }
    }
    var note = 'ลบแบบแล้ว ✓';
    try {                                                // the row first: the server keeps a drawing that has defects (FORBIDDEN
      await DB.collection('x_drcfg').doc(id).delete();   // {n, msg}), and then its file must stay too
      S.rows.x_drcfg = S.rows.x_drcfg.filter(function (x) { return x.id !== id; });
    } catch (e) {
      msg(e && e.code === 'FORBIDDEN' && e.data && e.data.msg ? e.data.msg : planErr(e, 'ลบ')); render(); return;
    }
    try {
      if (p.fileId) await GDB.files.del(p.fileId);
    } catch (e) {
      if (e.code === 'OFFLINE' || e.code === 'AUTH') note = 'ลบแบบแล้ว ✓ (ไฟล์ใน Drive ยังอยู่)';
      else if (e.code === 'FORBIDDEN') note = 'ลบแบบแล้ว ✓ (ไฟล์ใน Drive ลบได้เฉพาะคนอัปโหลดหรือผู้ดูแล)';
    }                                                    // NOTFOUND: the file is already gone
    if (p.fileId) DRP.cacheDel(p.fileId);
    msg(note, true);
    render();
  }
  /** Zone edits: one write at a time per plan, always the newest zones. */
  function saveZones(id, zones) {
    var q = zq[id] || (zq[id] = { busy: false, next: null });
    q.next = zones;
    if (!q.busy) pumpZones(id, q);
  }
  async function pumpZones(id, q) {
    q.busy = true;
    while (q.next) {
      var z = q.next; q.next = null;
      if (!ready()) { q.next = z; msg(XWAIT); break; }
      msg('กำลังบันทึกโซน…', true);
      try {
        await DB.collection('x_drcfg').doc(id).update({ zones: z });
        var r = S.rows.x_drcfg.filter(function (x) { return x.id === id; })[0]; if (r) r.zones = z;
        if (!q.next) msg('บันทึกโซนแล้ว ✓', true);
      } catch (e) {
        if (!q.next) q.next = z;                         // kept: sent with the next edit
        msg(planErr(e, 'บันทึกโซน') + ' — แก้โซนอีกครั้งเพื่อบันทึกใหม่');
        break;
      }
    }
    q.busy = false;
  }
  async function copyText(txt) {
    try { await navigator.clipboard.writeText(txt); return true; } catch (e) {}
    var ta = $('#drtext'); if (!ta) return false;
    var box = ta.closest('details'); if (box && !box.open) { box.open = true; S.lineOpen = true; }
    ta.removeAttribute('readonly'); ta.focus(); ta.select();
    var ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
    ta.setAttribute('readonly', ''); return ok;
  }

  /* ---------------- รูปแนบ (x_daily.photos) ---------------- */
  function photos() { return (S.form && Array.isArray(S.form.photos)) ? S.form.photos : []; }
  function phThumbHtml(id) {
    var t = phThumbs[id];
    return t && t.url ? '<img alt="" src="' + esc(t.url) + '">' : '<span class="shph">' + (t && t.fail ? esc(t.fail) : 'กำลังโหลดรูป…') + '</span>';
  }
  function photosHtml() {
    var list = photos(), a = S.att, full = list.length >= MAX_PH;
    var cards = list.map(function (p, i) {
      var id = esc(p.fileId), ask = S.phDel === p.fileId;
      return '<div class="phcard" data-ph="' + id + '"><span class="phthumb">' + phThumbHtml(p.fileId) + '</span>' +
        '<input data-f="phcap:' + id + '" value="' + esc(p.cap) + '" placeholder="คำอธิบายรูป ' + (i + 1) + '" aria-label="คำอธิบายรูป ' + (i + 1) + '" maxlength="200">' +
        (ask ? '<div class="phask"><span class="plask">ลบรูปนี้?</span><button type="button" class="btn danger" data-phdelok="' + id + '">ลบเลย</button><button type="button" class="btn" id="ph_del_x">ยกเลิก</button></div>'
          : '<button type="button" class="btn" data-phdel="' + id + '">ลบรูป</button>') + '</div>';
    }).join('');
    var add;
    if (a) {
      var dis = a.running ? ' disabled' : '';
      add = '<div class="pladd"><span class="hint">ไฟล์: <b>' + esc(a.file.name) + '</b></span>' +
        (a.pdf && a.pages > 1 ? '<label class="f"><span>หน้า</span><select data-f="ph:page"' + dis + '>' +
          Array.from({ length: a.pages }, function (_, i) { return '<option value="' + (i + 1) + '"' + (a.page === i + 1 ? ' selected' : '') + '>หน้า ' + (i + 1) + ' / ' + a.pages + '</option>'; }).join('') + '</select></label>' +
          '<button type="button" class="btn pri" id="ph_up"' + dis + '>แนบหน้านี้</button>' : '') +
        '<button type="button" class="btn" id="ph_add_x"' + dis + '>ยกเลิก</button>' + (a.busy ? '<span class="chip cwait">' + esc(a.busy) + '</span>' : '') + '</div>';
    } else {
      add = '<button type="button" class="btn" id="ph_add"' + (full ? ' disabled' : '') + '>+ แนบรูป (JPG / PNG / PDF)</button>' +
        (full ? '<span class="hint">แนบได้ไม่เกิน ' + MAX_PH + ' รูปต่อรายงาน</span>' : '');
    }
    return (cards ? '<div class="phs">' + cards + '</div>' : '') + '<div class="pl-actions">' + add + '</div>';
  }
  function paintPhotos() { var el = $('#ph_box'); if (el) el.innerHTML = photosHtml(); phThumbsLoad(); }
  /** thumbnails of the open report's photos; drops the ones no longer on it */
  function phThumbsLoad() {
    var ids = photos().map(function (p) { return p.fileId; });
    Object.keys(phThumbs).forEach(function (id) {
      if (ids.indexOf(id) < 0 && !phThumbs[id].busy) { revoke(phThumbs[id]); delete phThumbs[id]; }
    });
    ids.forEach(function (id) {
      if (phThumbs[id]) return;
      var t = phThumbs[id] = { busy: true };
      GDB.files.get(id).then(function (blob) { return DRP.thumb(blob, 360); }).then(function (th) {
        t.url = URL.createObjectURL(th);
      }, function (e) { t.fail = failText(e, 'โหลดรูปไม่ได้'); }).then(function () {
        t.busy = false;
        if (phThumbs[id] !== t) { revoke(t); return; }
        var el = document.querySelector('[data-ph="' + id.replace(/"/g, '\\"') + '"] .phthumb');
        if (el) el.innerHTML = phThumbHtml(id);
      });
    });
  }
  function resetAtt() {
    if (S.att && S.att.pdf) DRP.closePdf(S.att.file);
    S.att = null;
  }
  async function choosePhotoFile(file) {
    if (!file || !S.form) return;
    if (photos().length >= MAX_PH) { msg('แนบรูปได้ไม่เกิน ' + MAX_PH + ' รูปต่อรายงาน — ลบรูปเดิมก่อน'); return; }
    var pdf = /pdf$/i.test(file.type) || /\.pdf$/i.test(file.name);
    if (!pdf && !/^image\//i.test(file.type) && !/\.(jpe?g|png)$/i.test(file.name)) { msg('แนบได้เฉพาะไฟล์ JPG, PNG หรือ PDF'); return; }
    resetAtt();
    var a = S.att = { file: file, pdf: pdf, pages: pdf ? 0 : 1, page: 1, busy: pdf ? 'กำลังเปิด PDF…' : '', key: repKey(S.form.date), running: false };
    S.note = { t: '', ok: true }; paintPhotos();
    if (pdf) {
      try { a.pages = await DRP.pdfPageCount(file); a.busy = ''; }
      catch (e) { if (S.att === a) resetAtt(); msg(e.message); paintPhotos(); return; }
      if (S.att !== a) return;
      if (a.pages > 1) { paintPhotos(); return; }        // choose the page first
    }
    uploadPhoto();
  }
  /** convert -> upload to Drive -> add {fileId, cap} to the report and save it at once */
  async function uploadPhoto() {
    var a = S.att;
    if (!a || a.running || !S.form) return;
    if (!ready()) { msg(XWAIT); return; }
    var pid = S.pid, sys = S.sys, date = S.form.date;
    var step = function (t) { a.busy = t; if (S.att === a) paintPhotos(); };
    a.running = true;
    try {
      step('กำลังแปลงไฟล์…');
      var blob = a.pdf ? await DRP.pdfPageToBlob(a.file, a.page) : await DRP.imageFileToBlob(a.file);
      if (blob.size > DRP.maxBytes || ['image/jpeg', 'image/png'].indexOf(blob.type) < 0) throw new Error('ไฟล์ต้องเป็น JPG/PNG ไม่เกิน 4 MB');
      step('กำลังอัปโหลด…');
      var r = await GDB.files.upload('drphoto', blob, { projectId: pid, system: sys, name: 'photo ' + date });
      var th = null; try { th = await DRP.thumb(blob, 360); } catch (e) {}
      if (S.att === a) resetAtt();
      if (!S.form || repKey(S.form.date) !== a.key || photos().length >= MAX_PH) {   // the report changed (or filled up) meanwhile
        GDB.files.del(r.id).catch(function () {});
        msg('ไม่ได้แนบรูป — เปลี่ยนรายงานระหว่างอัปโหลด หรือมีรูปครบ ' + MAX_PH + ' รูปแล้ว');
        refresh(); return;
      }
      if (th) phThumbs[r.id] = { url: URL.createObjectURL(th) };
      S.form.photos = photos().concat([{ fileId: r.id, cap: '' }]);
      edited(); refresh();
      if (await saveReport(false)) msg('แนบรูปแล้ว ✓', true);
    } catch (e) {
      a.running = false; a.busy = '';
      if (S.att === a && !(a.pdf && a.pages > 1)) resetAtt();   // a PDF page choice stays for a retry
      msg(planErr(e, 'แนบรูป'));
      paintPhotos();
    }
  }
  /** take the photo off the report, save, then trash its Drive file (never a reference to a deleted file) */
  async function deletePhoto(id) {
    S.phDel = null;
    if (!S.form) return;
    if (!ready()) { msg(XWAIT); return; }
    S.form.photos = photos().filter(function (p) { return p.fileId !== id; });
    edited(); paintPhotos();
    if (!(await saveReport(false))) return;             // the edit stays pending; the file is kept
    var note = 'ลบรูปแล้ว ✓';
    try { await GDB.files.del(id); }
    catch (e) {                                          // FORBIDDEN (someone else's upload) / NOTFOUND: done
      if (!e || (e.code !== 'FORBIDDEN' && e.code !== 'NOTFOUND')) note = 'ลบรูปออกจากรายงานแล้ว ✓ (ไฟล์ใน Drive ยังอยู่)';
    }
    msg(note, true);
  }

  /* ---------------- ภาพรวม ---------------- */
  var ISO = function (d) { return d.toLocaleDateString('sv-SE'); };
  function addDays(iso, n) { var p = iso.split('-'); return ISO(new Date(+p[0], +p[1] - 1, +p[2] + n)); }
  /** zone / cell colour of a % (no value: no fill) — the same scale as the painted plan (DRP) */
  function pctFill(p) { return DRP.pctColor(DRP.shownPct(p)) || ''; }
  function pctTxt(p) { return p === null ? '-' : Math.round(p) + '%'; }
  function deltaTxt(o, po) {
    var d = o === null || po === null ? null : Math.round(o) - Math.round(po);
    return d === null ? '' : (d >= 0 ? '+' : '') + d + '%';
  }
  var isFinal = function (r) { return (r.status || 'final') === 'final'; };
  /** chart points: every saved (final) report, and the newest report even while it is a draft */
  function chartPoints(reps, c) {
    return reps.filter(function (r, i) { return i === 0 || isFinal(r); }).slice().reverse()
      .map(function (r) { return { date: r.date, pct: DRC.overall(DRC.maskReport(r, c).prog, c), draft: !isFinal(r) }; })
      .filter(function (p) { return p.pct !== null && /^\d{4}-\d\d-\d\d$/.test(p.date); });
  }
  function chartSvg(pts) {
    if (!pts.length) return '<p class="hint">ยังไม่มีรายงานที่มีค่าความคืบหน้า</p>';
    var W = 760, H = 230, L = 46, R = 20, T = 16, B = 30, d0 = pts[0].date, span = Math.max(1, DRC.daysBetween(d0, pts[pts.length - 1].date));
    var X = function (d) { return pts.length === 1 ? (L + W - R) / 2 : L + (W - L - R) * DRC.daysBetween(d0, d) / span; };
    var Y = function (v) { return T + (H - T - B) * (1 - Math.max(0, Math.min(100, v)) / 100); };
    var f = function (n) { return Math.round(n * 10) / 10; };
    var g = [0, 25, 50, 75, 100].map(function (v) {
      return '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + f(Y(v)) + '" y2="' + f(Y(v)) + '" class="ovgrid"/><text x="' + (L - 8) + '" y="' + f(Y(v) + 4) + '" text-anchor="end" class="ovax">' + v + '%</text>';
    }).join('');
    var lab = pts.length > 2 ? [pts[0], pts[Math.floor((pts.length - 1) / 2)], pts[pts.length - 1]] : pts;
    var xl = lab.map(function (p, i) {
      var anc = lab.length === 1 ? 'middle' : i === 0 ? 'start' : i === lab.length - 1 ? 'end' : 'middle';
      return '<text x="' + f(X(p.date)) + '" y="' + (H - 8) + '" text-anchor="' + anc + '" class="ovax">' + esc(DRC.fmtDate(p.date)) + '</text>';
    }).join('');
    var line = pts.length > 1 ? '<polyline class="ovline" points="' + pts.map(function (p) { return f(X(p.date)) + ',' + f(Y(p.pct)); }).join(' ') + '"/>' : '';
    var dots = pts.map(function (p) {
      return '<circle class="ovdot' + (p.draft ? ' draft' : '') + '" cx="' + f(X(p.date)) + '" cy="' + f(Y(p.pct)) + '" r="5" data-date="' + esc(p.date) + '" data-pct="' + f(p.pct) + '">' +
        '<title>' + esc(DRC.fmtDate(p.date)) + ' — ' + pctTxt(p.pct) + (p.draft ? ' (ร่าง)' : '') + '</title></circle>';
    }).join('');
    var last = pts[pts.length - 1];
    var end = '<text x="' + f(Math.min(X(last.date), W - R)) + '" y="' + f(Math.max(12, Y(last.pct) - 10)) + '" text-anchor="end" class="ovval">' + pctTxt(last.pct) + '</text>';
    return '<svg id="ov_chart" class="ovchart" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="ภาพรวม % รายวัน">' + g + xl + line + dots + end + '</svg>' +
      (pts.some(function (p) { return p.draft; }) ? '<p class="hint">จุดกลวง = ร่างที่ยังไม่บันทึกรายงาน</p>' : '');
  }
  function legendHtml() {
    var C = DRP.PC;
    return '<div class="ovleg">' + [[C.zero, '0%'], [C.low, '1–49%'], [C.mid, '50–99%'], [C.done, '100%']].map(function (c) {
      return '<span><i style="background:' + c[0] + '"></i>' + c[1] + '</span>';
    }).join('') + '<span><i class="none"></i>ไม่มีข้อมูล</span></div>';
  }
  function overBar() {
    return '<div class="ovbar">' + (S.sys ? '<button type="button" class="chipb' + (S.ovAll ? '' : ' on') + '" data-ov="sys">ระบบ ' + esc(S.sys) + '</button>' : '') +
      '<button type="button" class="chipb' + (S.ovAll || !S.sys ? ' on' : '') + '" data-ov="all">ทุกระบบ</button></div>';
  }
  function issuesHtml() {
    var list = DRC.sortIssues(mine('x_issues'), today());
    if (!list.length) return '<p class="hint">ไม่มีปัญหาค้าง</p>';
    return '<div class="gridwrap"><table class="iss" id="ov_issues"><tr><th>ระบบ</th><th style="width:6%">#</th><th>ปัญหา</th><th style="width:18%">ผู้รับผิดชอบ</th><th style="width:12%">เปิดเมื่อ</th><th style="width:10%">ค้าง (วัน)</th></tr>' +
      list.map(function (x) {
        var i = x.i;
        return '<tr data-ovissue="' + esc(i.id) + '"><td>' + esc(sysName(i.system)) + '</td><td>' + esc(i.no) + '</td><td>' + esc(i.text) + '</td><td>' + esc(i.owner) + '</td><td>' + esc(DRC.fmtDate(i.opened)) +
          '</td><td class="age' + (x.age >= 3 ? ' old' : '') + '">' + (x.age == null ? '' : x.age) + '</td></tr>';
      }).join('') + '</table></div>';
  }
  function labourHtml(reps) {
    var t = today(), days = [];
    for (var k = 13; k >= 0; k--) days.push(addDays(t, -k));
    var rows = days.map(function (d) {
      var r = reps.filter(function (x) { return x.date === d; })[0], m = r ? +r.mpM || 0 : 0, f = r ? +r.mpF || 0 : 0;
      return { d: d, r: r, m: m, f: f, n: m + f };
    });
    var max = Math.max.apply(null, rows.map(function (x) { return x.n; }).concat([1]));
    return '<div class="gridwrap"><table class="ovlab" id="ov_labour"><tr><th style="width:18%">วันที่</th><th style="width:9%">ช</th><th style="width:9%">ญ</th><th style="width:9%">รวม</th><th></th></tr>' +
      rows.map(function (x) {
        return '<tr data-ovday="' + x.d + '"><td>' + esc(DRC.fmtDate(x.d)) + '</td>' + (x.r ? '<td>' + x.m + '</td><td>' + x.f + '</td><td><b>' + x.n + '</b></td>' : '<td colspan="3" class="hint">ไม่มีรายงาน</td>') +
          '<td><span class="ovbarm" style="width:' + Math.round(100 * x.n / max) + '%"></span></td></tr>';
      }).join('') + '</table></div>';
  }
  function sysOverHtml() {
    var reps = reports(S.sys), c = cfgOf(S.sys), last = DRC.maskReport(reps[0] || null, c), prev = DRC.maskReport(reps[1] || null, c), plan = planRows(S.sys)[0] || null;
    if (!last) return '<section class="card"><p class="hint">ระบบ <b>' + esc(S.sys) + '</b> ยังไม่มีรายงาน — เริ่มที่แท็บ “กรอกวันนี้”</p></section><h3>ปัญหาค้าง (ทุกระบบ)</h3>' + issuesHtml();
    var o = DRC.overall(last.prog, c), po = prev ? DRC.overall(prev.prog, c) : null, dt = deltaTxt(o, po), lp = last.prog || {};
    var head = '<section class="card ovhead"><span>ล่าสุด <b>' + esc(DRC.fmtDate(last.date)) + '</b> ' + (isFinal(last) ? '<span class="chip cok">บันทึกแล้ว</span>' : '<span class="chip cwait">ร่าง</span>') + '</span>' +
      '<span class="ovbig">' + pctTxt(o) + '</span>' + (dt ? '<span class="hint">' + dt + ' จากรายงาน ' + esc(DRC.fmtDate(prev.date)) + '</span>' : '') +
      (DRC.stalledCount(last, prev) ? '<span class="chip cwait">ไม่ขยับ ' + DRC.stalledCount(last, prev) + ' รายการ</span>' : '') + '</section>';
    var img = plan ? '<div id="ov_plan" class="ovplan">' + ovPlanHtml() + '</div>' : '<p class="hint">ยังไม่มีแบบ plan ของระบบนี้ — เพิ่มในแท็บ “แบบ plan”</p>';
    var grid = c.areas.length
      ? '<div class="gridwrap"><table class="drg ovt" id="ov_table"><tr><th>พื้นที่</th>' + c.tasks.map(function (t) { return '<th>' + esc(t) + '</th>'; }).join('') + '</tr>' +
        c.areas.map(function (a) {
          var own = DRC.areaTasksOf(c, a);
          return '<tr><td class="area">' + esc(a) + '</td>' + c.tasks.map(function (t) {
            if (own.indexOf(t) < 0) return NA_TD;
            var k = pk(a, t), v = lp[k], bg = pctFill(DRC.pctOf(v));
            return '<td class="ovc' + (bg ? ' fill' : '') + '" data-ovcell="' + esc(k) + '"' + (bg ? ' style="background:' + bg + '"' : '') + '>' + (has(v) ? esc(DRC.fmtV(v)) : '') + '</td>';
          }).join('') + '</tr>';
        }).join('') + '</table></div>' + legendHtml()
      : '<p class="hint">ยังไม่มีรายชื่อพื้นที่ — ตั้งค่าในแท็บ “ตั้งค่า”</p>';
    var hist = '<ul class="ovhist" id="ov_hist">' + reps.slice(0, 90).map(function (r) {
      return '<li><button type="button" class="btn" data-ovopen="' + esc(r.date) + '"><b>' + esc(DRC.fmtDate(r.date)) + '</b><span>' + (isFinal(r) ? 'บันทึกแล้ว' : 'ร่าง') + '</span><span>ภาพรวม ' + pctTxt(DRC.overall(DRC.maskReport(r, c).prog, c)) + '</span>' +
        ((r.photos || []).length ? '<span>รูป ' + r.photos.length + '</span>' : '') + '</button></li>';
    }).join('') + '</ul>';
    return head + '<h3>แบบ plan ระบายสีล่าสุด' + (plan ? ' <span class="hint">' + esc(plan.name || '') + ' · ภาพรวม</span>' : '') + '</h3>' + img +
      '<h3>ภาพรวม % รายวัน</h3><section class="card">' + chartSvg(chartPoints(reps, c)) + '</section>' +
      '<h3>ค่าล่าสุด พื้นที่ × งาน <span class="hint">(' + esc(DRC.fmtDate(last.date)) + ')</span></h3>' + grid +
      '<h3>ปัญหาค้าง (ทุกระบบ · เรียงตามจำนวนวัน)</h3>' + issuesHtml() +
      '<h3>แรงงาน 14 วัน</h3>' + labourHtml(reps) +
      '<h3>รายงานย้อนหลัง <span class="hint">แตะเพื่อเปิดในแท็บกรอก</span></h3>' + hist;
  }
  function allOverHtml() {
    var list = systems();
    if (!list.length) return '<p class="empty">ยังไม่มีระบบในโปรเจกต์นี้ — กด “+ เพิ่มระบบ” ด้านบน</p>';
    return '<div class="ovcards" id="ov_cards">' + list.map(function (s) {
      var reps = reports(s), c = cfgOf(s), last = DRC.maskReport(reps[0] || null, c), prev = DRC.maskReport(reps[1] || null, c), o = last ? DRC.overall(last.prog, c) : null;
      var po = prev ? DRC.overall(prev.prog, c) : null, dt = deltaTxt(o, po), st = last ? DRC.stalledCount(last, prev) : 0;
      var iss = DRC.openIssues(ofSys('x_issues', s)).length;
      return '<button type="button" class="ovcard" data-ovsys="' + esc(s) + '" data-pct="' + (o === null ? '' : Math.round(o)) + '" data-delta="' + esc(dt) + '" data-stalled="' + st + '" data-issues="' + iss + '">' +
        '<span class="ovname">' + esc(s) + '</span><span class="ovbig">' + pctTxt(o) + (dt ? ' <small>(' + dt + ')</small>' : '') + '</span>' +
        '<span class="ovmeta">' + (last ? 'ล่าสุด ' + esc(DRC.fmtDate(last.date)) + (isFinal(last) ? '' : ' (ร่าง)') : 'ยังไม่มีรายงาน') + '</span>' +
        '<span class="ovmeta"><span class="' + (st ? 'chip cwait' : '') + '">ไม่ขยับ ' + st + '</span> · <span class="' + (iss ? 'chip cbad' : '') + '">ปัญหาค้าง ' + iss + '</span></span></button>';
    }).join('') + '</div><h3>ปัญหาค้าง (ทุกระบบ · เรียงตามจำนวนวัน)</h3>' + issuesHtml();
  }
  function overHtml() { return overBar() + (S.sys && !S.ovAll ? sysOverHtml() : allOverHtml()); }
  /** what the latest painted plan is drawn from (null: nothing to draw) */
  function ovWant() {
    if (S.tab !== 'over' || S.ovAll || !S.sys) return null;
    var c = cfgOf(S.sys), reps = reports(S.sys).slice(0, 2).map(function (r) { return DRC.maskReport(r, c); }), last = reps[0], plan = planRows(S.sys)[0], pr = project();
    if (!last || !plan) return null;
    var w = {
      plan: { name: plan.name || '', fileId: plan.fileId, w: plan.w, h: plan.h, zones: clone(plan.zones || []) },
      rep: { system: S.sys, date: last.date, prog: clone(last.prog || {}) }, prev: reps[1] ? { prog: clone(reps[1].prog || {}) } : null,
      meta: { project: pr ? pr.name || '' : '', system: S.sys, date: last.date, cfg: { taskWeights: clone(c.taskWeights) } }
    };
    w.sig = JSON.stringify([w.plan, w.rep, w.prev, w.meta]);
    return w;
  }
  function ovPlanHtml() {
    var w = ovWant();
    if (w && OV.sig === w.sig && OV.url) return '<img id="ov_img" alt="แบบ plan ระบายสีล่าสุด" src="' + esc(OV.url) + '">';
    if (w && OV.sig === w.sig && OV.fail) return '<p class="hint">' + esc(OV.fail) + '</p>';
    return '<p class="hint">กำลังสร้างรูป…</p>';
  }
  /** render the latest painted plan once per change of its inputs; shown at display size (not the 2000px export) */
  async function ovPump() {
    var w = ovWant();
    if (!w || (OV.sig === w.sig && (OV.url || OV.fail)) || OV.busy === w.sig) return;
    var tok = ++OV.tok;
    OV.busy = w.sig; OV.used = true;
    var url = '', fail = '';
    try {
      var img = await DRP.loadPlanImage(w.plan.fileId);
      if (tok !== OV.tok) return;
      var blob = await DRP.renderProgress(img, w.plan, w.rep, w.prev, '*', w.meta);
      if (tok !== OV.tok) return;
      url = URL.createObjectURL(await DRP.thumb(blob, 1400));
    } catch (e) { fail = e && e.code === 'OFFLINE' ? 'โหลดแบบไม่ได้ — ออฟไลน์' : 'สร้างรูปแบบไม่สำเร็จ'; }
    if (tok !== OV.tok) { if (url) URL.revokeObjectURL(url); return; }
    if (OV.url) URL.revokeObjectURL(OV.url);
    OV.url = url; OV.fail = fail; OV.sig = w.sig; OV.busy = '';
    var el = $('#ov_plan'); if (el) el.innerHTML = ovPlanHtml();
    ovPump();                                            // the report may have changed meanwhile
  }
  /** leaving ภาพรวม: drop the image and the decoded plans (iPad memory) */
  function ovClear() {
    if (!OV.used) return;
    if (OV.url) URL.revokeObjectURL(OV.url);
    OV = { tok: OV.tok + 1, sig: '', url: '', fail: '', busy: '', used: false };
    DRP.clearMemory();
  }

  /* ---------------- ส่ง LINE ---------------- */
  var MAX_FILES = 8, THUMB = 360;
  var SH = null;           // the open share dialog
  var fname = function (s) { return String(s).replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_').replace(/\s+/g, ' ').trim(); };
  function shKey() { return 'mep-dr-sharesel-' + S.pid + '-' + S.sys; }
  /** photos attached to the open report: [{fileId, cap}] (x_daily.photos) */
  function reportPhotos() {
    var row = S.base && S.base.exists ? findReport(S.form.date, S.base.id) : null;
    var list = (Array.isArray(S.form.photos) && S.form.photos) || (row && Array.isArray(row.photos) && row.photos) || [];
    return list.filter(function (p) { return p && p.fileId; }).slice(0, MAX_FILES);
  }
  /** everything a plan's image is drawn from; an image whose signature differs from this is stale */
  function shInputs(p) {
    var pr = project(), prev = masked(prevReport());
    var inp = {
      rep: clone(masked(currentReport())), prev: prev ? { prog: clone(prev.prog || {}) } : null, task: SH.task,
      meta: { project: pr ? pr.name || '' : '', system: S.sys, date: S.form.date, cfg: { taskWeights: clone(cfgOf(S.sys).taskWeights) } },
      plan: { name: p.name || '', fileId: p.fileId, w: p.w, h: p.h, zones: clone(p.zones || []) }
    };
    inp.sig = JSON.stringify([inp.plan, inp.task, inp.rep.prog, inp.prev && inp.prev.prog, inp.meta]);
    return inp;
  }
  function shPlanSel() { return SH.plans.filter(function (p) { return SH.sel[p.id] && !SH.fail[p.id]; }); }
  function shPhotoSel() { return SH.photos.filter(function (f) { return SH.phSel[f.fileId] && !(SH.ph[f.fileId] || {}).fail; }); }
  function shCount() { return shPlanSel().length + shPhotoSel().length; }
  /** the Files to send, or null while any ticked image is missing or stale (never send an old image) */
  function shFiles() {
    var out = [], ok = true, seen = {};
    shPlanSel().forEach(function (p) {
      var o = SH.out[p.id];
      if (o && o.sig === shInputs(p).sig) out.push(o.file); else ok = false;
    });
    shPhotoSel().forEach(function (f) { var o = SH.ph[f.fileId]; if (o && o.file) out.push(o.file); else ok = false; });
    if (!ok) return null;
    return out.map(function (f) {                       // same name twice: LINE / Files would overwrite
      var n = f.name, k = 2;
      while (seen[n]) n = f.name.replace(/(\.\w+)$/, ' (' + k++ + ')$1');
      seen[n] = 1;
      return n === f.name ? f : new File([f], n, { type: f.type });
    });
  }
  function shNext() {
    var need = function (p) { var o = SH.out[p.id]; return !SH.fail[p.id] && !(o && o.sig === shInputs(p).sig); };
    return shPlanSel().filter(need)[0] || SH.plans.filter(need)[0] || null;   // ticked first, then thumbnails of the rest
  }
  function shIdle() { return !!SH && !SH.running && !SH.phRunning && !shNext(); }
  function failText(e, what) { return what + (e && e.code === 'OFFLINE' ? ' — ออฟไลน์' : ''); }
  function revoke(o) { if (o && o.url) URL.revokeObjectURL(o.url); }

  function openShare() {
    if (!S.form || !S.sys) return;
    closeShare();
    var plans = planRows(S.sys), photos = reportPhotos(), mem = lsGet(shKey()), n = 0;
    var want = Array.isArray(mem) ? mem : plans.map(function (p) { return p.id; });   // first time: every plan
    SH = { pid: S.pid, sys: S.sys, task: '*', plans: plans, photos: photos, sel: {}, phSel: {}, out: {}, fail: {}, ph: {},
      running: false, phRunning: false, note: '', hint: false, saveFail: '' };
    photos.forEach(function (f) { if (n < MAX_FILES) { SH.phSel[f.fileId] = true; n++; } });   // attachments: sent by default
    plans.forEach(function (p) { if (want.indexOf(p.id) >= 0 && n < MAX_FILES) { SH.sel[p.id] = true; n++; } });
    var d = $('#shdlg');
    if (!d) { d = document.createElement('div'); d.id = 'shdlg'; d.className = 'shdlg'; document.body.appendChild(d); }
    var tasks = cfgOf(S.sys).tasks;
    d.innerHTML = '<div class="shbox" role="dialog" aria-modal="true" aria-labelledby="sh_title">' +
      '<div class="shhead"><b id="sh_title">ส่ง LINE</b><span class="hint">' + esc(S.sys) + ' · ' + esc(DRC.fmtDate(S.form.date)) + '</span><button type="button" class="btn" id="sh_close">ปิด</button></div>' +
      '<div class="shbody"><label class="f shtask"><span>ระบายสีตามงาน</span><select id="sh_task">' +
      [['*', 'ภาพรวม']].concat(tasks.map(function (t) { return [t, t]; })).map(function (o) { return '<option value="' + esc(o[0]) + '">' + esc(o[1]) + '</option>'; }).join('') +
      '</select></label><h4>แบบ plan</h4><div class="shgrid" id="sh_plans"></div>' +
      '<div id="sh_phwrap"' + (photos.length ? '' : ' hidden') + '><h4>รูปแนบ</h4><div class="shgrid" id="sh_photos"></div></div></div>' +
      '<div class="banner" id="sh_hint" role="status" hidden><b>วางข้อความต่อใน LINE</b><span>คัดลอกข้อความรายงานไว้ให้แล้ว — ส่งรูปแล้วกดค้างที่ช่องพิมพ์ใน LINE แล้วเลือกวาง</span></div>' +
      '<div class="shfoot"><div class="shinfo"><span class="chip cwait" id="sh_count"></span><span class="chip" id="sh_saved" role="status"></span><span id="sh_status" role="status"></span><span id="sh_note" role="status"></span></div>' +
      '<div class="shbtns"><button type="button" class="btn" id="sh_copy">คัดลอกข้อความ</button><button type="button" class="btn" id="sh_save">บันทึกรูป</button>' +
      '<button type="button" class="btn line" id="sh_send" disabled>ส่ง LINE</button></div></div></div>';
    d.hidden = false;
    document.body.classList.add('shopen');
    paintShare(); paintStatus(); shPump(); shPhotos();
    flush();                                             // pending edits: saved now (as a draft), state shown in the dialog
  }
  function closeShare() {
    if (!SH) return;
    Object.keys(SH.out).forEach(function (k) { revoke(SH.out[k]); });
    Object.keys(SH.ph).forEach(function (k) { revoke(SH.ph[k]); });
    SH = null;
    DRP.clearMemory();                                   // decoded plans: iPad memory
    var d = $('#shdlg'); if (d) { d.hidden = true; d.innerHTML = ''; }
    document.body.classList.remove('shopen');
  }
  /** report, prev report, plans or zones may have changed: stale images are rebuilt */
  function shareSync() {
    if (!SH) return;
    if (SH.pid !== S.pid || SH.sys !== S.sys || !S.form) { closeShare(); return; }
    SH.plans = planRows(S.sys);
    var ph = reportPhotos(), ids = function (l) { return l.map(function (f) { return f.fileId; }).join('|'); };
    if (ids(ph) !== ids(SH.photos)) {                    // the report's photos changed (attached / deleted / reloaded)
      var keep = ph.map(function (f) { return f.fileId; });
      Object.keys(SH.ph).forEach(function (k) { if (keep.indexOf(k) < 0) { revoke(SH.ph[k]); delete SH.ph[k]; } });
      Object.keys(SH.phSel).forEach(function (k) { if (keep.indexOf(k) < 0) delete SH.phSel[k]; });
      var known = SH.photos.map(function (f) { return f.fileId; });
      SH.photos = ph;
      ph.forEach(function (f) { if (known.indexOf(f.fileId) < 0 && shCount() < MAX_FILES) SH.phSel[f.fileId] = true; });   // new ones: sent by default
      var w = $('#sh_phwrap'); if (w) w.hidden = !ph.length;
      shPhotos();
    } else SH.photos = ph;                               // captions
    paintShare(); shPump();
  }
  function shareTask(t) { if (!SH) return; SH.task = t; paintShare(); shPump(); }
  /** render one plan at a time (iPad canvas memory), ticked ones first */
  async function shPump() {
    var me = SH;
    if (!me || me.running) return;
    me.running = true;
    try {
      for (var p = shNext(); p && SH === me; p = shNext()) {
        var inp = shInputs(p), img;
        try { img = await DRP.loadPlanImage(p.fileId); }
        catch (e) { if (SH !== me) break; me.fail[p.id] = failText(e, 'โหลดแบบไม่ได้'); paintShare(); continue; }
        if (SH !== me) break;
        try {
          var blob = await DRP.renderProgress(img, inp.plan, inp.rep, inp.prev, inp.task, inp.meta);
          if (SH !== me) break;
          var th = await DRP.thumb(blob, THUMB);
          if (SH !== me) break;
          revoke(me.out[p.id]);
          me.out[p.id] = {
            sig: inp.sig, url: URL.createObjectURL(th),
            file: new File([blob], fname(S.sys + ' ' + (p.name || 'plan') + ' ' + inp.meta.date) + '.jpg', { type: 'image/jpeg' })
          };
        } catch (e) {
          if (SH !== me) break;
          me.fail[p.id] = 'สร้างรูปไม่สำเร็จ';
        }
        paintShare();
      }
    } finally {
      me.running = false;
      if (SH === me) { paintShare(); if (shNext()) shPump(); }
    }
  }
  async function shPhotos() {
    var me = SH; if (!me || me.phRunning) return;
    var next = function () { return me.photos.filter(function (f) { return !me.ph[f.fileId]; })[0] || null; };
    me.phRunning = true;
    for (var f = next(); f && SH === me; f = next()) {
      var i = me.photos.indexOf(f), o = {};
      try {
        var blob = await GDB.files.get(f.fileId);
        o.file = new File([blob], fname('รูป ' + (i + 1) + ' ' + S.form.date) + (/png/.test(blob.type) ? '.png' : '.jpg'), { type: blob.type || 'image/jpeg' });
        o.url = URL.createObjectURL(await DRP.thumb(blob, THUMB));
      } catch (e) { revoke(o); o = { fail: failText(e, 'โหลดรูปไม่ได้') }; }
      if (SH !== me) { revoke(o); break; }
      if (me.photos.indexOf(f) < 0) { revoke(o); continue; }   // taken off the report meanwhile
      me.ph[f.fileId] = o;
      paintShare();
    }
    me.phRunning = false;
    if (SH === me) paintShare();
  }
  function cardHtml(attr, id, on, name, o, fail, busy) {
    var th = o && o.url ? '<img alt="" src="' + esc(o.url) + '">' : '<span class="shph">' + esc(fail || (busy ? 'กำลังสร้างรูป…' : '')) + '</span>';
    return '<button type="button" class="shcard' + (on ? ' on' : '') + (fail ? ' bad' : '') + '" role="checkbox" aria-checked="' + (on ? 'true' : 'false') + '" ' + attr + '="' + esc(id) + '"' + (fail ? ' disabled' : '') + '>' +
      '<span class="shthumb">' + th + '</span><span class="shname"><span class="shtick" aria-hidden="true">' + (on ? '✓' : '') + '</span>' + esc(name) + '</span>' +
      (fail ? '<span class="shbad">' + esc(fail) + '</span>' : '') + '</button>';
  }
  function paintShare() {
    var d = $('#shdlg'); if (!SH || !d || d.hidden) return;
    var setHtml = function (el, h) { if (el && el.dataset.h !== h) { el.innerHTML = h; el.dataset.h = h; } };   // keep cards under a finger
    setHtml($('#sh_plans'), SH.plans.length ? SH.plans.map(function (p) {
      var o = SH.out[p.id], fail = SH.fail[p.id];
      return cardHtml('data-shplan', p.id, !!SH.sel[p.id] && !fail, p.name || '(ไม่มีชื่อ)', o, fail, true);
    }).join('') : '<p class="hint">ยังไม่มีแบบ plan ของระบบนี้ — เพิ่มในแท็บ “แบบ plan” · ส่งเฉพาะข้อความได้</p>');
    setHtml($('#sh_photos'), SH.photos.map(function (f, i) {
      var o = SH.ph[f.fileId] || null, fail = o && o.fail;
      return cardHtml('data-shphoto', f.fileId, !!SH.phSel[f.fileId] && !fail, f.cap || 'รูปแนบ ' + (i + 1), o, fail, !o);
    }).join(''));
    var files = shFiles(), n = shCount();
    $('#sh_task').value = SH.task;
    $('#sh_count').textContent = n + '/' + MAX_FILES + ' ไฟล์';
    $('#sh_status').textContent = !files ? 'กำลังสร้างรูป…' : files.length ? 'พร้อมส่ง ' + files.length + ' รูป + ข้อความ' : 'ส่งเฉพาะข้อความ';
    $('#sh_note').textContent = SH.note;
    $('#sh_hint').hidden = !SH.hint;
    $('#sh_send').disabled = !files;
    $('#sh_save').disabled = !files || !files.length;
  }
  function shNote(t) { SH.note = t || ''; paintShare(); }
  function toggle(map, id) {
    if (map[id]) { delete map[id]; SH.note = ''; return true; }
    if (shCount() >= MAX_FILES) { shNote('ส่งได้ครั้งละไม่เกิน ' + MAX_FILES + ' ไฟล์ — เอาอันอื่นออกก่อน'); return false; }
    map[id] = true; SH.note = ''; return true;
  }
  function download(files) {
    files.forEach(function (f) {
      var a = document.createElement('a'), u = URL.createObjectURL(f);
      a.href = u; a.download = f.name; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(u); }, 60000);
    });
  }
  function shared(pr, ok) {
    var me = SH;
    pr.then(function () { if (SH === me) shNote(ok); }, function (e) {
      if (SH !== me || (e && e.name === 'AbortError')) return;      // closed the share sheet
      shNote('แชร์ไม่สำเร็จ: ' + ((e && e.message) || '') + ' — ลอง “บันทึกรูป” แล้วส่งเองใน LINE');
    });
  }
  /**
   * Runs inside the tap: share() must start before any await (Safari user activation).
   * The text is always copied first (LINE often drops the text that comes with files), and
   * sending finishes the day: the report is then saved as final (it stays editable).
   */
  function sendShare() {
    var files = shFiles();
    if (!files) { paintShare(); return; }                // a stale or missing image is never sent
    var text = lineText(), N = navigator, me = SH, can = function (d) { try { return !!(N.canShare && N.canShare(d)); } catch (e) { return false; } };
    var copied = copyText(text);                         // clipboard.writeText starts at once, inside the tap
    SH.hint = files.length > 0;
    var sent = false;
    if (typeof N.share === 'function') {
      if (!files.length) { shared(N.share({ text: text }), 'เปิดหน้าแชร์แล้ว — เลือก LINE'); sent = true; }
      else if (can({ files: files, text: text })) { shared(N.share({ files: files, text: text }), 'เปิดหน้าแชร์แล้ว — เลือก LINE'); sent = true; }
      else if (can({ files: files })) { shared(N.share({ files: files }), 'ส่งรูปแล้ว — วางข้อความต่อใน LINE'); sent = true; }
    }
    if (!sent) {                                         // no Web Share (desktop): download + copy
      if (files.length) download(files);
      copied.then(function (ok) {
        if (SH !== me) return;
        shNote(ok ? (files.length ? 'ดาวน์โหลดรูปแล้ว และคัดลอกข้อความแล้ว ✓' : 'คัดลอกข้อความแล้ว ✓ ไปวางใน LINE ได้เลย') : 'คัดลอกอัตโนมัติไม่ได้ — ใช้กล่องข้อความใต้ฟอร์ม');
      });
    }
    paintShare();
    saveSent(me);
  }
  /** after a send: save the report as final (unless it already is, unchanged) and show the result in the dialog */
  function saveSent(me) {
    me.saveFail = '';
    if (S.form && S.form.status === 'final' && !S.dirty && S.base && S.base.exists && !S.saving) { paintStatus(); return; }
    saveReport(true).then(function (ok) {
      if (SH !== me) return;
      if (!ok) me.saveFail = S.conflict ? 'ส่งแล้ว แต่ยังไม่ได้บันทึก — มีฉบับใหม่กว่าบนระบบ: ปิดหน้านี้แล้วเลือก “โหลดฉบับล่าสุด” หรือ “บันทึกทับ”' : 'ส่งแล้ว แต่ยังบันทึกรายงานไม่สำเร็จ — กด “บันทึกรายงาน” อีกครั้ง';
      paintStatus();
    });
  }
  function saveImages() {
    var files = shFiles(), N = navigator;
    if (!files || !files.length) { paintShare(); return; }
    var ok = false; try { ok = !!(N.canShare && N.canShare({ files: files })); } catch (e) {}
    if (ok && typeof N.share === 'function') shared(N.share({ files: files }), 'เลือก “บันทึกรูป” ในหน้าแชร์');
    else { download(files); shNote('ดาวน์โหลดรูปแล้ว ✓'); }
  }
  function shareClick(b) {
    if (!SH) return;
    var d = b.dataset;
    if (b.id === 'sh_close') { closeShare(); return; }
    if (b.id === 'sh_send') { sendShare(); return; }
    if (b.id === 'sh_save') { saveImages(); return; }
    if (b.id === 'sh_copy') { var me = SH; copyText(lineText()).then(function (ok) { if (SH === me) shNote(ok ? 'คัดลอกข้อความแล้ว ✓' : 'คัดลอกอัตโนมัติไม่ได้ — ใช้กล่องข้อความใต้ฟอร์ม'); }); return; }
    if (d.shplan !== undefined) {
      if (SH.fail[d.shplan]) return;
      if (toggle(SH.sel, d.shplan)) lsSet(shKey(), SH.plans.filter(function (p) { return SH.sel[p.id]; }).map(function (p) { return p.id; }));
      paintShare(); shPump(); return;
    }
    if (d.shphoto !== undefined) {
      if ((SH.ph[d.shphoto] || {}).fail) return;
      toggle(SH.phSel, d.shphoto); paintShare();
    }
  }

  document.addEventListener('input', function (e) {
    var t = e.target, f = t && t.dataset && t.dataset.f;
    if (!f) return;
    if (f === 'newsys') { S.newSys = t.value; return; }
    if (f.indexOf('cf:') === 0 || f.indexOf('cfw:') === 0) {
      if (!S.cfgDraft) S.cfgDraft = cfgDraftNow();
      if (f.indexOf('cfw:') === 0) {
        var wt = f.slice(4), D = S.cfgDraft;
        D.w[wt] = t.value; D.bad = D.bad || {};
        if (t.validity && t.validity.badInput) D.bad[wt] = true; else delete D.bad[wt];
        var ws = $('#cf_wsum'); if (ws) ws.outerHTML = wSumHtml(D); return;
      }
      S.cfgDraft[f.slice(3)] = t.value;
      if (f === 'cf:tasks') { var wb = $('#cf_wts'); if (wb) { S.cfgDraft.bad = {}; wb.innerHTML = wHtml(S.cfgDraft); } }   // one weight per listed task (fresh fields)
      return;
    }
    if (f.indexOf('pw:') === 0) {
      var py = f.slice(3), P = S.pwDraft = pwDraft();
      P.w[py] = t.value;
      if (t.validity && t.validity.badInput) P.bad[py] = true; else delete P.bad[py];
      var ps = $('#pw_sum'); if (ps) ps.outerHTML = pwSumHtml(P); return;
    }
    if (f.indexOf('is:') === 0) { S.newIss[f.slice(3)] = t.value; return; }
    if (f === 'pl:name') { if (S.plan.add) S.plan.add.name = t.value; return; }
    if (f === 'pl:ren') { if (S.plan.ren) S.plan.ren.name = t.value; return; }
    if (!S.form || f === 'date' || f.indexOf('iso:') === 0 || f === 'ph:page') return;
    if (f.indexOf('phcap:') === 0) {
      var id = f.slice(6);
      S.form.photos = photos().map(function (p) { return p.fileId === id ? { fileId: p.fileId, cap: t.value.slice(0, 200) } : p; });
      edited(); return;
    }
    if (f.indexOf('p:') === 0) { setProg(f.slice(2), t.value); return; }
    S.form[f] = t.value; edited();
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'sh_task') { shareTask(t.value); return; }
    if (t.id === 'proj') {
      var id = t.value;
      if (id === '__new') { t.value = S.pid; newProject(); return; }
      switchTo(function () { S.pid = id; lsSet('dr-proj', id || null); S.sys = ''; resetPlan(); S.form = null; S.base = null; if (id && ready()) pickSystem(); });
      return;
    }
    if (t.dataset && t.dataset.f === 'date' && S.form) {
      var d = t.value || today();
      if (d === S.form.date) return;
      switchTo(function () { openReport(d); });
      return;
    }
    if (t.dataset && t.dataset.isowner) patchIssue(t.dataset.isowner, { owner: t.value.trim() });
    if (t.dataset && t.dataset.f === 'pl:page' && S.plan.add) S.plan.add.page = +t.value || 1;
    if (t.dataset && t.dataset.f === 'ph:page' && S.att) S.att.page = +t.value || 1;
    if (t.id === 'ph_file') { var pf = t.files && t.files[0]; t.value = ''; choosePhotoFile(pf); }
    if (t.id === 'pl_file') { var file = t.files && t.files[0]; t.value = ''; choosePlanFile(file); }
  });
  document.addEventListener('toggle', function (e) { if (e.target && e.target.id === 'dr_linebox') S.lineOpen = e.target.open; }, true);
  document.addEventListener('focusin', function (e) {
    var t = e.target, td = t.closest && t.closest('td.cell');
    if (!td) { if (!(t.closest && t.closest('.quick'))) closeQuick(); return; }
    var k = td.dataset.cell;
    if (S.activeCell === k && td.querySelector('.quick')) return;
    closeQuick(); S.activeCell = k;
    td.insertAdjacentHTML('beforeend', quickHtml(S.form.prog[k] || ''));
  });
  document.addEventListener('focusout', function () {
    if (S.stale) setTimeout(function () { if (S.stale && !typing()) { S.stale = false; render(); } }, 0);
  });
  document.addEventListener('pointerdown', function (e) {
    var h = e.target.closest && e.target.closest('[data-drh]');
    if (h) {                                                    // จัดลำดับพื้นที่: drag a row by its ≡ handle only
      if (!S.reorder || S.reorder.saving || DRAG || e.button > 0) return;
      e.preventDefault();
      DRAG = { id: e.pointerId, tr: h.closest('tr') };
      DRAG.tr.classList.add('drag');
      try { h.setPointerCapture(e.pointerId); } catch (x) {}
      return;
    }
    if (!(e.target.closest && e.target.closest('#fillmenu, [data-fillrow], [data-fillcol]'))) closeFill();
    if (e.target.closest && e.target.closest('.quick')) { e.preventDefault(); return; }   // keep the cell focused
    if (!(e.target.closest && e.target.closest('td.cell'))) closeQuick();
  });
  document.addEventListener('pointermove', function (e) {
    if (!DRAG || e.pointerId !== DRAG.id) return;
    e.preventDefault();
    var d = DRAG.tr, before = null;
    [].slice.call(d.parentNode.querySelectorAll('tr[data-area]')).some(function (r) {
      if (r === d) return false;
      var bb = r.getBoundingClientRect();
      if (e.clientY < bb.top + bb.height / 2) { before = r; return true; }
      return false;
    });
    placeRow(d, before);
  });
  document.addEventListener('pointerup', dragEnd);
  document.addEventListener('pointercancel', dragEnd);
  document.addEventListener('lostpointercapture', dragEnd);   // a drag whose pointerup never comes must not freeze the panel
  window.addEventListener('blur', function () { if (DRAG) dragEnd({ pointerId: DRAG.id }); });
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button'); if (!b) return;
    var d = b.dataset;
    if (b.id === 'gdbsignin') { gdbSignIn(); return; }
    if (b.closest('#shdlg')) { shareClick(b); return; }
    if (b.id === 'dr_line') { openShare(); return; }
    if (d.tab) { var tab = d.tab; switchTo(function () { S.tab = tab; closeQuick(); }); return; }
    if (d.sys !== undefined) { var s = d.sys; if (s === S.sys) return; switchTo(function () { S.sys = s; lsSet('dr-sys:' + S.pid, s); S.cfgDraft = null; resetPlan(); S.newIss = { text: '', owner: '' }; S.issOpen = false; openReport(today()); }); return; }
    if (b.id === 'sys_add') { S.addingSys = true; renderChips(); var i = $('#sys_name'); if (i) i.focus(); return; }
    if (b.id === 'sys_add_x') { S.addingSys = false; S.newSys = ''; renderChips(); return; }
    if (b.id === 'sys_add_ok') { addSystem(); return; }
    if (d.fillrow !== undefined || d.fillcol !== undefined) {
      if (S.reorder) return;
      if (d.fillrow !== undefined) openFill(b, 'row', d.fillrow); else openFill(b, 'col', d.fillcol);
      return;
    }
    if (d.fv !== undefined && b.closest('#fillmenu')) {
      var fm = b.closest('#fillmenu');
      var fp = fillCells(fillKeys(fm.dataset.kind, fm.dataset.name), d.fv); closeFill();
      if (fp) showFillUndo(fp);
      return;
    }
    if (d.fillundo !== undefined) {
      doFillUndo();
      return;
    }
    if (d.q !== undefined) {
      var td = b.closest('td.cell'); if (!td || !S.form) return;
      var k = td.dataset.cell; td.querySelector('input').value = d.q; setProg(k, d.q);
      closeQuick(); var inp = td.querySelector('input'); if (inp) inp.blur();
      return;
    }
    if (b.id === 'dr_reorder') {
      if (S.reorder) { saveOrder(); return; }
      var ar = cfgOf(S.sys).areas.slice();
      closeQuick(); S.reorder = { start: ar, order: ar.slice(), saving: false }; S.note = { t: '', ok: true };
      render(); return;
    }
    if (b.id === 'dr_save') {
      b.disabled = true;
      saveReport(true).then(function (ok) { var x = $('#dr_save'); if (x) x.disabled = false; if (!ok && S.conflict) msg('ยังไม่ได้บันทึก — เลือก “โหลดฉบับล่าสุด” หรือ “บันทึกทับ”'); });
      return;
    }
    if (b.id === 'dr_copy') { copyText(lineText()).then(function (ok) { msg(ok ? 'คัดลอกแล้ว ✓ ไปวางใน LINE ได้เลย' : 'คัดลอกอัตโนมัติไม่ได้ — กดค้างที่ข้อความในกล่อง “ดูข้อความที่จะส่ง LINE” แล้วเลือกคัดลอกเอง', ok); }); return; }
    if (b.id === 'dr_new') {
      switchTo(function () {
        var t = today(), had = !!findReport(t);
        openReport(t);
        msg(had ? 'เปิดรายงานวันนี้ที่มีอยู่แล้ว' : 'เริ่มรายงานวันที่ ' + DRC.fmtDate(t) + ' — ดึงค่าล่าสุดมาให้แล้ว แก้เฉพาะช่องที่เปลี่ยน', true);
      });
      return;
    }
    if (b.id === 'dr_cf_load') {
      var row = S.conflict && S.conflict.row; if (!row) return;
      lsSet(pendKey(), null); S.conflict = null; S.dirty = false; loadRow(row); render(); msg('โหลดฉบับล่าสุดแล้ว', true); return;
    }
    if (b.id === 'dr_cf_over') {
      var c = S.conflict; if (!c) return;
      S.base.id = c.row.id; S.base.updatedAt = c.row.updatedAt || ''; S.base.exists = true; S.conflict = null;
      paintConflict();
      saveReport(c.final, true).then(function (ok) { if (ok && !c.final) msg('บันทึกทับแล้ว ✓', true); });
      return;
    }
    if (b.id === 'iss_open') {
      S.issOpen = !S.issOpen; b.setAttribute('aria-expanded', String(S.issOpen));
      var row = document.querySelector('#panel .addrow'); if (row) row.hidden = !S.issOpen;
      if (S.issOpen) { var it = document.querySelector('[data-f="is:text"]'); if (it) it.focus(); }
      return;
    }
    if (b.id === 'is_add') { addIssue(b); return; }
    if (d.isclose) { patchIssue(d.isclose, { status: 'closed', closedAt: (S.form && S.form.date) || today() }); return; }
    if (d.isreopen) { patchIssue(d.isreopen, { status: 'open', closedAt: '' }); return; }
    if (b.id === 'cf_save') { saveCfg(b); return; }
    if (b.id === 'pw_save') { saveProjWeights(b); return; }
    if (b.id === 'pl_add') { $('#pl_file').click(); return; }
    if (b.id === 'pl_add_x') { resetPlan(); render(); return; }
    if (b.id === 'pl_up') { uploadPlan(); return; }
    if (d.pledit) { S.plan.open = d.pledit; S.plan.ren = null; S.plan.del = null; S.note = { t: '', ok: true }; render(); return; }
    if (b.id === 'pl_back') { S.plan.open = null; S.note = { t: '', ok: true }; render(); return; }
    if (d.plren) { var pr = planRow(d.plren); S.plan.ren = pr ? { id: pr.id, name: pr.name || '' } : null; S.plan.del = null; render(); var ri = document.querySelector('[data-f="pl:ren"]'); if (ri) ri.focus(); return; }
    if (b.id === 'pl_ren_x') { S.plan.ren = null; render(); return; }
    if (b.id === 'pl_ren_ok') { renamePlan(); return; }
    if (d.pldel) { S.plan.del = d.pldel; S.plan.ren = null; render(); return; }
    if (b.id === 'pl_del_x') { S.plan.del = null; render(); return; }
    if (b.id === 'pl_del_ok') { deletePlan(S.plan.del); return; }
    if (b.id === 'ph_add') { if (photos().length >= MAX_PH) { msg('แนบรูปได้ไม่เกิน ' + MAX_PH + ' รูปต่อรายงาน — ลบรูปเดิมก่อน'); return; } $('#ph_file').click(); return; }
    if (b.id === 'ph_add_x') { resetAtt(); paintPhotos(); return; }
    if (b.id === 'ph_up') { uploadPhoto(); return; }
    if (d.phdel) { S.phDel = d.phdel; paintPhotos(); return; }
    if (b.id === 'ph_del_x') { S.phDel = null; paintPhotos(); return; }
    if (d.phdelok) { deletePhoto(d.phdelok); return; }
    if (d.ov) { S.ovAll = d.ov === 'all'; if (S.ovAll) ovClear(); render(); return; }   // ทุกระบบ shows no plan image
    if (d.ovsys !== undefined) { var os = d.ovsys; switchTo(function () { S.sys = os; S.ovAll = false; lsSet('dr-sys:' + S.pid, os); S.cfgDraft = null; resetPlan(); S.newIss = { text: '', owner: '' }; S.issOpen = false; openReport(today()); }); return; }
    if (d.ovopen) { var od = d.ovopen; switchTo(function () { S.tab = 'today'; openReport(od); window.scrollTo(0, 0); }); return; }
  });
  /** the editable cell inputs of the % grid as a matrix [row][col] (null for a masked cell) */
  function gridMatrix() {
    return [].slice.call(document.querySelectorAll('table.drg:not(.ovt) tr[data-area]')).map(function (tr) {
      return [].slice.call(tr.children).slice(1).map(function (td) { var i = td.querySelector && td.querySelector('input[data-f^="p:"]'); return i && !i.disabled ? i : null; });
    });
  }
  function gridGo(input, dir) {
    var M = gridMatrix(), r = -1, c = -1, x, y;
    M.forEach(function (row, i) { row.forEach(function (el, j) { if (el === input) { r = i; c = j; } }); });
    if (r < 0) return false;
    var tgt = null;
    if (dir === 'down') {
      for (y = r + 1; y < M.length && !tgt; y++) if (M[y][c]) tgt = M[y][c];
      for (x = c + 1; x < M[0].length && !tgt; x++) for (y = 0; y < M.length && !tgt; y++) if (M[y][x]) tgt = M[y][x];
    } else if (dir === 'up') {
      for (y = r - 1; y >= 0 && !tgt; y--) if (M[y][c]) tgt = M[y][c];
    } else if (dir === 'right') {
      for (x = c + 1; x < M[r].length && !tgt; x++) if (M[r][x]) tgt = M[r][x];
    } else {
      for (x = c - 1; x >= 0 && !tgt; x--) if (M[r][x]) tgt = M[r][x];
    }
    if (!tgt) return false;
    tgt.focus(); JUST = tgt; try { tgt.select(); } catch (x2) {}
    return true;
  }
  var JUST = null;                                        // a grid cell just entered: typing replaces its value
  document.addEventListener('focusin', function (e) {
    var t = e.target;
    if (t && t.dataset && t.dataset.f && t.dataset.f.indexOf('p:') === 0) { JUST = t; if (window.matchMedia && matchMedia('(pointer:fine)').matches) { try { t.select(); } catch (x) {} } } else JUST = null;
  });
  document.addEventListener('mouseup', function (e) { if (JUST && e.target === JUST) { e.preventDefault(); } });
  document.addEventListener('input', function (e) { if (e.target === JUST) JUST = null; }, true);
  document.addEventListener('keydown', function (e) {
    var gt = e.target, gf = gt && gt.dataset && gt.dataset.f;
    if (e.key === 'Escape' && document.getElementById('fillmenu')) { closeFill(); return; }
    if (gf && gf.indexOf('p:') === 0 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      var dir = null, atStart = gt.selectionStart === 0 && gt.selectionEnd === 0, atEnd = gt.selectionStart === gt.value.length && gt.selectionEnd === gt.value.length, was = JUST === gt;
      if (e.key === 'Enter' || e.key === 'ArrowDown') dir = 'down';
      else if (e.key === 'ArrowUp') dir = 'up';
      else if (e.key === 'ArrowRight' && !e.shiftKey && (atEnd || was)) dir = 'right';
      else if (e.key === 'ArrowLeft' && !e.shiftKey && (atStart || was)) dir = 'left';
      else if (e.key === 'Tab') dir = e.shiftKey ? 'left' : 'right';
      if (dir) {
        if (gridGo(gt, dir)) e.preventDefault();
        else if (e.key === 'Enter') e.preventDefault();
        return;
      }
    }
    if (e.key === 'Escape' && SH) { closeShare(); return; }
    if (e.key === 'Enter' && e.target && e.target.id === 'sys_name') { e.preventDefault(); addSystem(); }
    if (e.key === 'Enter' && e.target && e.target.dataset && e.target.dataset.f === 'pl:ren') { e.preventDefault(); renamePlan(); }
  });

  /* ---------------- sign-in (same gate as the form app) ---------------- */
  var UI = { gate: null, bar: null, done: new WeakSet() };
  function gBtn(box) { if (!box || UI.done.has(box)) return; UI.done.add(box); try { GDB.renderButton(box); } catch (e) {} }
  function gate(show, text, googleBtn) {
    var g = UI.gate;
    if (!g && show) {
      g = UI.gate = document.createElement('div'); g.id = 'gdbgate';
      g.innerHTML = '<div class="lmcard"><img alt=""><h3>TEPUIA 75</h3><p class="sub">Daily Report</p><button type="button" class="btn pri" id="gdbsignin">เข้าสู่ระบบด้วย Google</button><div id="gdbgbtn"></div><p class="err" id="gdbmsg"></p><a id="gatehome" href="./" style="display:inline-block;margin-top:10px;min-height:44px;line-height:44px;padding:0 12px;color:inherit;opacity:.8;text-decoration:underline">⌂ กลับหน้าแรก</a></div>';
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
    renderTabs();
    if (!C.execUrl || !C.clientId || !window.GDB) {
      $('#panel').innerHTML = '<p class="empty">หน้านี้ใช้กับระบบ Google ของทีมเท่านั้น — ยังไม่ได้ตั้งค่า (site/config.js)</p>';
      return;
    }
    DB = GDB.db();
    USERMENU.mount($('#who'), {   // name + sign-out: unsent edits are pushed first; else the confirm prompt
      beforeSignOut: async function () { if (S.dirty || S.saving) await flush(); return !(S.dirty || S.saving); },
      afterSignOut: function () { leaving = true; location.reload(); }
    });
    $('#dashlink').hidden = false;                      // the meeting dashboard (gdb mode only, like this page)
    $('#defectlink').hidden = false;                    // the Defect page (gdb mode only)
    ['#dashlink', '#defectlink', '#homelink'].forEach(function (sel) {  // Dashboard, Defect and หน้าแรก: save pending edits first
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
        COLS.forEach(function (c) { S.loaded[c] = false; }); S.projLoaded = false;
        gate(true, 'บัญชีนี้ยังไม่ได้รับอนุญาต — ติดต่อผู้ดูแล', true); render();
      }
    });
    var was = GDB.status();
    GDB.onStatus(function (s) { if (s === 'ok' && was === 'offline' && S.dirty) schedule(); was = s; });
    GDB.init({ execUrl: C.execUrl, clientId: C.clientId, pollMs: C.pollMs }).then(gdbSignIn, function () {
      gate(true, 'โหลดระบบเข้าสู่ระบบของ Google ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วรีเฟรชหน้านี้');
    });
  }

  /* Hook for the share step (Task 5): read-only view of the open report + its LINE text. */
  window.DR = {
    state: function () {
      return { pid: S.pid, sys: S.sys, form: S.form && clone(S.form), prev: prevReport(), cfg: cfgOf(S.sys), issues: sysIssues(), project: project(), saved: !!(S.base && S.base.exists) && !S.dirty };
    },
    lineText: lineText,
    shareSlot: function () { return $('#dr_share_slot'); },
    planEditor: function () { return ed; },
    share: { state: function () { return { open: !!SH, idle: shIdle(), ready: !!(SH && shFiles()) }; } },
    _S: S                                                // tests / debugging
  };
  boot();
})();
