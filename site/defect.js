/* Defect page (defect.html) on the Google backend (GDB, site/gdb.js): defects pinned on a project's drawings.
 * Data: x_defects rows (read with db().collection('defects'), written ONLY with GDB.defects.add/edit/act — the server state
 *       machine in Code.gs); drawings and systems from x_drcfg ({type:'plan'} rows, settings rows); pure logic in DFC
 *       (defect-core.js); the drawing viewer is DFP.PinView (defect-plan.js).
 * Views: แบบ (drawing + pins, #df_stage) and รายการ (#df_list: table on PC, cards below 1000 px). The filters (#f_area #f_sys
 *       #f_asg [data-fst] #f_over #f_q, and #df_plan in รายการ) apply to both; counts per status in #df_counts [data-cnt].
 * Side panel #df_side: the add sheet #df_sheet (after + เพิ่ม defect → tap the spot) or the defect card #df_card[data-id]
 *       (photos, info, log, actions #c_fixed #c_close #c_reject #c_reopen #c_del #c_edit; note box #c_note; edit form #e_*;
 *       queued-STALE bar #c_stale: #c_retry (shows the latest) then #c_resend (sends against it) / #c_drop).
 * Writes go through a per-user op queue persisted in localStorage `defect-pend@<email>`:
 *       [{opId, kind:'add'|'edit'|'act', id, args, rev, label, at, pid, prev, u, queued?, stale?:{rev, chain?, over?}, fail?:{code, why}}]
 *       Tabs of one user share it: saveQ() is read-merge-write by opId (newer u wins; u = when a tab last changed the op), a
 *       finished op (sent / dropped) is removed via tombstones `defect-done@<email>`, other tabs' writes are merged on the
 *       `storage` event; one tab sends at a time (Web Lock `defect-send@<email>`, else a localStorage lease
 *       `defect-lease@<email>` of 30 s renewed every 10 s) and one tab uploads a given photo (lock `defect-up@...:<lid>`).
 *       prev = the previous queued op on the same defect; an op goes on its chained rev only behind a prev sent as is (see taint).
 *       args: add [row] · edit [patch] · act [act, data]. rev = the defect's rev the user saw (add: 0). A photo change is an
 *       edit whose patch is {ph: {before|after: {add:[photo], remove:[fileId|lid]}}}, sent as the LATEST server list + added
 *       − removed, so a colleague's photos stay. Ops run in order; an op waits for earlier ops of the same defect and for its
 *       photos. Photos are {fileId, cap}; one not uploaded yet is {fileId:'', cap, lid} — its blob is kept in IndexedDB
 *       'defect-photos' (key p:<email>:<lid>; downloaded thumbnails f:<email>:<fileId>) and uploaded (GDB.files kind
 *       'drphoto', JPEG <= 1400 px, 2 at a time); `defect-ph@<email>` maps lid -> fileId once uploaded. A blob is deleted
 *       only after its op was sent, or when the user cancels the op (ยกเลิก), and no op of any tab still holds it.
 *       Downloaded photos are a cache of at most 150 per user (LRU, use times in `defect-fc@<email>`); pending blobs are never
 *       evicted. A pending blob IndexedDB refuses (full) -> `เก็บรูปในเครื่องไม่ได้ — พื้นที่เต็ม ส่งรูปนี้ตอนออนไลน์ก่อนปิดหน้า`,
 *       the photo is {mem:true} (only this tab's memory; leaving the page asks first until it is uploaded).
 *       Shown rows = server rows + the queued ops applied on top (a queued add shows as D-?, 'ยังไม่ซิงก์').
 *       Results: OFFLINE -> kept (queued), retried. STALE -> the latest row is loaded first: if it already shows the op (a
 *       committed write whose reply was lost) the op is done; an op made just now online that carries a photo is re-based on
 *       the latest and sent again (later ops of that defect then re-confirm, see taint); an edit whose form is still open on
 *       screen -> dropped + `มีคนแก้รายการนี้แล้ว — โหลดฉบับล่าสุดให้แล้ว`, the form keeps what was typed; EVERY other op (a
 *       closed form, a move, an act, a queued op) -> kept with stale and the red bar: ลองอีกครั้ง shows the latest,
 *       ส่งอีกครั้ง then sends against it. BAD / FORBIDDEN on a queued op -> kept with fail (bar with ยกเลิก only); on an op
 *       made just now -> dropped + message. Another account signing in on the tab reloads the page.
 * Sign-in offline (a reload without network): the gate says `เชื่อมต่อระบบไม่ได้ …` (+ `รายการที่ยังไม่ซิงก์ยังอยู่ในเครื่อง` when
 *       the last user of the page, `defect-who`, has queued ops) and signs in again by itself on `online` and every 30 s.
 * Old server (whoami without defectApi): hint `อัปเดต Apps Script เพื่อเปิดใช้ Defect`, + เพิ่ม defect disabled, nothing is read.
 * Hand-out (the filters' right end): #df_xl -> DFX.excel(DFC.exportRows(current filter)) saved as .xlsx (data only); #df_pdf builds the
 *       print view #dfprint (hidden except in @media print, A4 landscape): header (project, filter, date, who printed), per drawing in the
 *       filter ONE canvas with numbered pins (% of the image box, status colours) then its table with the first before / after photo
 *       thumbnails (<= 300 px, DRP.thumb); waits for every image, then window.print(); a drawing that fails to load prints
 *       `โหลดแบบไม่สำเร็จ — ไม่ได้พิมพ์หมุดของแบบนี้` without its pins. Kept after printing (iPad may print late): replaced by
 *       the next build, cleared on pagehide. The button reads `พิมพ์ PDF (ตามตัวกรอง)` in the แบบ view. > 200 defects ->
 *       `รายการมากเกิน 200 — กรองให้แคบลงก่อนพิมพ์` and nothing is built. window.DFX = {excel(rows) -> Promise<Blob>, print(), build()}.
 * Test hooks: window.DF = {ready(), pinView(), queue(), rows(), printBuild(), _S}.
 */
(function () {
  'use strict';
  var $ = function (s) { return document.querySelector(s); };
  var MAX_PH = 6, PH_SIDE = 1400, PH_Q = 0.82, UP_PAR = 2, WIDE = 1000;
  var MSG_STALE = 'มีคนแก้รายการนี้แล้ว — โหลดฉบับล่าสุดให้แล้ว';
  var HINT_OLD = 'อัปเดต Apps Script เพื่อเปิดใช้ Defect';
  var UNSYNC = 'ยังไม่ซิงก์', NOPLAN = 'ไม่พบแบบ', WAIT_PH = 'รอรูปอัปโหลด…';
  var LABEL = { fixed: 'แก้แล้ว', close: 'ปิดงาน', reject: 'ส่งกลับแก้ใหม่', reopen: 'เปิดใหม่', delete: 'ลบ', move: 'ย้ายหมุด' };
  var LOGNAME = { open: 'เปิดรายการ', edit: 'แก้ไข', fixed: 'แจ้งแก้แล้ว', reject: 'ส่งกลับแก้ใหม่', close: 'ปิดงาน', reopen: 'เปิดใหม่', delete: 'ลบ' };

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function thSort(a, b) { return String(a).localeCompare(String(b), 'th'); }
  function clone(o) { return o == null ? o : JSON.parse(JSON.stringify(o)); }
  function lsGet(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function lsSet(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
  function newId(p) {
    var a = new Uint8Array(8), s = p || 'd';
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(a); else for (var i = 0; i < 8; i++) a[i] = Math.floor(Math.random() * 256);
    for (var j = 0; j < 8; j++) s += ('0' + a[j].toString(16)).slice(-2);
    return s;
  }
  function plusDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function fmtAt(v) {
    var t = Date.parse(v); if (isNaN(t)) return '';
    var d = new Date(t + 7 * 3600000).toISOString();
    return d.slice(8, 10) + '/' + d.slice(5, 7) + '/' + d.slice(0, 4) + ' ' + d.slice(11, 16);
  }
  function fmtDate(iso) { return /^\d{4}-\d\d-\d\d$/.test(iso || '') ? iso.slice(8, 10) + '/' + iso.slice(5, 7) + '/' + iso.slice(0, 4) : ''; }
  function wide() { return window.innerWidth >= WIDE; }

  var S = {
    me: null, projects: [], projLoaded: false, pid: '', drcfg: [], drcfgLoaded: false, rows: [], rowsLoaded: false,
    supported: true, view: lsGet('defect-view') === 'list' ? 'list' : 'plan', planId: '',
    f: { area: '', system: '', assignee: '', status: ['open', 'fixed'], overdue: false, q: '' }, sort: 'no',
    sel: null, sheet: null, edit: null, note: null, delArm: false, place: false, bulk: {}, bulkRes: '', bulkBusy: false, msg: ''
  };
  var DB = null, subscribed = false, pv = null, pvKey = '';
  var Q = [], PHF = {}, waiters = {}, BLOB = {}, THUMB = {};
  var msgTimer = null;

  /* ---------------- data ---------------- */
  function project() { return S.projects.filter(function (p) { return p.id === S.pid; })[0] || null; }
  function mineCfg() { return S.drcfg.filter(function (r) { return r.projectId === S.pid; }); }
  function plans() {
    return mineCfg().filter(function (r) { return r.type === 'plan' && r.fileId; })
      .sort(function (a, b) { return thSort(a.name || '', b.name || ''); });
  }
  function planOf(id) { return plans().filter(function (p) { return p.id === id; })[0] || null; }
  function curPlan() { return planOf(S.planId) || plans()[0] || null; }
  function systems(rows) {
    var m = {};
    mineCfg().forEach(function (r) { if (DRC.isCfgRow(r) || r.type === 'plan') { if (r.system) m[DRC.sysName(r.system)] = 1; } });
    (rows || []).forEach(function (d) { if (d.system) m[d.system] = 1; });
    return Object.keys(m).sort(thSort);
  }
  function me() { return S.me ? { email: S.me.email, admin: S.me.admin } : null; }
  function today() { return DFC.today(); }

  /* ---------------- queue (persisted per user) ---------------- */
  function qKey() { return 'defect-pend@' + (S.me ? S.me.email : ''); }
  function phKey() { return 'defect-ph@' + (S.me ? S.me.email : ''); }
  /* Several tabs of one user share the queue (one localStorage key). Every op carries `u`, the time this tab last changed
     it; saveQ() reads the stored queue, merges it by opId (the newer `u` wins, stored ops this tab does not know are added
     in `at` order) and writes the union back. An op that finished (sent, or dropped by the user) is removed through a
     tombstone list `defect-done@<email>` (last 300 opIds), so no tab writes it back. Other tabs' writes arrive by the
     `storage` event and are merged into memory the same way. Only one tab sends at a time (sendLock); a photo is
     uploaded by one tab at a time (upLock). */
  var DONE = {}, DONEL = [], SAVED = {}, lastU = 0, DONE_MAX = 300;
  function doneKey() { return 'defect-done@' + (S.me ? S.me.email : ''); }
  function snapOp(op) { var c = Object.assign({}, op); delete c.u; return JSON.stringify(c); }
  function opById(id) { for (var i = 0; i < Q.length; i++) if (Q[i].opId === id) return Q[i]; return null; }
  function markDone(id) { if (!DONE[id]) { DONE[id] = 1; DONEL.push(id); } }
  /** the stored queue (other tabs' work) into memory -> true when something changed */
  function mergeStored() {
    if (!S.me) return false;
    var st = lsGet(qKey()), dn = lsGet(doneKey()), ph = lsGet(phKey()), changed = false;
    if (Array.isArray(dn)) dn.forEach(markDone);
    Q.slice().forEach(function (op) {            // finished in another tab
      if (!DONE[op.opId]) return;
      Q = Q.filter(function (o) { return o !== op; }); delete SAVED[op.opId]; settle(op, true, 'ok'); changed = true;
    });
    (Array.isArray(st) ? st : []).forEach(function (so) {
      if (!so || !so.opId || DONE[so.opId]) return;
      var m = opById(so.opId);
      if (m) {
        if ((+so.u || 0) <= (+m.u || 0)) return;
        Object.keys(m).forEach(function (k) { delete m[k]; }); Object.assign(m, clone(so));   // in place: step() may hold it
        SAVED[m.opId] = snapOp(m); changed = true;
        if (m.stale || m.fail) settle(m, true, 'kept'); else if (m.queued) settle(m, true, 'queued');
        return;
      }
      var o = clone(so), at = -1, pi = -1;
      for (var i = 0; i < Q.length; i++) { if (at < 0 && Q[i].at > o.at) at = i; if (Q[i].opId === o.prev) pi = i; }
      if (at < 0) at = Q.length;
      if (pi >= at) at = pi + 1;                  // never before its prev
      Q.splice(at, 0, o); SAVED[o.opId] = snapOp(o); changed = true;
    });
    if (ph && typeof ph === 'object') Object.keys(ph).forEach(function (l) { if (!PHF[l] && ph[l]) { PHF[l] = ph[l]; changed = true; } });
    return changed;
  }
  function loadQ() { Q = []; PHF = {}; DONE = {}; DONEL = []; SAVED = {}; mergeStored(); }
  function saveQ() {
    if (!S.me) return;
    Q.forEach(function (op) {                     // this tab's changes get a newer u
      var sn = snapOp(op);
      if (SAVED[op.opId] !== sn) { lastU = Math.max(Date.now(), lastU + 1); op.u = lastU; SAVED[op.opId] = sn; }
    });
    mergeStored();
    var refs = {}; Q.forEach(function (o) { lidsOf(o).forEach(function (l) { refs[l] = 1; }); });
    Object.keys(PHF).forEach(function (l) { if (!refs[l]) delete PHF[l]; });
    if (DONEL.length > DONE_MAX) DONEL = DONEL.slice(-DONE_MAX);
    lsSet(doneKey(), DONEL.length ? DONEL : null);
    lsSet(qKey(), Q.length ? Q : null);
    lsSet(phKey(), Object.keys(PHF).length ? PHF : null);
  }
  window.addEventListener('storage', function (e) {
    if (!S.me || !e.key || (e.key !== qKey() && e.key !== doneKey() && e.key !== phKey())) return;
    if (mergeStored()) paint();
  });
  /* one tab sends at a time: a Web Lock, else a localStorage lease {t: tab, until} (30 s, renewed every 10 s) */
  var TAB = newId('t'), LEASE_MS = 30000;
  function sendLock(fn) {
    var name = 'defect-send@' + S.me.email;
    if (navigator.locks && navigator.locks.request) return navigator.locks.request(name, function () { return fn(); });
    var k = 'defect-lease@' + S.me.email;
    var busy = function () { var c = lsGet(k); return c && c.t !== TAB && +c.until > Date.now(); };
    if (busy()) { setTimeout(runQueue, 1500); return Promise.resolve(); }
    lsSet(k, { t: TAB, until: Date.now() + LEASE_MS });
    return new Promise(function (r) { setTimeout(r, 60); }).then(function () {   // two tabs took it at once: the last write wins
      if (busy()) { setTimeout(runQueue, 1500); return; }
      var hb = setInterval(function () { lsSet(k, { t: TAB, until: Date.now() + LEASE_MS }); }, 10000);
      var end = function () { clearInterval(hb); var c = lsGet(k); if (c && c.t === TAB) lsSet(k, null); };
      return Promise.resolve().then(fn).then(end, function (e) { end(); throw e; });
    });
  }
  /** fn() runs only if no other tab is uploading this photo (Web Locks; without them it just runs) -> its result | 'busy' */
  function upLock(lid, fn) {
    if (!(navigator.locks && navigator.locks.request)) return fn();
    return navigator.locks.request('defect-up@' + S.me.email + ':' + lid, { ifAvailable: true }, function (lk) { return lk ? fn() : 'busy'; });
  }
  /** a photo kept only in its tab's memory ({mem}): that tab holds this lock while it lives */
  function memLockName(lid) { return 'defect-mem@' + (S.me ? S.me.email : '') + ':' + lid; }
  function memOwnerAlive(lid) {
    if (!(navigator.locks && navigator.locks.request)) return Promise.resolve(false);
    return navigator.locks.request(memLockName(lid), { ifAvailable: true }, function (lk) { return !lk; });
  }

  /** the photo lists of an op that may hold not-uploaded photos ({lid}): an add's before/after, an edit's ph.<list>.add */
  function photoLists(op) {
    var a, ph = op.kind === 'edit' && op.args[0].ph;
    if (op.kind === 'add') a = [op.args[0].before, op.args[0].after];
    else if (ph) a = Object.keys(ph).map(function (k) { return ph[k].add; });
    else a = [];
    return a.filter(Array.isArray);
  }
  /** photo change of an edit op, as a delta {add:[{fileId:'',cap,lid}], remove:[fileId|lid]} per list: applied on the list it
      finds (the latest server list when sent), so a colleague's photos added meanwhile are kept */
  function phSame(p, key) { return !!p && (p.fileId && (p.fileId === key || PHF[key] === p.fileId) || (p.lid && (p.lid === key || PHF[p.lid] === key))); }
  function withDelta(list, dl, real) {
    var out = (Array.isArray(list) ? list : []).filter(function (p) { return !(dl.remove || []).some(function (k) { return phSame(p, k); }); });
    (dl.add || []).forEach(function (a) {
      var e = real ? { fileId: PHF[a.lid] || '', cap: a.cap || '' } : Object.assign({}, a);
      if (!out.some(function (p) { return phSame(p, a.lid) || (e.fileId && p.fileId === e.fileId); })) out.push(e);
    });
    return real ? out : out.slice(0, MAX_PH);       // shown: at most 6 (a send of more is held back, see step)
  }
  /** the patch an edit op sends: its fields, with photo deltas applied to the server row's lists */
  function patchToSend(op) {
    var src = op.args[0], out = {}, srv = S.rows.filter(function (x) { return x.id === op.id; })[0] || {};
    Object.keys(src).forEach(function (k) { if (k !== 'ph') out[k] = src[k]; });
    if (src.ph) Object.keys(src.ph).forEach(function (k) { out[k] = withDelta(srv[k], src.ph[k], true); });
    return out;
  }
  /** the latest server row already shows this op (its write committed, the reply was lost) */
  function reflects(op, d) {
    if (!d) return false;
    if (op.kind === 'add') return true;
    if (op.kind === 'act') {
      var a = op.args[0], data = op.args[1] || {};
      if (a === 'delete') return !!d.deleted;
      if (d.deleted) return false;
      if (a === 'move') return Math.abs(+d.x - data.x) < 1e-4 && Math.abs(+d.y - data.y) < 1e-4;
      return d.status === ({ fixed: 'fixed', close: 'closed', reject: 'open', reopen: 'open' })[a];
    }
    var src = op.args[0];
    return Object.keys(src).every(function (k) {
      if (k !== 'ph') return (d[k] || '') === (src[k] || '');
      return Object.keys(src.ph).every(function (l) {
        var list = Array.isArray(d[l]) ? d[l] : [], dl = src.ph[l];
        return (dl.add || []).every(function (x) { return PHF[x.lid] && list.some(function (p) { return p.fileId === PHF[x.lid]; }); }) &&
          !(dl.remove || []).some(function (k2) { return list.some(function (p) { return phSame(p, k2); }); });
      });
    });
  }
  /* Revs are chained when an op is queued: each op carries the rev the user saw with the earlier queued ops of the same
     defect applied (each own commit = +1). Moving one op onto a newer rev (rebase / resend) never moves the later ones:
     they were made against the user's view, so a colleague's write in between makes them STALE (bar / message). */
  function setRev(op, rev) { op.rev = rev; }
  /* Chain integrity: every op records `prev`, the previous queued op on the same defect when it was queued. An op is sent
     on its chained rev only behind a prev that committed AS SENT. When an op is rebased (sent on a newer rev), dropped
     without being sent, kept stale or failed, every later op of that defect becomes stale (red bar, ลองอีกครั้ง shows the
     latest first) — never sent on a rev that only matches by coincidence. */
  function taint(op) {
    var i = Q.indexOf(op), hit = false;
    Q.forEach(function (o, j) {
      if (o === op || o.id !== op.id || o.kind === 'add' || (i >= 0 && j < i) || o.stale || o.fail) return;
      if (i < 0 && o.at < op.at) return;
      o.stale = { rev: null, chain: true }; delete o.armed; hit = true; settle(o, true, 'kept');
    });
    if (hit) saveQ();
  }
  function emptyEdit(op) {
    if (op.kind !== 'edit') return false;
    var src = op.args[0];
    return Object.keys(src).every(function (k) {
      return k === 'ph' && Object.keys(src.ph).every(function (l) { return !(src.ph[l].add || []).length && !(src.ph[l].remove || []).length; });
    });
  }
  var NOROW = 'ไม่พบรายการนี้แล้ว';
  var OVER_PH = 'รูปเกิน ' + MAX_PH + ' รูป — ลบบางรูปก่อนแล้วกดส่งอีกครั้ง';
  function lidsOf(op) { var out = []; photoLists(op).forEach(function (l) { l.forEach(function (p) { if (p && p.lid) out.push(p.lid); }); }); return out; }
  function lidsPending(op) { return lidsOf(op).filter(function (l) { return !PHF[l]; }); }
  function resolved(list) { return list.map(function (p) { return { fileId: p.lid ? PHF[p.lid] || '' : p.fileId || '', cap: p.cap || '' }; }); }
  function resolveObj(o) {
    var c = Object.assign({}, o);
    ['before', 'after'].forEach(function (k) { if (Array.isArray(c[k])) c[k] = resolved(c[k]); });
    return c;
  }
  /** an op on top of a row (display, or the server row after the op succeeded) */
  function applyOp(d, op, real) {
    var fix = function (l) { return real ? resolved(l) : l.map(function (p) { return Object.assign({}, p); }); };
    var at = new Date().toISOString(), lg = { at: op.at || at, by: S.me ? S.me.email : '', name: S.me ? S.me.name : '', act: 'edit' };
    if (op.kind === 'edit') {
      var src = op.args[0];
      Object.keys(src).forEach(function (k) { if (k !== 'ph') d[k] = src[k]; });
      if (src.ph) Object.keys(src.ph).forEach(function (k) { d[k] = withDelta(d[k], src.ph[k], real); });
    }
    else if (op.kind === 'act') {
      var a = op.args[0], data = op.args[1] || {};
      lg.act = a === 'move' ? 'edit' : a;
      if (data.note) lg.note = data.note;
      if (a === 'fixed') { d.status = 'fixed'; if (Array.isArray(data.after)) d.after = fix(data.after); }
      else if (a === 'close') d.status = 'closed';
      else if (a === 'reject' || a === 'reopen') d.status = 'open';
      else if (a === 'delete') d.deleted = true;
      else if (a === 'move') { d.x = data.x; d.y = data.y; d.area = data.area || ''; }
    }
    d.log = (Array.isArray(d.log) ? d.log : []).concat([Object.assign(lg, real ? {} : { pend: true })]);
  }
  /** rows of the current project as shown: server rows + queued ops (in order; an op waits behind a stale one) */
  function viewRows() {
    var map = {}, order = [], blocked = {}, waitPh = {}, held = {};
    S.rows.forEach(function (r) { if (r.projectId === S.pid) { map[r.id] = clone(r); order.push(r.id); } });
    Q.forEach(function (op) {
      if (op.pid && op.pid !== S.pid) return;
      var d = map[op.id];
      if (op.stale || op.fail || blocked[op.id]) { blocked[op.id] = true; if (d) d._bad = d._bad || op; else if (op.kind === 'add') blocked['add:' + op.id] = op; return; }
      if (op.kind === 'add') {
        if (!d) {
          var a = op.args[0];
          d = map[op.id] = Object.assign(clone(a), { no: '', status: 'open', rev: 1, createdBy: S.me ? S.me.email : '', createdName: S.me ? S.me.name : '',
            createdAt: op.at, log: [{ at: op.at, by: S.me ? S.me.email : '', name: S.me ? S.me.name : '', act: 'open', pend: true }], _local: true });
          order.push(op.id);
        }
        d._pend = true;
        return;
      }
      if (!d) return;
      d._pend = true;
      if (op.rev < (+d.rev || 0)) return;                          // already in the server row (its reply is on the way)
      // แก้แล้ว waiting for its photo, and every op queued after it: not shown yet, but each still counts its own commit,
      // so the next op queued on this defect gets the right (chained) rev
      if (held[op.id] || (op.kind === 'act' && op.args[0] === 'fixed' && (waitPh[op.id] || lidsPending(op).length))) {
        d._fixWait = true; held[op.id] = true; d.rev = op.rev + 1; return;
      }
      if (lidsPending(op).length) waitPh[op.id] = true;
      applyOp(d, op, false);
      d.rev = op.rev + 1;
    });
    Object.keys(blocked).forEach(function (k) {                    // a queued add that failed: still shown (with its bar)
      if (k.indexOf('add:') === 0) { var op = blocked[k], a = op.args[0]; if (a.projectId !== S.pid || map[op.id]) return;
        map[op.id] = Object.assign(clone(a), { no: '', status: 'open', rev: 0, log: [], createdBy: S.me ? S.me.email : '', createdAt: op.at, _local: true, _pend: true, _bad: op }); order.push(op.id); }
    });
    return order.map(function (id) { return map[id]; }).filter(function (d) { return !d.deleted; });
  }
  function rowOf(id) { return viewRows().filter(function (d) { return d.id === id; })[0] || null; }
  function badOp(id) { return Q.filter(function (o) { return o.id === id && (o.stale || o.fail); })[0] || null; }
  function unsynced(d) { return !!(d._pend || d._bad || badOp(d.id)); }

  function enqueue(kind, id, args, label, rev) {
    var last = Q.filter(function (o) { return o.id === id; }).pop();
    var op = { opId: newId('o'), kind: kind, id: id, args: args, rev: rev || 0, label: label, at: new Date().toISOString(), pid: S.pid, prev: last ? last.opId : null };
    if (GDB.status() !== 'ok') op.queued = true;
    Q.push(op); saveQ();
    var w = {}; w.p = new Promise(function (res, rej) { w.res = res; w.rej = rej; }); w.p.catch(function () {});
    w.p.op = op;
    waiters[op.opId] = w;
    pumpUploads(); runQueue(); paint();
    return w.p;
  }
  function settle(op, ok, v) { var w = waiters[op.opId]; if (!w) return; delete waiters[op.opId]; if (ok) w.res(v); else w.rej(v); }
  function dropOp(op) {
    Q = Q.filter(function (o) { return o !== op; });
    markDone(op.opId); delete SAVED[op.opId];
    mergeStored();                                // a photo goes only when no op of any tab still holds it
    var still = {}; Q.forEach(function (o) { lidsOf(o).forEach(function (l) { still[l] = 1; }); });
    lidsOf(op).forEach(function (l) { if (!still[l]) { delete PHF[l]; idbDel(pk(l)); } });
    saveQ();
  }

  var running = false, again = false, retryT = null, backoff = 0;
  function runQueue() {
    if (running) { again = true; return; }
    if (!S.me) return;
    running = true; again = false;
    sendLock(step).catch(function () {}).then(function () { running = false; paint(); if (again) runQueue(); });
  }
  function later() {
    clearTimeout(retryT);
    backoff = Math.min(15000, backoff ? backoff * 2 : 2000);
    retryT = setTimeout(function () { pumpUploads(); runQueue(); }, backoff);
  }
  function nextOp() {
    var seen = {};
    for (var i = 0; i < Q.length; i++) {
      var op = Q[i];
      if (seen[op.id]) continue;
      seen[op.id] = 1;
      if (op.stale || op.fail || lidsPending(op).length) continue;
      if (op.prev && Q.some(function (o) { return o.opId === op.prev; })) continue;   // its prev is still on the way
      return op;
    }
    return null;
  }
  async function step() {
    for (;;) {
      if (!S.me || !S.supported || !GDB.defects.supported()) return;
      mergeStored();                              // what other tabs queued or finished meanwhile
      var op = nextOp();
      if (!op) return;
      var p;
      if (emptyEdit(op)) { taint(op); dropOp(op); settle(op, true, 'ok'); continue; }   // its photos were all dropped: nothing to send
      if (op.kind === 'add') p = GDB.defects.add(resolveObj(op.args[0]));
      else if (op.kind === 'edit') {
        if (op.args[0].ph) {                      // a photo delta goes onto the server's list: never without that row
          var srv0 = S.rows.filter(function (x) { return x.id === op.id; })[0], got;
          if (!srv0 || (+srv0.rev || 0) !== op.rev) { got = await fetchLatest(op.id); srv0 = got || S.rows.filter(function (x) { return x.id === op.id; })[0]; }
          if (Q.indexOf(op) < 0) continue;
          if (!srv0) {                             // like OFFLINE: try again later; the server said 3 times there is no such row: bar
            if (got === null) op.noRow = (op.noRow || 0) + 1;
            if ((op.noRow || 0) >= 3) { op.fail = { code: 'NOTFOUND', why: NOROW }; taint(op); saveQ(); settle(op, true, 'kept'); paint(); continue; }
            op.queued = true; saveQ(); settle(op, true, 'queued'); later(); return;
          }
          delete op.noRow;
        }
        var patch = patchToSend(op);
        if (op.args[0].ph && Object.keys(op.args[0].ph).some(function (l) { return (patch[l] || []).length > MAX_PH; })) {
          op.stale = { rev: op.rev, over: true }; taint(op); saveQ(); settle(op, true, 'kept'); paint(); continue;     // held: the bar says so
        }
        p = GDB.defects.edit(op.id, patch, op.rev);
      }
      else p = GDB.defects.act(op.id, op.args[0], resolveObj(op.args[1] || {}), op.rev);
      try {
        var r = await p;
        backoff = 0;
        if (Q.indexOf(op) < 0) continue;                         // dropped meanwhile (sign-out)
        done(op, r);
        settle(op, true, 'ok');
      } catch (e) {
        if (Q.indexOf(op) < 0) continue;
        var c = e && e.code;
        if (c === 'OFFLINE' || c === 'AUTH' || !c) {
          op.queued = true; saveQ(); settle(op, true, 'queued');
          if (c !== 'AUTH') later();
          return;
        }
        backoff = 0;
        var live = !op.queued && waiters[op.opId];
        if (c === 'STALE') {
          var latest = await fetchLatest(op.id);
          if (Q.indexOf(op) < 0) continue;
          if (latest && reflects(op, latest)) {          // committed earlier (the reply was lost, then a reload): done, no bar
            dropOp(op); settle(op, true, 'ok'); continue;
          }
          if (latest && lidsOf(op).length && op.kind === 'edit' && live && (op.rebases || 0) < 3) {   // a photo just taken: onto the latest, again
            op.rebases = (op.rebases || 0) + 1; setRev(op, +latest.rev || 0); taint(op); saveQ(); continue;
          }
          taint(op);
          // dropped ONLY when the user's edit form for it is still on screen (it is refilled with what was typed, see saveEdit);
          // every other op (a closed form, a move, an act, a queued op) is kept with the red bar and the two-tap retry
          if (live && op.kind === 'edit' && op.form && S.edit && S.edit.id === op.id && !lidsOf(op).length) { dropOp(op); settle(op, false, e); }
          else { op.stale = { rev: e.data && e.data.rev }; saveQ(); settle(op, true, 'kept'); }   // kept: the bar tells, no message
        } else if (live && op.kind !== 'add') { taint(op); dropOp(op); settle(op, false, e); fetchLatest(op.id); }
        else { op.fail = { code: c || 'BAD' }; taint(op); saveQ(); settle(op, false, e); }
      }
      paint();
    }
  }
  function done(op, r) {
    if (op.kind === 'add') upsert(r);
    else {
      var d = S.rows.filter(function (x) { return x.id === op.id; })[0];
      if (d && (+d.rev || 0) === op.rev) { applyOp(d, op, true); d.rev = r.rev; if (r.status) d.status = r.status; }
      // later ops of this defect already count this commit (+1, chained when queued); nothing else moves them
    }
    lidsOf(op).forEach(function (l) { var b = BLOB[l]; if (b && PHF[l]) THUMB[PHF[l]] = { url: b.url }; });
    dropOp(op);
  }
  function upsert(row) {
    if (!row || !row.id) return;
    var i = S.rows.findIndex(function (x) { return x.id === row.id; });
    if (i >= 0) S.rows[i] = row; else S.rows.push(row);
  }
  /** the latest server row (deleted ones too) -> it; null: the server answered, no such row; undefined: not reached */
  function fetchLatest(id) {
    return DB.collection('defects').doc(id).get().then(function (s) {
      var row = null;
      if (s.exists) { row = Object.assign({ id: id }, s.data()); upsert(row); }
      paint(); GDB.retry();
      return row;
    }, function () { return undefined; });
  }

  /* ---------------- photos: shrink, keep (IndexedDB), upload 2 at a time, thumbnails ---------------- */
  var idbP = null;
  function idb() {
    if (!idbP) {
      idbP = new Promise(function (res, rej) {
        if (!window.indexedDB) { rej(new Error('no idb')); return; }
        var to = setTimeout(function () { rej(new Error('idb timeout')); }, 3000);
        var r = indexedDB.open('defect-photos', 1);
        r.onupgradeneeded = function () { r.result.createObjectStore('files'); };
        r.onsuccess = function () { clearTimeout(to); res(r.result); };
        r.onerror = function () { clearTimeout(to); rej(r.error); };
      });
      idbP.catch(function () { idbP = null; });
    }
    return idbP;
  }
  function idbDo(mode, fn) {
    return idb().then(function (db) {
      return new Promise(function (res, rej) {
        var t = db.transaction('files', mode), r = fn(t.objectStore('files'));
        t.oncomplete = function () { res(r && r.result); };
        t.onerror = t.onabort = function () { rej(t.error); };
      });
    });
  }
  /* keys are per signed-in user (a shared iPad): p:<email>:<lid> = a photo not uploaded yet, f:<email>:<fileId> = a downloaded one */
  function pk(lid) { return 'p:' + (S.me ? S.me.email : '') + ':' + lid; }
  function fk(id) { return 'f:' + (S.me ? S.me.email : '') + ':' + id; }
  /** forget this user's photos held in memory (object URLs) */
  function dropMemory() {
    Object.keys(BLOB).forEach(function (k) { var b = BLOB[k]; if (b && b.url) URL.revokeObjectURL(b.url); });
    Object.keys(THUMB).forEach(function (k) { var t = THUMB[k]; if (t && t.url) URL.revokeObjectURL(t.url); });
    BLOB = {}; THUMB = {};
  }
  /** -> Promise<bool>: stored (false: IndexedDB missing / full) */
  function idbPut(k, blob) { return blob.arrayBuffer().then(function (buf) { return idbDo('readwrite', function (s) { s.put({ mime: blob.type, buf: buf }, k); }); }).then(function () { return true; }, function () { return false; }); }
  function idbGet(k) { return idbDo('readonly', function (s) { return s.get(k); }).then(function (v) { return v && v.buf ? new Blob([v.buf], { type: v.mime || 'image/jpeg' }) : null; }, function () { return null; }); }
  function idbDel(k) { return idbDo('readwrite', function (s) { s.delete(k); }).catch(function () {}); }

  /* Downloaded photos (f:<email>:<fileId>) are a cache: at most FC_MAX per user, the least recently used go first. The use
     times live in localStorage `defect-fc@<email>` ({fileId: ms}); entries found in IndexedDB without one count as oldest.
     Photos waiting to upload (p:) are never evicted. */
  var FC_MAX = 150, fcSeeded = false;
  function fcKey() { return 'defect-fc@' + (S.me ? S.me.email : ''); }
  function fcTouch(id) {
    if (!S.me) return;
    var pre = fk('');
    (fcSeeded ? Promise.resolve(null) : idbDo('readonly', function (s) { return s.getAllKeys(); }).catch(function () { return null; })).then(function (keys) {
      var m = lsGet(fcKey()); if (!m || typeof m !== 'object') m = {};
      if (keys) { fcSeeded = true; keys.forEach(function (k) { k = String(k); if (k.indexOf(pre) === 0 && !(k.slice(pre.length) in m)) m[k.slice(pre.length)] = 0; }); }
      m[id] = Date.now();
      var ids = Object.keys(m);
      if (ids.length > FC_MAX) ids.sort(function (a, b) { return m[a] - m[b]; }).slice(0, ids.length - FC_MAX).forEach(function (x) { delete m[x]; idbDel(pre + x); });
      lsSet(fcKey(), m);
    });
  }
  function fcGet(id) {                          // the downloaded copy (cached), else from Drive (then cached)
    return idbGet(fk(id)).then(function (b) {
      if (b) { fcTouch(id); return b; }
      return GDB.files.get(id).then(function (bl) { idbPut(fk(id), bl).then(function (ok) { if (ok) fcTouch(id); }); return bl; });
    });
  }
  /* A photo not uploaded yet that IndexedDB refused (full): it lives only in this tab's memory ({mem:true} on the photo).
     The user is told; leaving the page asks first (beforeunload) until it is uploaded. */
  var MSG_FULL = 'เก็บรูปในเครื่องไม่ได้ — พื้นที่เต็ม ส่งรูปนี้ตอนออนไลน์ก่อนปิดหน้า';
  function memOnly() {
    var sh = S.sheet ? S.sheet.photos : [];
    return sh.concat.apply(sh, Q.map(function (op) { return photoLists(op).reduce(function (a, l) { return a.concat(l); }, []); }))
      .some(function (p) { return p && p.mem && p.lid && !PHF[p.lid]; });
  }
  window.addEventListener('beforeunload', function (e) { if (memOnly()) { e.preventDefault(); e.returnValue = MSG_FULL; return MSG_FULL; } });

  function shrink(file) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        var w = im.naturalWidth, h = im.naturalHeight, s = Math.min(1, PH_SIDE / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w * s)); c.height = Math.max(1, Math.round(h * s));
        var x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(im, 0, 0, c.width, c.height);
        URL.revokeObjectURL(u);
        c.toBlob(function (b) { c.width = 0; c.height = 0; if (b) res(b); else rej(new Error('encode')); }, 'image/jpeg', PH_Q);
      };
      im.onerror = function () { URL.revokeObjectURL(u); rej(new Error('decode')); };
      im.src = u;
    });
  }
  /** files -> [{fileId:'', cap:'', lid}] kept locally (memory + IndexedDB) */
  async function keepPhotos(files, room) {
    var out = [];
    for (var i = 0; i < files.length && out.length < room; i++) {
      try {
        var b = await shrink(files[i]), lid = newId('L');
        BLOB[lid] = { blob: b, url: URL.createObjectURL(b) };
        var kept = await idbPut(pk(lid), b), ph = { fileId: '', cap: '', lid: lid };
        if (!kept) {
          ph.mem = true; say(MSG_FULL);
          if (navigator.locks && navigator.locks.request) navigator.locks.request(memLockName(lid), function () { return new Promise(function () {}); }).catch(function () {});   // held while this tab lives
        }
        out.push(ph);
      } catch (e) { say('เปิดรูปนี้ไม่ได้ — ใช้ไฟล์ JPG หรือ PNG'); }
    }
    return out;
  }
  function blobOf(lid) {
    if (BLOB[lid]) return Promise.resolve(BLOB[lid].blob);
    return idbGet(pk(lid)).then(function (b) { if (b) BLOB[lid] = { blob: b, url: URL.createObjectURL(b) }; return b; });
  }
  var upBusy = {}, upN = 0, upLater = 0;
  var upWait = {};          // lid -> {nb: not before (ms), ms: the last wait}: a photo another tab is uploading / holds (2.5 s, x2, <= 30 s)
  function pumpUploads() {
    if (!S.me || !S.supported) return;
    if (Date.now() < upLater) return;
    var need = [];
    Q.forEach(function (op) {
      if (op.stale || op.fail) return;
      photoLists(op).forEach(function (l) { l.forEach(function (p) {
        if (p && p.lid && !PHF[p.lid] && need.every(function (n) { return n.lid !== p.lid; })) need.push({ lid: p.lid, pid: op.pid || S.pid, id: op.id, mem: !!p.mem });
      }); });
    });
    need.forEach(function (n) {
      if (upN >= UP_PAR || upBusy[n.lid] || PHF[n.lid]) return;
      if (upWait[n.lid] && Date.now() < upWait[n.lid].nb) return;
      upBusy[n.lid] = 1; upN++;
      upLock(n.lid, function () {
        mergeStored();                              // another tab may have uploaded it just now
        if (PHF[n.lid] || !Q.some(function (o) { return lidsOf(o).indexOf(n.lid) >= 0; })) return 'done';
        return blobOf(n.lid).then(function (b) {
          if (b) return GDB.files.upload('drphoto', b, { projectId: n.pid, name: 'defect' });
          // kept only in another tab's memory (IndexedDB was full): only that tab may upload or drop it. Without Web Locks
          // the owner is taken to be alive.
          return (n.mem ? (navigator.locks && navigator.locks.request ? memOwnerAlive(n.lid) : Promise.resolve(true)) : Promise.resolve(false)).then(function (alive) {
            if (alive) return 'busy';
            var e = new Error('gone'); e.code = 'GONE'; throw e;
          });
        }).then(function (r) {
          if (r === 'busy') return r;
          PHF[n.lid] = r.id; saveQ();
          if (BLOB[n.lid]) THUMB[r.id] = { url: BLOB[n.lid].url };
        });
      }).then(function (r) {
        if (r !== 'busy') { delete upWait[n.lid]; return; }
        var ms = Math.min(30000, upWait[n.lid] ? upWait[n.lid].ms * 2 : 2500);   // not again before then (no re-pump now)
        upWait[n.lid] = { nb: Date.now() + ms, ms: ms };
        setTimeout(pumpUploads, ms + 50);
        return 'busy';
      }, function (e) {
        delete upWait[n.lid];
        var c = e && e.code;
        if (c === 'OFFLINE' || c === 'AUTH' || !c) { upLater = Date.now() + 2500; setTimeout(pumpUploads, 2600); return; }
        dropLid(n.lid);
        say('อัปโหลดรูปไม่สำเร็จ — ตัดรูปนั้นออกแล้ว');
      }).then(function (r) {
        delete upBusy[n.lid]; upN--;
        if (r === 'busy') return;               // nothing changed here: no re-pump / send / paint
        pumpUploads(); runQueue(); paint();
      });
    });
  }
  function dropLid(lid) {
    Q.forEach(function (op) { photoLists(op).forEach(function (l) { for (var i = l.length - 1; i >= 0; i--) if (l[i] && l[i].lid === lid) l.splice(i, 1); }); });
    idbDel(pk(lid)); saveQ();
  }
  function thumb(p) {
    if (p.lid) {
      if (BLOB[p.lid]) return BLOB[p.lid].url;
      if (PHF[p.lid] && THUMB[PHF[p.lid]] && THUMB[PHF[p.lid]].url) return THUMB[PHF[p.lid]].url;
      if (!BLOB['?' + p.lid]) { BLOB['?' + p.lid] = 1; blobOf(p.lid).then(function () { paint(); }); }
      return '';
    }
    var id = p.fileId; if (!id) return '';
    var t = THUMB[id];
    if (t) return t.url || '';
    THUMB[id] = { busy: true };
    fcGet(id).then(function (b) { THUMB[id] = { url: URL.createObjectURL(b) }; paint(); }, function () { THUMB[id] = { fail: true }; });
    return '';
  }
  function phHtml(p, del, i, list) {
    var u = thumb(p), up = p.lid && !PHF[p.lid];
    return '<div class="ph">' + (u ? '<img alt="" src="' + esc(u) + '">' : '') +
      (up ? '<span class="st">รอส่ง</span>' : '') +
      (del ? '<button type="button" data-phdel="' + list + ':' + i + '" aria-label="ลบรูป">×</button>' : '') + '</div>';
  }

  /* ---------------- messages ---------------- */
  function say(t) {
    S.msg = t || ''; var m = $('#df_msg'); if (m) m.textContent = S.msg;
    clearTimeout(msgTimer);
    if (t) msgTimer = setTimeout(function () { S.msg = ''; var x = $('#df_msg'); if (x) x.textContent = ''; }, 12000);
  }
  function errText(e) {
    var c = e && e.code;
    return c === 'FORBIDDEN' ? 'ไม่มีสิทธิ์ทำรายการนี้' : c === 'NOTFOUND' ? 'ไม่พบรายการนี้แล้ว' : 'ระบบไม่รับ — ลองโหลดใหม่';
  }
  function failWhy(op) {
    if (!op.fail) return '';
    if (op.fail.why) return op.fail.why;
    return op.fail.code === 'FORBIDDEN' ? 'ไม่มีสิทธิ์' : op.fail.code === 'NOTFOUND' ? 'ไม่พบรายการแล้ว' : 'ระบบไม่รับ';
  }

  /* ---------------- filters ---------------- */
  function fNoStatus() { var f = Object.assign({}, S.f); delete f.status; if (S.view === 'list' && S.planId) f.planId = S.planId; return f; }
  function filtered(rows) {
    var f = Object.assign({}, S.f); if (S.view === 'list' && S.planId) f.planId = S.planId;
    return DFC.filter(rows, f, today());
  }

  /* ---------------- render ---------------- */
  function ready() { return !!(S.me && S.projLoaded && S.drcfgLoaded && (S.rowsLoaded || !S.supported)); }
  function opts(list, cur, all) {
    return '<option value="">' + esc(all) + '</option>' + list.map(function (v) {
      var val = typeof v === 'string' ? v : v.v, t = typeof v === 'string' ? v : v.t;
      return '<option value="' + esc(val) + '"' + (val === cur ? ' selected' : '') + '>' + esc(t) + '</option>';
    }).join('');
  }
  function setSel(el, html, val) { if (el.dataset.h !== html) { el.innerHTML = html; el.dataset.h = html; } el.value = val; }
  function renderHeader() {
    var sel = $('#proj');
    var h = '<option value="">' + (S.projLoaded ? 'เลือกโปรเจกต์…' : 'กำลังโหลด…') + '</option>' +
      S.projects.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc(p.name || p.id) + '</option>'; }).join('');
    setSel(sel, h, S.pid);
  }
  function renderBar(rows) {
    var list = S.view === 'list';
    $('#df_vplan').setAttribute('aria-pressed', String(!list)); $('#df_vlist').setAttribute('aria-pressed', String(list));
    var ps = plans(), cp = curPlan();
    var ph = (list ? '<option value="">ทุกแบบ</option>' : ps.length ? '' : '<option value="">ยังไม่มีแบบ</option>') +
      ps.map(function (p) { return '<option value="' + esc(p.id) + '">' + esc((p.name || 'แบบ') + ' · ' + DRC.sysName(p.system)) + '</option>'; }).join('');
    setSel($('#df_plan'), ph, list ? (planOf(S.planId) ? S.planId : '') : cp ? cp.id : '');
    $('#df_fit').hidden = list;
    var pdfT = list ? 'พิมพ์ PDF' : 'พิมพ์ PDF (ตามตัวกรอง)'; if ($('#df_pdf').textContent !== pdfT) $('#df_pdf').textContent = pdfT;   // แบบ view: the filter, not this drawing
    $('#df_sort').hidden = !list; $('#df_sort').value = S.sort;
    var add = $('#df_add');
    add.disabled = !S.supported || !S.pid || !ps.length || !S.me;
    add.title = !S.supported ? HINT_OLD : !ps.length ? 'ยังไม่มีแบบในโปรเจกต์นี้ — เพิ่มแบบใน Daily Report → แบบ plan' : '';
    var hint = $('#df_hint');
    hint.hidden = S.supported || !S.me; hint.textContent = S.supported ? '' : HINT_OLD;
    // filters
    var areas = {};
    (list && !S.planId ? ps : cp ? [cp] : []).forEach(function (p) { (p.zones || []).forEach(function (z) { if (z && z.area) areas[z.area] = 1; }); });
    rows.forEach(function (d) { if (d.area && (list ? !S.planId || d.planId === S.planId : cp && d.planId === cp.id)) areas[d.area] = 1; });
    setSel($('#f_area'), opts(Object.keys(areas).sort(thSort), S.f.area, 'ทุกโซน'), S.f.area);
    setSel($('#f_sys'), opts(systems(rows), S.f.system, 'ทุกระบบ'), S.f.system);
    setSel($('#f_asg'), opts(DFC.assignees(rows), S.f.assignee, 'ทุกผู้รับผิดชอบ'), S.f.assignee);
    document.querySelectorAll('[data-fst]').forEach(function (b) { var on = S.f.status.indexOf(b.dataset.fst) >= 0; b.setAttribute('aria-pressed', String(on)); b.classList.toggle('on', on); });
    $('#f_over').checked = !!S.f.overdue;
    if ($('#f_q').value !== S.f.q && document.activeElement !== $('#f_q')) $('#f_q').value = S.f.q;
    // counts
    var base = DFC.filter(rows, Object.assign(fNoStatus(), list ? {} : { planId: cp ? cp.id : '__none' }), today());
    var c = DFC.counts(base, today()), un = base.filter(unsynced).length;
    var orphans = Q.filter(function (o) { return (o.stale || o.fail) && (!o.pid || o.pid === S.pid) && !rows.some(function (d) { return d.id === o.id; }); });
    var ch = '<span class="k-open" data-cnt="open">เปิดอยู่ <b>' + c.open + '</b></span><span class="k-fixed" data-cnt="fixed">แก้แล้ว รอตรวจ <b>' + c.fixed + '</b></span>' +
      '<span class="k-closed" data-cnt="closed">ปิดแล้ว <b>' + c.closed + '</b></span><span class="k-over" data-cnt="overdue">เกินกำหนด <b>' + c.overdue + '</b></span>' +
      '<span class="k-unsync" data-cnt="unsync">' + UNSYNC + ' <b>' + un + '</b></span>' +
      (orphans.length ? '<span class="k-unsync" id="df_orphans">ไม่ได้บันทึก: ' + NOROW + ' <b>' + orphans.length + '</b> <button type="button" class="btn" id="df_orphan">ยกเลิก</button></span>' : '');
    var ce = $('#df_counts'); if (ce.dataset.h !== ch) { ce.innerHTML = ch; ce.dataset.h = ch; }
  }

  function ensureMain() {
    var m = $('#df_main');
    if (m.dataset.built === '1') return;
    m.dataset.built = '1';
    m.innerHTML = '<div id="df_stagebox"><div id="df_stage"></div><div id="df_empty" hidden></div>' +
      '<div id="df_placebar" hidden><span>แตะบนแบบตรงจุดที่พบ defect</span><button type="button" class="btn" id="df_place_x">ยกเลิก</button></div></div>' +
      '<div id="df_listbox" hidden><div id="df_bulk" hidden></div><div id="df_list"></div></div>' +
      '<aside class="dfside sheet" id="df_side" hidden><section id="df_sheet" hidden></section><section id="df_card" hidden></section></aside>';
  }
  function paint() {
    if (!document.getElementById('df_main')) return;
    renderHeader();
    if (!S.me) return;
    var rows = viewRows();
    renderBar(rows);
    if (!S.pid) { $('#df_main').dataset.built = ''; $('#df_main').innerHTML = '<p class="empty">เลือกโปรเจกต์มุมบน</p>'; destroyPv(); return; }
    if (!ready()) { if ($('#df_main').dataset.built !== '1') $('#df_main').innerHTML = '<p class="empty">กำลังโหลด…</p>'; return; }
    ensureMain();
    if (S.sel && !rows.some(function (d) { return d.id === S.sel; })) { S.sel = null; S.edit = null; S.note = null; }
    $('#df_stagebox').hidden = S.view !== 'plan';
    $('#df_listbox').hidden = S.view !== 'list';
    if (S.view === 'plan') paintPlan(rows); else paintList(rows);
    paintSide(rows);
  }

  /* ---- drawing view ---- */
  function destroyPv() { if (pv) { pv.destroy(); pv = null; pvKey = ''; } }
  function pinsOf() {
    var cp = curPlan(); if (!cp) return [];
    var t = today(), rows = viewRows();
    var list = DFC.filter(rows, Object.assign({}, S.f, { planId: cp.id }), t);
    if (S.sel && !list.some(function (d) { return d.id === S.sel; })) list = list.concat(rows.filter(function (d) { return d.id === S.sel && d.planId === cp.id; }));
    var out = list.map(function (d) {
      return { id: d.id, x: +d.x, y: +d.y, no: d.no || '', status: d.status, overdue: DFC.isOverdue(d, t), selected: d.id === S.sel, unsync: unsynced(d) };
    });
    if (S.sheet && S.sheet.planId === cp.id) out.push({ id: '__new', x: S.sheet.x, y: S.sheet.y, no: '', status: 'open', overdue: false, selected: true, unsync: true });
    return out;
  }
  function paintPlan() {
    var cp = curPlan(), em = $('#df_empty');
    if (!cp) { destroyPv(); em.hidden = false; em.textContent = 'ยังไม่มีแบบในโปรเจกต์นี้ — เพิ่มแบบได้ที่ Daily Report → แท็บ แบบ plan'; return; }
    em.hidden = true;
    var key = cp.id + '|' + cp.fileId + '|' + JSON.stringify(cp.zones || []) + '|' + cp.w + 'x' + cp.h;
    if (key !== pvKey) {
      destroyPv(); pvKey = key;
      pv = new DFP.PinView($('#df_stage'), cp, {
        pins: pinsOf,
        onTap: onPinTap,
        onPlace: onPlace,
        onMove: onMove,
        canMove: function (id) { var d = rowOf(id); return !!d && !d._fixWait && !badOp(id) && DFC.canAct(d, 'move', me()); }
      });
    }
    pv.setMode(S.place ? 'place' : 'view');
    $('#df_placebar').hidden = !S.place;
  }
  function onPinTap(id) {
    if (id === '__new') return;
    if (!id) { if (S.sel && !S.edit && !S.note) { S.sel = null; S.delArm = false; paint(); } return; }
    openCard(id);
  }
  function openCard(id) {
    if (S.sel !== id) { S.edit = null; S.note = null; S.delArm = false; }
    S.sel = id; S.sheet = null; paint();
  }
  function onPlace(x, y) {
    var cp = curPlan(); if (!cp) return;
    S.place = false;
    S.sheet = { planId: cp.id, x: x, y: y, area: DFC.areaOf(cp, x, y), photos: [], err: '',
      vals: { system: cp.system ? DRC.sysName(cp.system) : '', title: '', detail: '', assignee: '', due: plusDays(today(), 7) } };
    S.sel = null; S.edit = null; S.note = null;
    paint();
    setTimeout(function () { var t = $('#s_title'); if (t && wide()) t.focus(); }, 0);
  }
  function onMove(id, x, y) {
    var d = rowOf(id), cp = curPlan();
    if (!d || !cp || d._fixWait || !DFC.canAct(d, 'move', me())) { paint(); return; }   // แก้แล้ว waiting: as if fixed
    enqueue('act', id, ['move', { x: x, y: y, area: DFC.areaOf(cp, x, y) }], LABEL.move, d.rev).then(null, function (e) { say(e && e.code === 'STALE' ? MSG_STALE : errText(e)); });
  }

  /* ---- side: add sheet / card ---- */
  function paintSide(rows) {
    var side = $('#df_side'), sh = $('#df_sheet'), cd = $('#df_card');
    var d = S.sel ? rows.filter(function (x) { return x.id === S.sel; })[0] : null;
    side.hidden = !S.sheet && !d;
    sh.hidden = !S.sheet; cd.hidden = !d;
    var key = S.sheet ? 'sheet' : d ? d.id + (S.edit ? ':e' : '') : '';
    var moved = key !== side.dataset.k;
    if (S.sheet) put(sh, sheetHtml());
    else sh.innerHTML = '';
    if (d) { cd.dataset.id = d.id; put(cd, cardHtml(d)); } else { cd.innerHTML = ''; delete cd.dataset.id; }
    if (moved) {                                 // another defect / the sheet / the edit form: from the top
      side.dataset.k = key; side.scrollTop = 0;
      var at = S.sheet ? S.sheet : d;
      if (at && pv && S.view === 'plan' && !side.hidden && getComputedStyle(side).position === 'absolute') {   // iPad portrait: keep the spot above the sheet
        var st = $('#df_stage').getBoundingClientRect(), sr = side.getBoundingClientRect();
        pv.reveal(+at.x, +at.y, Math.max(0, st.bottom - sr.top));
      }
    }
  }
  /** set innerHTML only when it changed; keep the focused field and its caret */
  function put(el, h) {
    if (el.dataset.h === h) return;
    var a = document.activeElement, fid = a && el.contains(a) && a.id, ss = null, se = null;
    try { if (fid) { ss = a.selectionStart; se = a.selectionEnd; } } catch (e) {}
    el.innerHTML = h; el.dataset.h = h;
    if (fid) { var n = document.getElementById(fid); if (n) { n.focus(); try { if (ss != null) n.setSelectionRange(ss, se); } catch (e) {} } }
  }
  function field(id, label, v, extra) { return '<label class="f">' + label + '<input id="' + id + '" value="' + esc(v) + '" autocomplete="off"' + (extra || '') + '></label>'; }
  function sysSelect(id, v, rows) {
    var list = systems(rows); if (v && list.indexOf(v) < 0) list.push(v);
    return '<label class="f">ระบบ<select id="' + id + '">' + (v ? '' : '<option value=""></option>') + list.map(function (s) { return '<option' + (s === v ? ' selected' : '') + '>' + esc(s) + '</option>'; }).join('') + '</select></label>';
  }
  function asgList(rows) { return '<datalist id="df_asgl">' + DFC.assignees(rows).map(function (a) { return '<option value="' + esc(a) + '">'; }).join('') + '</datalist>'; }
  function sheetHtml() {
    var s = S.sheet, v = s.vals, rows = viewRows(), cp = planOf(s.planId);
    return '<div class="hd"><b>เพิ่ม defect</b><span class="sub">' + esc((cp ? cp.name : '') + (s.area ? ' · ' + s.area : '')) + '</span><button type="button" class="btn x" id="s_cancel">ยกเลิก</button></div>' +
      '<div class="bd"><div class="f">รูปก่อนแก้ (ไม่เกิน ' + MAX_PH + ' รูป)<div class="phs">' +
      s.photos.map(function (p, i) { return '<div class="ph">' + (thumb(p) ? '<img alt="" src="' + esc(thumb(p)) + '">' : '') + '<button type="button" data-sphdel="' + i + '" aria-label="ลบรูป">×</button></div>'; }).join('') +
      (s.photos.length < MAX_PH ? '<button type="button" class="btn phadd" id="s_cam">ถ่ายรูป</button><button type="button" class="btn phadd" id="s_pick">เลือกรูป</button>' : '') + '</div></div>' +
      sysSelect('s_sys', v.system, rows) +
      field('s_title', 'หัวข้อ (ต้องกรอก)', v.title, ' maxlength="300" enterkeyhint="next"') +
      '<label class="f">รายละเอียด<textarea id="s_detail" rows="3">' + esc(v.detail) + '</textarea></label>' +
      '<div class="two">' + field('s_asg', 'ผู้รับผิดชอบ', v.assignee, ' list="df_asgl"') + field('s_due', 'กำหนดเสร็จ', v.due, ' type="date"') + '</div>' + asgList(rows) +
      '<p class="err" id="s_err" role="alert">' + esc(s.err) + '</p>' +
      '<div class="acts"><button type="button" class="btn pri" id="s_save">บันทึก</button></div></div>';
  }
  function readSheet() {
    if (!S.sheet) return;
    var v = S.sheet.vals, g = function (id) { var e = document.getElementById(id); return e ? e.value : null; };
    [['system', 's_sys'], ['title', 's_title'], ['detail', 's_detail'], ['assignee', 's_asg'], ['due', 's_due']].forEach(function (k) { var x = g(k[1]); if (x !== null) v[k[0]] = x; });
  }
  function saveSheet() {
    readSheet();
    var s = S.sheet, v = s.vals;
    if (!v.title.trim()) { s.err = 'ใส่หัวข้อก่อน'; paint(); var t = $('#s_title'); if (t) t.focus(); return; }
    var id = newId('d');
    var row = { id: id, projectId: S.pid, planId: s.planId, x: s.x, y: s.y, area: s.area || '', system: v.system || '', title: v.title.trim(),
      detail: v.detail || '', assignee: (v.assignee || '').trim(), due: v.due || '', before: s.photos.slice(), after: [] };
    S.sheet = null; S.sel = id;
    enqueue('add', id, [row], 'เพิ่ม defect', 0);
  }

  function boss(d) { return !!S.me && (S.me.admin || String(d.createdBy || '').toLowerCase() === S.me.email.toLowerCase()); }
  function forAct(d) {                         // DFC.canAct sees a photo that is still uploading as there (the button waits for it)
    var c = Object.assign({}, d);
    if (Array.isArray(c.after)) c.after = c.after.map(function (p) { return p && p.lid ? { fileId: 'pending', cap: p.cap } : p; });
    return c;
  }
  function stc(d) { var s = DFC.STATUS[d.status] || DFC.STATUS.open; return '<span class="stc" style="background:' + s.color + '">' + esc(s.label) + '</span>'; }
  function cardHtml(d) {
    var M = me(), t = today(), cp = planOf(d.planId), bad = d._bad || badOp(d.id), ed = S.edit && S.edit.id === d.id ? S.edit : null;
    var canEdit = DFC.canAct(d, 'edit', M) && !bad;
    var h = '<div class="hd"><b id="c_no">' + esc(d.no || 'D-?') + '</b>' + stc(d) + (unsynced(d) ? '<span class="unsc">' + UNSYNC + '</span>' : '') +
      '<button type="button" class="btn x" id="c_x" aria-label="ปิด">×</button></div><div class="bd">';
    if (bad) {
      var lbl = esc(bad.label || '');
      var armed = bad.stale && (bad.armed || bad.stale.over);   // ลองอีกครั้ง showed the latest: a second tap sends against it
      if (bad.stale && bad.stale.over) h += '<div id="c_stale" role="alert"><span>' + esc(OVER_PH) + '</span><div class="phs">' +
        photoLists(bad).reduce(function (a, l) { return a.concat(l); }, []).map(function (p) {
          var u = thumb(p); return '<div class="ph">' + (u ? '<img alt="" src="' + esc(u) + '">' : '') + '<button type="button" data-opphdel="' + esc(p.lid) + '" aria-label="ลบรูปนี้">×</button></div>';
        }).join('') + '</div><div class="acts"><button type="button" class="btn" id="c_resend">ส่งอีกครั้ง</button><button type="button" class="btn" id="c_drop">ยกเลิก</button></div></div>';
      else h += '<div id="c_stale" role="alert">' + (bad.stale ? '<span>ไม่ได้บันทึก: มีคนแก้รายการนี้ก่อน — ' + lbl + '</span>' +
          (armed ? '<span>ด้านล่างคือฉบับล่าสุด — กด “ส่งอีกครั้ง” เพื่อบันทึก ' + lbl + ' ลงบนฉบับนี้</span>' : '')
        : '<span>ไม่ได้บันทึก: ' + lbl + ' — ' + esc(failWhy(bad)) + '</span>') +
        '<div class="acts">' + (bad.stale ? (armed ? '<button type="button" class="btn" id="c_resend">ส่งอีกครั้ง</button>' : '<button type="button" class="btn" id="c_retry">ลองอีกครั้ง</button>') : '') +
        '<button type="button" class="btn" id="c_drop">ยกเลิก</button></div></div>';
    }
    if (ed) {
      var v = ed.vals, rows = viewRows();
      h += sysSelect('e_sys', v.system, rows) + field('e_title', 'หัวข้อ', v.title, ' maxlength="300"') +
        '<label class="f">รายละเอียด<textarea id="e_detail" rows="3">' + esc(v.detail) + '</textarea></label>' +
        '<div class="two">' + field('e_asg', 'ผู้รับผิดชอบ', v.assignee, ' list="df_asgl"') + field('e_due', 'กำหนดเสร็จ', v.due, ' type="date"') + '</div>' + asgList(rows) +
        '<p class="err" id="e_err" role="alert">' + esc(ed.err || '') + '</p>' +
        '<div class="acts"><button type="button" class="btn" id="e_cancel">ยกเลิก</button><button type="button" class="btn pri" id="e_save"' + (ed.busy ? ' disabled' : '') + '>' + (ed.busy ? 'กำลังบันทึก…' : 'บันทึก') + '</button></div>';
    } else {
      h += '<div style="font-size:17px;font-weight:700;overflow-wrap:anywhere">' + esc(d.title) + '</div>' +
        (d.detail ? '<div style="white-space:pre-wrap;overflow-wrap:anywhere">' + esc(d.detail) + '</div>' : '') +
        '<dl class="info"><dt>แบบ</dt><dd>' + (cp ? esc(cp.name || '') : '<span class="over">' + NOPLAN + '</span>') + '</dd>' +
        '<dt>โซน</dt><dd>' + esc(d.area || '—') + '</dd><dt>ระบบ</dt><dd>' + esc(d.system || '—') + '</dd>' +
        '<dt>ผู้รับผิดชอบ</dt><dd>' + esc(d.assignee || '—') + '</dd>' +
        '<dt>กำหนดเสร็จ</dt><dd' + (DFC.isOverdue(d, t) ? ' class="over"' : '') + '>' + esc(fmtDate(d.due) || '—') + (DFC.isOverdue(d, t) ? ' (เกินกำหนด)' : '') + '</dd>' +
        '<dt>เปิดโดย</dt><dd>' + esc(d.createdName || d.createdBy || '') + ' · ' + esc(fmtAt(d.createdAt)) + '</dd></dl>';
    }
    // actions
    if (!ed) {
      var a = '';
      if (S.note) {
        h += '<div class="notebox"><label class="f">' + esc(LABEL[S.note.act]) + ' — เหตุผล (ต้องกรอก)<textarea id="c_note" rows="2">' + esc(S.note.text || '') + '</textarea></label>' +
          '<p class="err" id="c_note_err" role="alert">' + esc(S.note.err || '') + '</p>' +
          '<div class="acts"><button type="button" class="btn" id="c_note_x">ยกเลิก</button><button type="button" class="btn pri" id="c_note_ok">' + esc(LABEL[S.note.act]) + '</button></div></div>';
      } else if (!bad) {
        if (d._fixWait) a += '<button type="button" class="btn pri" id="c_fixed" disabled>' + WAIT_PH + '</button>';
        else if (d.status === 'open') a += '<button type="button" class="btn pri" id="c_fixed"' + (DFC.canAct(forAct(d), 'fixed', M) ? '' : ' disabled title="ใส่รูปหลังแก้ก่อน"') + '>แก้แล้ว</button>';
        if (DFC.canAct(d, 'close', M)) a += '<button type="button" class="btn pri" id="c_close">ปิดงาน</button>';
        if (DFC.canAct(d, 'reject', M)) a += '<button type="button" class="btn" id="c_reject">ส่งกลับแก้ใหม่</button>';
        if (DFC.canAct(d, 'reopen', M)) a += '<button type="button" class="btn" id="c_reopen">เปิดใหม่</button>';
        if (canEdit) a += '<button type="button" class="btn" id="c_edit">แก้ไข</button>';
        if (S.view === 'list' && cp) a += '<button type="button" class="btn" id="c_show">ดูบนแบบ</button>';
        if (DFC.canAct(d, 'delete', M) && !d._fixWait) a += '<button type="button" class="btn' + (S.delArm ? ' danger' : '') + '" id="c_del">' + (S.delArm ? 'แตะอีกครั้งเพื่อลบ' : 'ลบ') + '</button>';
        if (d.status === 'open' && !d._fixWait && !DFC.canAct(forAct(d), 'fixed', M)) h += '<p class="sub">กด “แก้แล้ว” ได้เมื่อมีรูปหลังแก้อย่างน้อย 1 รูป</p>';
        if (d.status === 'open' && !d._fixWait && DFC.canAct(d, 'move', M) && S.view === 'plan') h += '<p class="sub">ลากหมุดบนแบบเพื่อย้ายตำแหน่ง</p>';
      }
      if (a) h += '<div class="acts">' + a + '</div>';
    }
    // photos
    var live = d.status === 'open' || d.status === 'fixed', canPh = live && !bad;
    var befDel = canPh;
    h += '<div class="f c-before">รูปก่อนแก้<div class="phs">' + (d.before || []).map(function (p, i) { return phHtml(p, befDel, i, 'before'); }).join('') +
      (canPh && (d.before || []).length < MAX_PH ? '<button type="button" class="btn phadd" id="c_addbefore">+ รูปก่อนแก้</button>' : '') + '</div></div>';
    h += '<div class="f c-after">รูปหลังแก้<div class="phs">' + (d.after || []).map(function (p, i) {
      var rest = (d.after || []).filter(function (x, j) { return j !== i && x && x.fileId; });
      var del = canPh && !(d.status === 'fixed' && !rest.length);       // a fixed defect keeps an uploaded after photo
      return phHtml(p, del, i, 'after');
    }).join('') + (canPh && (d.after || []).length < MAX_PH ? '<button type="button" class="btn phadd" id="c_addafter">+ รูปหลังแก้</button>' : '') + '</div></div>';
    // log
    var log = Array.isArray(d.log) ? d.log : [];
    h += '<div class="f">ประวัติ<ul id="c_log">' + log.map(function (l) {
      return '<li data-act="' + esc(l.act) + '"' + (l.pend ? ' style="opacity:.6"' : '') + '><b>' + esc(LOGNAME[l.act] || l.act) + '</b> <span class="n">' + esc(l.name || l.by || '') + ' · ' + esc(fmtAt(l.at)) + (l.pend ? ' · ' + UNSYNC : '') + '</span>' +
        (l.note ? '<q>' + esc(l.note) + '</q>' : '') + '</li>';
    }).join('') + '</ul></div>';
    return h + '</div>';
  }
  function readEdit() {
    if (!S.edit) return;
    var v = S.edit.vals, g = function (id) { var e = document.getElementById(id); return e ? e.value : null; };
    [['system', 'e_sys'], ['title', 'e_title'], ['detail', 'e_detail'], ['assignee', 'e_asg'], ['due', 'e_due']].forEach(function (k) { var x = g(k[1]); if (x !== null) v[k[0]] = x; });
  }
  async function saveEdit() {
    readEdit();
    var ed = S.edit, d = rowOf(ed.id); if (!d || ed.busy) return;
    var v = ed.vals, patch = {};
    if (!v.title.trim()) { ed.err = 'ใส่หัวข้อก่อน'; paint(); return; }
    ['system', 'title', 'detail', 'assignee', 'due'].forEach(function (k) {
      var nv = k === 'title' || k === 'assignee' ? v[k].trim() : v[k];
      if (nv !== ed.init[k]) patch[k] = nv;
    });
    if (!Object.keys(patch).length) { S.edit = null; paint(); return; }
    ed.busy = true; ed.err = ''; paint();
    var pr = enqueue('edit', d.id, [patch], 'แก้ไข', d.rev);
    if (pr.op.prev && Q.some(function (o) { return o.opId === pr.op.prev; })) {   // waits behind an earlier op: the form closes now,
      if (S.edit === ed) S.edit = null;                                            // the card shows it as ยังไม่ซิงก์
      paint();
      pr.then(null, function (e) { say(e && e.code === 'STALE' ? MSG_STALE : errText(e)); paint(); });
      return;
    }
    pr.op.form = true;                            // its form stays open while it is sent
    try {
      await pr;
      if (S.edit === ed) S.edit = null;
    } catch (e) {
      ed.busy = false;
      if (e && e.code === 'STALE') {
        say(MSG_STALE);
        await fetchLatest(ed.id);
        var nd = rowOf(ed.id);
        if (nd && S.edit === ed) {                   // the form now starts from the latest: fields not typed in take its values,
          readEdit();                                // the ones typed in keep what was typed (sent again by บันทึก)
          ['system', 'title', 'detail', 'assignee', 'due'].forEach(function (k) {
            var lv = nd[k] || '';
            if (ed.vals[k] === ed.init[k]) ed.vals[k] = lv;
            ed.init[k] = lv;
          });
        }
      } else ed.err = errText(e);
    }
    paint();
  }
  async function doAct(d, act, data) {
    try { await enqueue('act', d.id, [act, data || {}], LABEL[act], d.rev); }
    catch (e) { say(e && e.code === 'STALE' ? MSG_STALE : errText(e)); }
    paint();
  }
  /** a photo change as a delta on one list: {add:[photos]} or {remove:[fileId|lid]} (sent onto the latest list) */
  function photoEdit(d, list, delta, label) {
    var patch = { ph: {} }; patch.ph[list] = { add: delta.add || [], remove: delta.remove || [] };
    enqueue('edit', d.id, [patch], label, d.rev).then(null, function (e) { say(e && e.code === 'STALE' ? MSG_STALE : errText(e)); paint(); });
  }
  /** ลองอีกครั้ง (1st tap): load and show the latest; the op is done if it is already in, refused if no longer possible,
      else armed: ส่งอีกครั้ง (2nd tap, resend) sends it against the latest rev */
  async function retryStale(op) {
    var latest = await fetchLatest(op.id);
    if (Q.indexOf(op) < 0) return;
    if (latest && reflects(op, latest)) { dropOp(op); paint(); return; }
    var d = rowOf(op.id), M = me();
    if (!d) { delete op.stale; op.fail = { code: 'NOTFOUND' }; taint(op); saveQ(); paint(); return; }
    var ok = op.kind === 'edit' ? DFC.canAct(d, 'edit', M) : op.kind === 'act' ? DFC.canAct(op.args[0] === 'fixed' ? forAct(d) : d, op.args[0], M) : true;
    if (!ok) { delete op.stale; op.fail = { code: 'BAD', why: 'ทำไม่ได้แล้ว (ตอนนี้: ' + (DFC.STATUS[d.status] || { label: d.status }).label + ')' }; }
    else op.armed = true;
    saveQ(); paint();
  }
  function resendStale(op) {
    var srv = S.rows.filter(function (x) { return x.id === op.id; })[0];
    if (srv) setRev(op, +srv.rev || 0);           // a rebase: later ops of this defect must be confirmed again (taint)
    taint(op);
    delete op.stale; delete op.armed; op.queued = true;
    saveQ(); paint(); pumpUploads(); runQueue();
  }

  /* ---- list view ---- */
  function sorted(list) {
    var k = S.sort, ages = {};
    list.forEach(function (d) { ages[d.id] = DFC.exportRows([d], [])[0].age; });
    var num = function (d) { var m = /(\d+)$/.exec(d.no || ''); return m ? +m[1] : 1e9; };
    return list.slice().sort(function (a, b) {
      if (k === 'due') { var x = a.due || '9999', y = b.due || '9999'; if (x !== y) return x < y ? -1 : 1; }
      else if (k === 'age') { if (ages[a.id] !== ages[b.id]) return ages[b.id] - ages[a.id]; }
      return num(a) - num(b) || String(a.createdAt || '').localeCompare(String(b.createdAt || ''));
    });
  }
  function paintList(rows) {
    var t = today(), list = sorted(filtered(rows)), W = wide();
    Object.keys(S.bulk).forEach(function (id) { if (!list.some(function (d) { return d.id === id; })) delete S.bulk[id]; });
    var nsel = Object.keys(S.bulk).length;
    var b = $('#df_bulk');
    b.hidden = !nsel && !S.bulkRes;
    put(b, nsel ? '<b>เลือก ' + nsel + ' รายการ</b>' + '<input id="b_asg" list="df_asgb" placeholder="ผู้รับผิดชอบใหม่" aria-label="ผู้รับผิดชอบใหม่" autocomplete="off">' +
      '<datalist id="df_asgb">' + DFC.assignees(rows).map(function (a) { return '<option value="' + esc(a) + '">'; }).join('') + '</datalist>' +
      '<input id="b_due" type="date" aria-label="กำหนดเสร็จใหม่"><button type="button" class="btn pri" id="b_apply"' + (S.bulkBusy ? ' disabled' : '') + '>' + (S.bulkBusy ? 'กำลังเปลี่ยน…' : 'เปลี่ยน') + '</button>' +
      '<button type="button" class="btn" id="b_clear">ยกเลิกที่เลือก</button><div id="b_res" role="status">' + esc(S.bulkRes) + '</div>'
      : '<div id="b_res" role="status">' + esc(S.bulkRes) + '</div><button type="button" class="btn" id="b_close">ปิด</button>');
    var box = $('#df_list');
    if (!list.length) { put(box, '<p class="empty">ไม่มีรายการตามตัวกรองนี้</p>'); return; }
    var cell = function (d) {
      var cp = planOf(d.planId), over = DFC.isOverdue(d, t), age = DFC.exportRows([d], [])[0].age, ph = (d.before || [])[0], u = ph ? thumb(ph) : '';
      return {
        sel: '<label class="selb"><input type="checkbox" data-sel="' + esc(d.id) + '"' + (S.bulk[d.id] ? ' checked' : '') + ' aria-label="เลือก ' + esc(d.no || 'D-?') + '"></label>',
        no: esc(d.no || 'D-?') + (unsynced(d) ? ' <span class="unsc">' + UNSYNC + '</span>' : ''),
        th: u ? '<img class="thumb" alt="" src="' + esc(u) + '">' : '<span class="nothumb"></span>',
        title: esc(d.title), zone: cp ? esc(d.area || '—') : '<span class="over">' + NOPLAN + '</span>' + (d.area ? ' · ' + esc(d.area) : ''),
        system: esc(d.system || '—'), assignee: esc(d.assignee || '—'), due: esc(fmtDate(d.due) || '—'), dueCls: over ? 'over' : '',
        status: stc(d), age: age + ' วัน'
      };
    };
    var h;
    if (W) {
      h = '<table><thead><tr><th></th><th>เลขที่</th><th>รูป</th><th>หัวข้อ</th><th>โซน</th><th>ระบบ</th><th>ผู้รับผิดชอบ</th><th>กำหนดเสร็จ</th><th>สถานะ</th><th>อายุ</th></tr></thead><tbody>' +
        list.map(function (d) {
          var c = cell(d);
          return '<tr data-row="' + esc(d.id) + '"' + (d.id === S.sel ? ' class="on"' : '') + '><td class="sel">' + c.sel + '</td><td data-c="no">' + c.no + '</td><td>' + c.th + '</td>' +
            '<td data-c="title">' + c.title + '</td><td data-c="zone">' + c.zone + '</td><td data-c="system">' + c.system + '</td><td data-c="assignee">' + c.assignee + '</td>' +
            '<td data-c="due" class="' + c.dueCls + '">' + c.due + '</td><td data-c="status">' + c.status + '</td><td data-c="age">' + c.age + '</td></tr>';
        }).join('') + '</tbody></table>';
    } else {
      h = '<div class="cards">' + list.map(function (d) {
        var c = cell(d);
        return '<div class="dcard" data-row="' + esc(d.id) + '">' + c.sel + c.th + '<div class="t"><div><b data-c="no">' + c.no + '</b> <span data-c="status">' + c.status + '</span></div>' +
          '<b data-c="title">' + c.title + '</b><div class="m"><span data-c="zone">' + c.zone + '</span><span data-c="system">' + c.system + '</span><span data-c="assignee">' + c.assignee + '</span>' +
          '<span data-c="due" class="' + c.dueCls + '">กำหนด ' + c.due + '</span><span data-c="age">' + c.age + '</span></div></div></div>';
      }).join('') + '</div>';
    }
    put(box, h);
  }
  async function bulkApply() {
    var asg = ($('#b_asg') || {}).value || '', due = ($('#b_due') || {}).value || '';
    asg = asg.trim();
    if (!asg && !due) { S.bulkRes = 'ใส่ผู้รับผิดชอบหรือกำหนดเสร็จที่จะเปลี่ยนก่อน'; paint(); return; }
    var ids = Object.keys(S.bulk), rows = viewRows(), okN = 0, bad = [];
    S.bulkBusy = true; S.bulkRes = ''; paint();
    for (var i = 0; i < ids.length; i++) {
      var d = rows.filter(function (x) { return x.id === ids[i]; })[0];
      if (!d) continue;
      if (unsynced(d) || !DFC.canAct(d, 'edit', me())) { bad.push(d.no || 'D-?'); continue; }
      var patch = {}; if (asg) patch.assignee = asg; if (due) patch.due = due;
      try {
        var r = await GDB.defects.edit(d.id, patch, d.rev);
        var srv = S.rows.filter(function (x) { return x.id === d.id; })[0];
        if (srv) { Object.assign(srv, patch); srv.rev = r.rev; }
        okN++;
      } catch (e) { bad.push(d.no || 'D-?'); }
    }
    S.bulkBusy = false; S.bulk = {};
    S.bulkRes = 'เปลี่ยนแล้ว ' + okN + ' · ไม่สำเร็จ ' + bad.length + (bad.length ? ' — ' + bad.join(', ') : '');
    paint();
  }

  /* ---------------- events ---------------- */
  function pickPhotos(cb, cam) {
    var inp = cam ? $('#df_cam') : $('#df_file');
    inp.value = '';
    inp.onchange = function () { var fs = Array.prototype.slice.call(inp.files || []); inp.value = ''; if (fs.length) cb(fs); };
    inp.click();
  }
  document.addEventListener('click', function (e) {
    var b = e.target.closest && e.target.closest('button,[data-row]');
    if (!b) return;
    var id = b.id;
    if (b.matches('[data-fst]')) {
      var k = b.dataset.fst, i = S.f.status.indexOf(k);
      if (i >= 0) S.f.status.splice(i, 1); else S.f.status.push(k);
      paint(); return;
    }
    if (id === 'df_vplan' || id === 'df_vlist') { setView(id === 'df_vplan' ? 'plan' : 'list'); return; }
    if (id === 'df_add') { if (S.view !== 'plan') setView('plan'); S.place = true; S.sheet = null; S.sel = null; S.edit = null; paint(); return; }
    if (id === 'df_place_x') { S.place = false; paint(); return; }
    if (id === 'df_fit') { if (pv) pv.fit(); return; }
    if (id === 'df_xl') { doExcel(); return; }
    if (id === 'df_pdf') { doPrint(); return; }
    if (id === 'df_orphan') {                     // ยกเลิก: the ops whose defect is gone (their photos are dropped with them)
      var vr = viewRows();
      Q.filter(function (o) { return (o.stale || o.fail) && (!o.pid || o.pid === S.pid) && !vr.some(function (d) { return d.id === o.id; }); }).forEach(dropOp);
      paint(); return;
    }
    // add sheet
    if (id === 's_cancel') { S.sheet = null; paint(); return; }
    if (id === 's_save') { saveSheet(); return; }
    if (id === 's_pick' || id === 's_cam') {
      readSheet(); var sh = S.sheet;
      pickPhotos(function (fs) { keepPhotos(fs, MAX_PH - sh.photos.length).then(function (l) { sh.photos = sh.photos.concat(l); paint(); }); }, id === 's_cam');
      return;
    }
    if (b.dataset.sphdel !== undefined && S.sheet) { readSheet(); S.sheet.photos.splice(+b.dataset.sphdel, 1); paint(); return; }
    // card
    var d = S.sel ? rowOf(S.sel) : null;
    if (id === 'c_x') { S.sel = null; S.edit = null; S.note = null; paint(); return; }
    if (d) {
      if (id !== 'c_del') S.delArm = false;
      if (id === 'c_fixed') { doAct(d, 'fixed'); return; }   // after photos go first in their own edit ops (queue order); the server checks the stored after
      if (id === 'c_close') { doAct(d, 'close'); return; }
      if (id === 'c_reject' || id === 'c_reopen') { S.note = { act: id.slice(2), text: '', err: '' }; paint(); var n = $('#c_note'); if (n) n.focus(); return; }
      if (id === 'c_note_x') { S.note = null; paint(); return; }
      if (id === 'c_note_ok' && S.note) {
        var txt = ($('#c_note') || {}).value || '';
        if (!txt.trim()) { S.note.text = txt; S.note.err = 'ใส่เหตุผลก่อน'; paint(); return; }
        var a = S.note.act; S.note = null; doAct(d, a, { note: txt.trim() }); return;
      }
      if (id === 'c_del') { if (!S.delArm) { S.delArm = true; paint(); return; } S.delArm = false; S.sel = null; doAct(d, 'delete'); return; }
      if (id === 'c_edit') {
        var init = { system: d.system || '', title: d.title || '', detail: d.detail || '', assignee: d.assignee || '', due: d.due || '' };
        S.edit = { id: d.id, init: init, vals: Object.assign({}, init), err: '' }; S.note = null; paint(); return;
      }
      if (id === 'e_cancel') { S.edit = null; paint(); return; }
      if (id === 'e_save') { saveEdit(); return; }
      if (id === 'c_show') { S.planId = d.planId; setView('plan'); return; }
      if (id === 'c_addbefore' || id === 'c_addafter') {
        var list = id === 'c_addafter' ? 'after' : 'before', cur = (d[list] || []).slice(), dd = d;
        pickPhotos(function (fs) { keepPhotos(fs, MAX_PH - cur.length).then(function (l) { if (l.length) photoEdit(rowOf(dd.id) || dd, list, { add: l }, 'เพิ่มรูป'); }); });
        return;
      }
      if (b.dataset.phdel) {
        var p = b.dataset.phdel.split(':'), arr = (d[p[0]] || []).slice(), gone = arr.splice(+p[1], 1)[0];
        if (!gone || (p[0] === 'after' && d.status === 'fixed' && !arr.some(function (x) { return x && x.fileId; }))) return;   // never the last uploaded after photo
        photoEdit(d, p[0], { remove: [gone.fileId || gone.lid] }, 'ลบรูป'); return;
      }
    }
    var bad = S.sel && badOp(S.sel);
    if (id === 'c_retry' && bad && bad.stale) { retryStale(bad); return; }
    if (id === 'c_resend' && bad && bad.stale && (bad.armed || bad.stale.over)) { resendStale(bad); return; }
    if (b.dataset.opphdel && bad) {               // the held op: take one of its own new photos out
      photoLists(bad).forEach(function (l) { for (var i = l.length - 1; i >= 0; i--) if (l[i].lid === b.dataset.opphdel) l.splice(i, 1); });
      saveQ();                                      // (merges other tabs' ops first: a photo one of them holds stays)
      var still = Q.some(function (o) { return lidsOf(o).indexOf(b.dataset.opphdel) >= 0; });
      if (!still) { delete PHF[b.dataset.opphdel]; idbDel(pk(b.dataset.opphdel)); }
      saveQ(); paint(); return;
    }
    if (id === 'c_drop' && bad) {
      var wasAdd = bad.kind === 'add'; taint(bad); dropOp(bad);
      if (wasAdd) S.sel = null;
      paint(); return;
    }
    // list
    if (id === 'b_apply') { bulkApply(); return; }
    if (id === 'b_clear') { S.bulk = {}; paint(); return; }
    if (id === 'b_close') { S.bulkRes = ''; paint(); return; }
    if (b.dataset.row && !e.target.closest('label.selb,input')) { openCard(b.dataset.row); return; }
  });
  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'proj') { switchProject(t.value); return; }
    if (t.id === 'df_plan') {
      S.planId = t.value; S.place = false; S.sheet = null;
      if (S.view === 'plan' && S.sel) { var d = rowOf(S.sel); if (!d || d.planId !== t.value) S.sel = null; }
      if (S.pid) lsSet('defect-plan:' + S.pid, S.planId || null);
      paint(); return;
    }
    if (t.id === 'df_sort') { S.sort = t.value; paint(); return; }
    if (t.id === 'f_area') { S.f.area = t.value; paint(); return; }
    if (t.id === 'f_sys') { S.f.system = t.value; paint(); return; }
    if (t.id === 'f_asg') { S.f.assignee = t.value; paint(); return; }
    if (t.id === 'f_over') { S.f.overdue = t.checked; paint(); return; }
    if (t.dataset && t.dataset.sel) { if (t.checked) S.bulk[t.dataset.sel] = 1; else delete S.bulk[t.dataset.sel]; S.bulkRes = ''; paint(); return; }
    if (/^s_/.test(t.id)) readSheet();
    if (/^e_/.test(t.id)) readEdit();
  });
  document.addEventListener('input', function (e) {
    var t = e.target;
    if (t.id === 'f_q') { S.f.q = t.value; paint(); return; }
    if (/^s_/.test(t.id)) readSheet();
    else if (/^e_/.test(t.id)) readEdit();
    else if (t.id === 'c_note' && S.note) S.note.text = t.value;
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && S.place) { S.place = false; paint(); }
  });
  var rsz = 0;
  window.addEventListener('resize', function () { clearTimeout(rsz); rsz = setTimeout(paint, 120); });
  function setView(v) {
    S.view = v; lsSet('defect-view', v); S.place = false;
    if (v === 'plan' && !planOf(S.planId)) { var p = plans()[0]; S.planId = p ? p.id : ''; }
    if (v === 'plan' && S.sel) { var d = rowOf(S.sel); if (d && planOf(d.planId)) S.planId = d.planId; }
    paint();
  }
  function urlParam(k) { try { return new URLSearchParams(location.search).get(k) || ''; } catch (e) { return ''; } }
  function urlFilter() {
    var st = urlParam('status').split(',').filter(function (x) { return x === 'open' || x === 'fixed' || x === 'closed'; });
    if (st.length) S.f.status = st;
    if (urlParam('overdue') === '1') S.f.overdue = true;
  }
  function switchProject(id) {
    S.pid = id; S.sel = null; S.sheet = null; S.edit = null; S.note = null; S.place = false; S.bulk = {}; S.bulkRes = '';
    S.f = { area: '', system: '', assignee: '', status: ['open', 'fixed'], overdue: false, q: '' };
    var p = project(); lsSet('mep-curproj', id ? { id: id, name: p ? p.name || id : id } : null);
    S.planId = (id && lsGet('defect-plan:' + id)) || '';
    destroyPv(); paint();
  }

  /* ---------------- subscriptions ---------------- */
  function subscribe() {
    if (subscribed) return;
    subscribed = true;
    DB.collection('projects').onSnapshot(function (snap) {
      S.projects = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); }).sort(function (a, b) { return thSort(a.name || '', b.name || ''); });
      S.projLoaded = true;
      if (!S.pid) {
        var up = urlParam('project'), want = lsGet('mep-curproj'), id = up && S.projects.some(function (p) { return p.id === up; }) ? up : want && (want.id || want);
        if (S.projects.some(function (p) { return p.id === id; })) {
          S.pid = id; S.planId = lsGet('defect-plan:' + id) || '';
          if (id === up) urlFilter();                      // a link from the Dashboard: ?project=<id>&status=open[,fixed]&overdue=1
        }
      }
      paint();
    }, function () {});
    DB.collection('x_drcfg').onSnapshot(function (snap) {
      S.drcfg = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
      S.drcfgLoaded = true; paint();
    }, function () { say('โหลดแบบไม่สำเร็จ — ลองรีเฟรช'); });
    if (S.supported) {
      DB.collection('defects').onSnapshot(function (snap) {
        S.rows = snap.docs.map(function (d) { return Object.assign({ id: d.id }, d.data() || {}); });
        S.rowsLoaded = true; paint();
      }, function () { say('โหลดรายการ defect ไม่สำเร็จ — ลองรีเฟรช'); });
    }
  }

  /* ---------------- sign-in (same gate as the other pages) ---------------- */
  var UI = { gate: null, bar: null, done: new WeakSet() };
  function gBtn(box) { if (!box || UI.done.has(box)) return; UI.done.add(box); try { GDB.renderButton(box); } catch (e) {} }
  function gate(show, text, googleBtn) {
    var g = UI.gate;
    if (!g && show) {
      g = UI.gate = document.createElement('div'); g.id = 'gdbgate';
      g.innerHTML = '<div class="lmcard"><img alt=""><h3>TEPUIA 75</h3><p class="sub">Defect</p><button type="button" class="btn pri" id="gdbsignin">เข้าสู่ระบบด้วย Google</button><div id="gdbgbtn"></div><p class="err" id="gdbmsg"></p><p class="sub" id="gdbpend"></p><a id="gatehome" href="./" style="display:inline-block;margin-top:10px;min-height:44px;line-height:44px;padding:0 12px;color:inherit;opacity:.8;text-decoration:underline">⌂ กลับหน้าแรก</a></div>';
      var logo = document.querySelector('.brand img'); g.querySelector('img').src = logo ? logo.getAttribute('src') : '';
      document.body.appendChild(g);
      g.querySelector('#gdbsignin').addEventListener('click', gdbSignIn);
    }
    if (!g) return;
    g.style.display = show ? 'flex' : 'none';
    if (!show) return;
    g.querySelector('#gdbmsg').textContent = text || '';
    g.querySelector('#gdbpend').textContent = text === MSG_NONET && keptPend() ? 'รายการที่ยังไม่ซิงก์ยังอยู่ในเครื่อง' : '';
    if (googleBtn) { g.querySelector('#gdbsignin').style.display = 'none'; gBtn(g.querySelector('#gdbgbtn')); }
  }
  function bar(show) {
    var b = UI.bar;
    if (!b && show) {
      b = UI.bar = document.createElement('div'); b.className = 'gdbbar'; b.setAttribute('role', 'alert');
      b.innerHTML = '<b>เข้าสู่ระบบอีกครั้ง</b><span>การเข้าสู่ระบบหมดอายุ — รายการที่ยังไม่ซิงก์ยังอยู่ในเครื่อง และจะส่งต่อหลังเข้าสู่ระบบ</span><div class="gdbbarbtn"></div>';
      document.body.appendChild(b);
    }
    if (!b) return;
    b.style.display = show ? 'flex' : 'none';
    if (show) gBtn(b.querySelector('.gdbbarbtn'));
  }
  /* Offline at sign-in (e.g. a reload with no network): the gate says so and sign-in is tried again by itself on `online`
     and every 30 s; when the last user of this page (the kept sign-in) has unsynced ops, the gate says they are kept. */
  var MSG_NONET = 'เชื่อมต่อระบบไม่ได้ — ตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง', GATE_RETRY_MS = 30000, gateT = null, signing = false;
  function keptPend() {
    var who = lsGet('defect-who'), q = who ? lsGet('defect-pend@' + who) : null;
    return Array.isArray(q) && q.length > 0;
  }
  function gateRetry(on) {
    if (!on) { clearInterval(gateT); gateT = null; window.removeEventListener('online', gdbSignIn); return; }
    if (gateT) return;
    gateT = setInterval(gdbSignIn, GATE_RETRY_MS);
    window.addEventListener('online', gdbSignIn);
  }
  function gdbSignIn() {
    if (signing) return;
    signing = true;
    GDB.signIn().then(function () { signing = false; gateRetry(false); }, function (e) {
      signing = false;
      var c = e && e.code;
      gateRetry(c === 'OFFLINE');
      if (c === 'denied') return;
      if (c === 'NO_PROMPT') { gate(true, '', true); return; }
      gate(true, c === 'OFFLINE' ? MSG_NONET : 'เข้าสู่ระบบไม่สำเร็จ — ลองอีกครั้ง', c !== 'OFFLINE');
    });
  }
  async function signedIn() {
    var u = GDB.user(), email = await u.id(); if (!email) return;
    var name = '', admin = false;
    try { var pr = await u.profiles([email]); name = (pr[email] && pr[email].name) || ''; } catch (e) {}
    try { admin = await u.can('admin'); } catch (e) {}
    var was = S.me && S.me.email;
    if (was && was !== email) { location.reload(); return; }   // another account on this tab: nothing of the previous user's stays in memory
    S.me = { email: email, name: name || email, admin: !!admin };
    lsSet('defect-who', email); gateRetry(false);
    if (!was) loadQ();
    S.supported = GDB.defects.supported();
    gate(false); bar(false);
    subscribe();
    paint();
    pumpUploads(); runQueue();
  }
  function boot() {
    var C = window.TEPUIA_CONFIG || {};
    if (!C.execUrl || !C.clientId || !window.GDB) {
      $('#df_main').innerHTML = '<p class="empty">หน้านี้ใช้กับระบบ Google ของทีมเท่านั้น — ยังไม่ได้ตั้งค่า (site/config.js)</p>';
      return;
    }
    DB = GDB.db();
    USERMENU.mount($('#who'), {   // unsent defects / photos are pushed first; else the confirm prompt
      beforeSignOut: async function () {
        pumpUploads(); runQueue();
        for (var i = 0; i < 40 && Q.some(function (o) { return !o.stale && !o.fail; }); i++) await new Promise(function (r) { setTimeout(r, 250); });
        return !Q.length;
      },
      afterSignOut: function () { location.reload(); }
    });
    gate(true);
    GDB.onAuth(function (ev) {
      if (ev === 'ok') { signedIn(); return; }
      if (ev === 'expired') { bar(true); return; }
      if (ev === 'denied') {
        subscribed = false; S.me = null; bar(false); Q = []; PHF = {}; DONE = {}; DONEL = []; SAVED = {}; dropMemory();
        S.projLoaded = false; S.drcfgLoaded = false; S.rowsLoaded = false;
        gate(true, 'บัญชีนี้ยังไม่ได้รับอนุญาต — ติดต่อผู้ดูแล', true); paint();
      }
    });
    GDB.onStatus(function (s) { if (s === 'ok') { backoff = 0; upLater = 0; pumpUploads(); runQueue(); } });
    GDB.init({ execUrl: C.execUrl, clientId: C.clientId, pollMs: C.pollMs }).then(gdbSignIn, function () {
      gate(true, 'โหลดระบบเข้าสู่ระบบของ Google ไม่ได้ — ตรวจอินเทอร์เน็ตแล้วรีเฟรชหน้านี้');
    });
  }


  /* ---------------- hand-out: Excel + PDF (print view) ---------------- */
  var MAX_PRINT = 200, TH_MAX = 300, PRINT_W = 1020, PRINT_H = 560,   // css px: 270 x 148 mm of the A4 landscape page
     MSG_OVER = 'รายการมากเกิน 200 — กรองให้แคบลงก่อนพิมพ์', MSG_NONE = 'ไม่มีรายการในตัวกรองนี้',
     MSG_NODRAW = 'โหลดแบบไม่สำเร็จ — ไม่ได้พิมพ์หมุดของแบบนี้';
  var XL_HEAD = ['เลขที่', 'หัวข้อ', 'โซน', 'ระบบ', 'ผู้รับผิดชอบ', 'กำหนดเสร็จ', 'สถานะ', 'วันที่แจ้ง', 'อายุ (วัน)'], XL_W = [10, 46, 12, 14, 22, 13, 16, 13, 10];
  var xlLoading = null, printUrls = [], printGen = 0;
  function noOf(d) { var m = /^D-0*(\d+)$/.exec(String(d.no || '')); return m ? +m[1] : 1e9; }
  function byNo(a, b) { return noOf(a) - noOf(b) || String(a.createdAt || '').localeCompare(String(b.createdAt || '')); }
  function isoDate(v) { return /^\d{4}-\d\d-\d\d$/.test(v || '') ? new Date(v + 'T00:00:00Z') : null; }
  function loadExcelJS() {
    if (window.ExcelJS) return Promise.resolve(window.ExcelJS);
    if (xlLoading) return xlLoading;
    xlLoading = new Promise(function (ok, fail) {
      var el = document.createElement('script');
      el.src = 'vendor/exceljs/exceljs.min.js'; el.async = true;
      el.onload = function () { window.ExcelJS ? ok(window.ExcelJS) : (xlLoading = null, fail(new Error('ExcelJS missing'))); };
      el.onerror = function () { xlLoading = null; fail(new Error('ExcelJS load failed')); };
      document.head.appendChild(el);
    });
    return xlLoading;
  }
  /** DFC.exportRows(...) rows -> Promise<Blob> (.xlsx, one sheet 'Defect': header + a row per defect, data only) */
  function excel(rows) {
    return loadExcelJS().then(function (E) {
      var wb = new E.Workbook(), ws = wb.addWorksheet('Defect'), thin = { style: 'thin', color: { argb: 'FF808080' } };
      XL_W.forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
      var h = ws.addRow(XL_HEAD);
      h.eachCell(function (c) {
        c.font = { bold: true, size: 11 }; c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
        c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9D9D9' } }; c.border = { top: thin, bottom: thin };
      });
      rows.forEach(function (r) {
        var x = ws.addRow([r.no, r.title, r.zone, r.system, r.assignee, isoDate(r.due) || r.due || '', r.status, isoDate(r.created) || '', r.age]);
        [6, 8].forEach(function (k) { if (x.getCell(k).value instanceof Date) x.getCell(k).numFmt = 'dd/mm/yyyy'; });
        x.getCell(2).alignment = { wrapText: true, vertical: 'top' };
      });
      ws.views = [{ state: 'frozen', ySplit: 1 }];
      ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
      return wb.xlsx.writeBuffer();
    }).then(function (buf) { return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }); });
  }
  function saveBlob(blob, name) {
    var u = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = u; a.download = name; a.style.display = 'none'; document.body.appendChild(a); a.click();
    setTimeout(function () { a.remove(); URL.revokeObjectURL(u); }, 60000);
  }
  function fileStem() {
    var pj = project(), n = String((pj && (pj.name || pj.id)) || 'defect').replace(/[\\/:*?"<>|\s]+/g, '_');
    return 'defect-' + n + '-' + today();
  }
  function doExcel() {
    if (!S.pid || !ready()) return;
    var list = filtered(viewRows()).sort(byNo);
    if (!list.length) { say(MSG_NONE); return; }
    var b = $('#df_xl'); b.disabled = true;
    excel(DFC.exportRows(list, plans())).then(function (blob) { saveBlob(blob, fileStem() + '.xlsx'); },
      function () { say('ส่งออก Excel ไม่สำเร็จ — ลองใหม่'); }).then(function () { b.disabled = false; });
  }

  function filterText() {
    var f = S.f, out = [], cp = S.view === 'list' && planOf(S.planId);
    out.push('แบบ: ' + (cp ? cp.name || 'แบบ' : 'ทุกแบบ'));
    if (f.area) out.push('โซน: ' + f.area);
    if (f.system) out.push('ระบบ: ' + f.system);
    if (f.assignee) out.push('ผู้รับผิดชอบ: ' + f.assignee);
    out.push('สถานะ: ' + (f.status.length ? ['open', 'fixed', 'closed'].filter(function (k) { return f.status.indexOf(k) >= 0; }).map(function (k) { return DFC.STATUS[k].label; }).join(', ') : 'ทั้งหมด'));
    if (f.overdue) out.push('เกินกำหนด');
    if (String(f.q || '').trim()) out.push('ค้นหา: ' + String(f.q).trim());
    return out.join(' · ');
  }
  function photoBlob(p) {
    if (!p) return Promise.resolve(null);
    if (p.lid) { var id0 = PHF[p.lid]; return blobOf(p.lid).then(function (b) { return b || (id0 ? fileBlob(id0) : null); }); }
    return p.fileId ? fileBlob(p.fileId) : Promise.resolve(null);
  }
  function fileBlob(id) { return fcGet(id); }
  function pool(tasks, n) {
    var i = 0, run = function () { return i >= tasks.length ? Promise.resolve() : tasks[i++]().then(run, run); };
    var w = []; for (var k = 0; k < n; k++) w.push(run());
    return Promise.all(w);
  }
  function clearPrint() {
    printUrls.forEach(function (u) { URL.revokeObjectURL(u); }); printUrls = [];
    var h = $('#dfprint'); if (h) h.innerHTML = '';
  }
  function pinNo(d) { var m = /^D-0*(\d+)$/.exec(String(d.no || '')); return m ? m[1] : '?'; }
  /** builds #dfprint from the current filter: per drawing (once) the drawing with numbered pins, then its table with the first
   *  before / after photo thumbnails (<= 300 px); resolves once every image is in. -> Promise<number|false> (false: > 200 / none) */
  function printBuild() {
    var list = filtered(viewRows()).sort(byNo), gen = ++printGen;
    clearPrint();
    if (list.length > MAX_PRINT) { say(MSG_OVER); return Promise.resolve(false); }
    if (!list.length) { say(MSG_NONE); return Promise.resolve(false); }
    var t = today(), groups = [], seen = {};
    plans().forEach(function (p) { seen[p.id] = { plan: p, list: [] }; groups.push(seen[p.id]); });
    list.forEach(function (d) {
      var g = seen[d.planId];
      if (!g) { g = seen[d.planId] = { plan: null, list: [] }; groups.push(g); }
      g.list.push(d);
    });
    groups = groups.filter(function (g) { return g.list.length; });
    var thumbs = [], html = '<div class="dfx-head"><b>Defect · ' + esc((project() || {}).name || S.pid) + '</b><div>' + esc(filterText()) + '</div><div>วันที่ ' +
      esc(fmtDate(t)) + ' · พิมพ์โดย ' + esc(S.me ? S.me.name : '') + ' · ' + list.length + ' รายการ</div></div>';
    groups.forEach(function (g, gi) {
      html += '<section class="dfx-plan" data-plan="' + esc(g.plan ? g.plan.id : '') + '"><h2>' + esc(g.plan ? (g.plan.name || 'แบบ') + ' · ' + DRC.sysName(g.plan.system) : NOPLAN) + '</h2>';
      if (g.plan) {
        html += '<div class="dfx-img" id="dfx_img' + gi + '">' + g.list.map(function (d) {
          var x = Math.min(1, Math.max(0, +d.x || 0)), y = Math.min(1, Math.max(0, +d.y || 0));
          return '<span class="dfx-pin" data-id="' + esc(d.id) + '" style="left:' + (x * 100).toFixed(4) + '%;top:' + (y * 100).toFixed(4) + '%;background:' +
            (DFC.STATUS[d.status] || DFC.STATUS.open).color + '">' + esc(pinNo(d)) + '</span>';
        }).join('') + '</div>';
      }
      html += '<table><colgroup><col style="width:7%"><col style="width:13%"><col style="width:13%"><col style="width:20%"><col style="width:8%"><col style="width:11%"><col style="width:13%"><col style="width:8%"><col style="width:7%"></colgroup>' +
        '<thead><tr><th>เลขที่</th><th>ก่อน</th><th>หลัง</th><th>หัวข้อ</th><th>โซน</th><th>ระบบ</th><th>ผู้รับผิดชอบ</th><th>กำหนด</th><th>สถานะ</th></tr></thead><tbody>' +
        g.list.map(function (d) {
          var od = DFC.isOverdue(d, t), st = DFC.STATUS[d.status] || { label: d.status || '', color: '#666' };
          return '<tr data-no="' + esc(d.no || 'D-?') + '"><td><b>' + esc(d.no || 'D-?') + '</b></td><td class="ph2" data-ph="before:' + esc(d.id) + '"></td><td class="ph2" data-ph="after:' + esc(d.id) + '"></td>' +
            '<td>' + esc(d.title) + '</td><td>' + esc(d.area) + '</td><td>' + esc(d.system) + '</td><td>' + esc(d.assignee) + '</td>' +
            '<td' + (od ? ' style="color:#c0281b;font-weight:700"' : '') + '>' + esc(fmtDate(d.due)) + '</td><td><span class="st" style="background:' + st.color + '">' + esc(st.label) + '</span></td></tr>';
        }).join('') + '</tbody></table></section>';
    });
    var host = $('#dfprint'); host.innerHTML = html;
    var jobs = [];
    groups.forEach(function (g, gi) {
      if (!g.plan) return;
      jobs.push(function () {
        return DRP.loadPlanImage(g.plan.fileId).then(function (im) {
          if (gen !== printGen) return;
          var c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight;
          var k = Math.min(PRINT_W / c.width, PRINT_H / c.height); c.style.width = Math.round(c.width * k) + 'px'; c.style.height = Math.round(c.height * k) + 'px';   // fitted to the page (small images scale up)
          c.getContext('2d').drawImage(im, 0, 0);
          var box = document.getElementById('dfx_img' + gi); if (box) box.insertBefore(c, box.firstChild);
        }, function () {                          // no drawing: its pins would float on nothing -> left out, the table still prints
          var box = document.getElementById('dfx_img' + gi); if (!box || gen !== printGen) return;
          box.innerHTML = '<div class="dfx-nodraw" style="padding:20px;line-height:1.4">' + esc(MSG_NODRAW) + '</div>';
        });
      });
      g.list.forEach(function (d) {
        ['before', 'after'].forEach(function (k) {
          var p = (d[k] || [])[0]; if (!p) return;
          jobs.push(function () {
            return photoBlob(p).then(function (b) { return b ? DRP.thumb(b, TH_MAX) : null; }).then(function (tb) {
              if (!tb || gen !== printGen) return null;
              var u = URL.createObjectURL(tb); printUrls.push(u);
              var td = host.querySelector('[data-ph="' + k + ':' + d.id + '"]'); if (!td) return null;
              var im = new Image(); im.alt = ''; im.dataset.k = k; im.src = u; td.appendChild(im);
              return im.decode ? im.decode().catch(function () {}) : new Promise(function (r) { im.onload = im.onerror = r; });
            }).then(null, function () {});
          });
        });
      });
    });
    return pool(jobs, 4).then(function () { return gen === printGen ? list.length : false; });
  }
  function doPrint() {
    if (!S.pid || !ready()) return;
    var b = $('#df_pdf'); b.disabled = true;
    printBuild().then(function (n) { if (n) window.print(); }, function () { say('เตรียมหน้าพิมพ์ไม่สำเร็จ — ลองใหม่'); }).then(function () { b.disabled = false; });
  }
  // not cleared on afterprint (iPad Safari may still be printing it): the next build replaces it, leaving the page clears it
  window.addEventListener('pagehide', function () { printGen++; clearPrint(); });
  window.DFX = { excel: excel, print: doPrint, build: printBuild };

  window.DF = {
    _S: S, ready: ready, pinView: function () { return pv; }, queue: function () { return clone(Q); },
    rows: function () { return viewRows(); }, paint: paint, printBuild: printBuild
  };
  boot();
})();
