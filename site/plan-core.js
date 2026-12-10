/* PLAN — pure helpers of the schedule page (plan.html, "แผนงาน"). No DOM. Browser: global PLAN (needs DRC and DASH). Node: require('./plan-core.js').
 * Actual % comes from the Daily Report through the Dashboard's own helpers (DASH.reportAt, DRC.maskReport, DRC.overall / DRC.taskPct), so the
 * schedule never disagrees with the DR / Dashboard for a system on the same day.
 *
 *   addDays(iso, n)              iso + n days;  daysBetween(a, b)  b - a in days
 *   finishOf(item)               start + dur - 1 (calendar days inclusive), null when the item is not dated
 *   durFrom(startISO, finishISO) finish - start + 1; null when either is missing or finish < start
 *   fmtTh(iso)                   '20-พ.ย.-26' (day-ThaiShortMonth-2digit Gregorian year); '' for falsy
 *   migrate(sched)               v2 schedule {…, v:2, items:[{id, lvl, desc, start, dur, hl, system, task, pct, preds:[{id, lag}]}]}; idempotent on v2, never mutates its input.
 *                                v1 (items with kind 'group'|'task'): group -> lvl 0, tasks after a group -> lvl 1, tasks before the first group -> lvl 0, preds [].
 *                                v1 = sched.v !== 2 and NO item has a numeric lvl. Otherwise (v2, or a v2 plan with items an old page added) an item without lvl
 *                                takes the previous row's lvl (0 first), preds [] when missing, kind dropped; nothing else of the outline changes.
 *                                The items go through normalize.
 *   normalize(items)             copies (null / non-object items are skipped); lvl an integer 0..4 with first row 0 and lvl <= previous + 1 (only repairs bad data); a summary (next row deeper)
 *                                has start '' / dur null / system '' / task '' / pct '' / preds []; preds to unknown ids, to itself or to a summary are dropped, duplicates (same id) keep the first, lag an integer >= -(the predecessor's dur) when it has one
 *   tree(items)                  {nos:{id:'1.2'}, parent:{id:id|null}, children:{id:[id]}, summary:{id:bool}, leaves(id)->[id]} (outline numbers '1', '1.1', '1.1.1'…;
 *                                leaves(id) = the leaf descendants in order, [id] for a leaf itself)
 *   --- scheduler and edit operations (pure: they return new arrays and never mutate their input; a refused edit returns {items: <the input array>, error: '<Thai message>'}) ---
 *   schedule(items)              {items, dashed:{succId:[predId]}, error|null}: finish-to-start with lag; a task's start = max over its usable predecessors of (pred finish + 1 + lag)
 *                                (usable = a leaf with start and dur, as computed); unusable ones are listed in dashed and ignored. Cycle -> error 'เชื่อมวนกันไม่ได้', items = the input
 *   parsePreds(text, items, selfId)  {preds, error}; text = outline numbers, '1.2', '1.2+2', '1.2-1', comma separated. Errors: 'ไม่พบงานลำดับ X', 'งานเชื่อมกับตัวเองไม่ได้',
 *                                'หมวดเป็นงานก่อนหน้าไม่ได้', 'เชื่อมวนกันไม่ได้'.  formatPreds(item, items) -> '1.2+2, 2.1'
 *   newId()                      a fresh item id (time + counter + random, base36)
 *   insertBelow(items, id|null, newItem)  {items}: newItem at id's lvl after id's subtree (null / unknown id: at the end, lvl 0)
 *   indent(items, ids) / outdent(items, ids)  {items, converts:[id], error?}: each selected row moves with its subtree (rows under a selected row are not moved twice); all or nothing.
 *                                Refused: 'เลื่อนเข้าไม่ได้' (first row, row above shallower, lvl cap 4) / 'เลื่อนออกไม่ได้' (lvl 0).
 *                                converts = rows that become summaries and hold data (dates, DR link, %, preds, or being a predecessor); the items keep that data until the
 *                                caller confirms and calls applyIndent(items, ids) / applyOutdent(items, ids) (= indent / outdent, then the summary fields and the links to those rows are cleared). Outdent keeps
 *                                the row's place, so the rows after it that were its siblings become its children (converts lists it when that costs data, judged after the whole selection moved). The page confirms converts from indent / outdent, then calls applyIndent / applyOutdent.
 *   moveUp(items, id) / moveDown(items, id)  swap the row's subtree with the previous / next sibling's;  moveTo(items, id, beforeId|null, lvl)  moves the subtree before beforeId
 *                                (null = the end) at lvl clamped so that no row becomes a summary by accident and the tree stays valid
 *   remove(items, ids)           {items, removed:[item], undo:()=>items}: summaries take their subtree; links into removed rows are dropped
 *   link(items, ids) / unlink(items, ids)  'link' adds ids[k-1] -> ids[k] (lag 0, skipping existing) or refuses everything; unlink with 2+ ids removes only the links between them, with 1 id all its preds
 *   dragTo(items, id, mode, startISO, finishISO)  mode 'move' | 'start' | 'finish': {items (already scheduled), limitedBy: id|null, error?}. A task with a usable predecessor changes the
 *                                lag to its driving predecessor (clamped to >= -(pred dur)); limitedBy = the predecessor that kept the task from the dropped date
 *   number(items)                [{id, no}] in item order = tree(...).nos; v1 items (no lvl) are migrated first, so v1 numbers are unchanged
 *   earliestStart(items, id)     {id, at}|null: the earliest start a drag can give a linked task (driving pred: its start; other usable preds: finish + 1 + lag)
 *   plannedPct(item, todayISO)   clamp((today - start + 1) / dur * 100, 0, 100), unrounded; null when not dated (start AND dur >= 1)
 *   actualOf(item, P, todayISO)  {pct, start, finish, state}; P = DASH.bundle(rows, pid)
 *                                state: 'none' (unlinked: pct = item.pct as a number, null when blank) | 'ok' | 'noreport' (system known, no report
 *                                dated <= today) | 'nosys' | 'notask' (task not in the system's cfg.tasks, or in no area's areaTasksOf);
 *                                nosys / notask / noreport: pct null. 'ok' with pct null = a report with no number for it yet.
 *                                start / finish = first report date (<= today) whose value is > 0 / >= 100, one value per distinct report date
 *                                (that of DASH.reportAt(reports, sys, date, false)); null otherwise (and always null when unlinked)
 *   view(sched, P, todayISO)     {rows:[Row], total:{planned, actual, behind, gap}, span:{from, to}|null, contract:{start, finish}|null}; sched may be v1 or v2 (migrated inside)
 *                                Row = {id, kind:'summary'|'task', lvl, summary, parent:id|null, no, desc, start, finish, dur, hl, dated, planned, actual, behind, gap,
 *                                link:{system, task, state}|null, actualStart, actualFinish, preds:[{id, lag, no, usable}], predText}
 *                                predText = outline numbers with lag ('1.1+2, 2', '1.2-1'); usable = the predecessor is a leaf with a start and a dur (the scheduler ignores the rest)
 *     - task (leaf): own dates; summary: start/finish/dur derived from its dated leaf descendants (min start, max finish), link null, actualStart/Finish null, preds []
 *     - weights = dur of dated leaves (undated: weight 0 everywhere). planned mean = Σ dur·planned / Σ dur over the dated leaves (a not-yet-started
 *       task contributes 0·weight); actual mean = Σ dur·actual / Σ dur over the SAME leaves, a blank / unknown actual counting 0 (final-review F1);
 *       no dated task -> both null
 *     - behind (unrounded): planned - (actual, null counted 0) >= 1; false when planned is null or 0 with no actual
 *     - gap = Math.round(planned - actual (null as 0)), a signed integer for display ("ช้า N%" when behind); null when not dated. total.gap likewise
 *       (null when nothing dated); total = the duration-weighted mean of every dated leaf of the plan
 *     - span = contract ∪ dated tasks widened to the 1st of the first month / the last day of the last month; null with neither.
 *       contract = {start, finish} when both are valid dates, finish >= start; else null (not part of the span)
 *
 *   months(span)                 [{label:'Nov-26', from, to}] 0-based day indexes from span.from (the Excel / Gantt month header); [] for a null span
 *   excelModel(view, meta, todayISO)  {days:[iso], months:[{label:'Nov-26', from, to}], todayIdx:int|null, rows:[XRow]}; the ExcelJS layer (plan-xlsx.js) only paints it
 *     meta = {project, contractor}; days = every day of view.span ([] when null); month from/to = 0-based day indexes; todayIdx null when today is outside
 *     XRow = {type:'title'|'header'|'contract'|'summary'|'task'|'actual', cells:[string|number|{date:iso}|null] (7: Item, Description, Duration (days), Start,
 *            Finish, ก่อนหน้า, แผน %, จริง %; title rows have one cell), bar:{from,to,color}|null, fill:'#RRGGBB'|null, bold, behind}
 *     rows: title, title, header, [contract], then per item: summary | task + actual. Description is indented by 2 spaces per lvl; ก่อนหน้า = predText. % cells are rounded integers or null. Bars are clipped to the span
 *     (null when fully outside). Actual bar: actualStart -> (actualFinish || today); null without actualStart. fill = colour of the 8 text cells only (contract '#FFC000',
 *     header grey, others '#F8CBAD' when highlighted). Bar colours: plan and contract #FF0000, summary #F4B183, actual #2F6FB0
 */
(function (root) {
  'use strict';
  var DRC = root.DRC || (typeof require === 'function' ? require('./dr-core.js') : null);
  var DASH = root.DASH || (typeof require === 'function' ? require('./dash-core.js') : null);
  var ISO_RE = /^\d{4}-\d\d-\d\d$/;
  var MONTHS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];

  function isoOk(d) { return ISO_RE.test(String(d || '')); }
  function utc(iso) { var p = String(iso).split('-'); return Date.UTC(+p[0], +p[1] - 1, +p[2]); }
  function addDays(iso, n) { return new Date(utc(iso) + n * 86400000).toISOString().slice(0, 10); }
  function daysBetween(a, b) { return Math.round((utc(b) - utc(a)) / 86400000); }
  function durOf(item) { var d = item && item.dur !== '' && item.dur != null ? +item.dur : NaN; return isFinite(d) && d >= 1 && Math.floor(d) === d ? d : null; }
  function dated(item) { return !!item && isoOk(item.start) && durOf(item) !== null; }
  function finishOf(item) { return dated(item) ? addDays(item.start, durOf(item) - 1) : null; }
  function durFrom(s, f) { return isoOk(s) && isoOk(f) && f >= s ? daysBetween(s, f) + 1 : null; }
  function fmtTh(iso) {
    if (!isoOk(iso)) return '';
    var p = iso.split('-');
    return (+p[2]) + '-' + MONTHS[+p[1] - 1] + '-' + p[0].slice(2);
  }

  var MAX_LVL = 4;
  function clone(x) { return JSON.parse(JSON.stringify(x)); }
  function intOr0(x) { var n = +x; return isFinite(n) ? Math.floor(n) : 0; }

  /** v1 items (kind group|task) -> v2 items (no normalisation) */
  function v1Items(items) {
    var inGroup = false;
    return (items || []).map(function (it) {
      var o = clone(it), g = o.kind === 'group';
      delete o.kind;
      if (g) inGroup = true;
      o.lvl = g ? 0 : (inGroup ? 1 : 0);
      if (o.desc == null) o.desc = '';
      if (o.start == null) o.start = '';
      if (o.dur === undefined) o.dur = null;
      o.hl = !!o.hl;
      ['system', 'task', 'pct'].forEach(function (k) { if (o[k] == null) o[k] = ''; });
      o.preds = [];
      return o;
    });
  }

  function normalize(items) {
    var out = clone((items || []).filter(function (it) { return it && typeof it === 'object'; })), prev = -1, ids = {}, byId = {};
    out.forEach(function (it, i) {
      var l = Math.max(0, Math.min(MAX_LVL, intOr0(it.lvl)));
      if (i === 0) l = 0; else if (l > prev + 1) l = prev + 1;
      it.lvl = l; prev = l;
      byId[it.id] = i; ids[it.id] = true;
    });
    out.forEach(function (it, i) {
      var sum = i + 1 < out.length && out[i + 1].lvl > it.lvl;
      it._sum = sum;
    });
    out.forEach(function (it) {
      if (it._sum) { it.start = ''; it.dur = null; it.system = ''; it.task = ''; it.pct = ''; it.preds = []; return; }
      var seen = {};
      it.preds = (Array.isArray(it.preds) ? it.preds : []).filter(function (p) {
        if (!p || !ids[p.id] || p.id === it.id || out[byId[p.id]]._sum || seen[p.id]) return false;
        return (seen[p.id] = true);
      }).map(function (p) {
        var lag = intOr0(p.lag), d = durOf(out[byId[p.id]]);
        if (d !== null && lag < -d) lag = -d;
        return { id: p.id, lag: lag };
      });
    });
    out.forEach(function (it) { delete it._sum; });
    return out;
  }

  function hasLvl(it) { return !!it && typeof it.lvl === 'number' && isFinite(it.lvl); }
  /** v1 = not marked v2 and no item has a numeric lvl */
  function isV1(items, v) { return v !== 2 && !(items || []).some(hasLvl); }
  /** v2 items where some were written by an old page (no lvl): such an item takes the previous row's lvl (0 first), preds [] when missing, no kind */
  function fillLvl(items) {
    var prev = 0;
    return (items || []).map(function (it) {
      if (!it || typeof it !== 'object') return it;
      if (hasLvl(it)) { prev = it.lvl; return it; }
      var o = clone(it);
      o.lvl = prev; delete o.kind;
      if (!Array.isArray(o.preds)) o.preds = [];
      return o;
    });
  }
  function migrate(sched) {
    var s = sched ? clone(sched) : {};
    s.items = normalize(isV1(s.items, s.v) ? v1Items(s.items) : fillLvl(s.items));
    s.v = 2;
    return s;
  }

  function tree(items) {
    items = items || [];
    var nos = {}, parent = {}, children = {}, summary = {}, cnt = [], stack = [];
    items.forEach(function (it, i) {
      var l = Math.max(0, Math.min(intOr0(it.lvl), stack.length));
      stack.length = l; cnt.length = l + 1;
      cnt[l] = (cnt[l] || 0) + 1;
      nos[it.id] = cnt.join('.');
      parent[it.id] = l ? stack[l - 1] : null;
      children[it.id] = [];
      if (l) children[stack[l - 1]].push(it.id);
      stack[l] = it.id;
    });
    items.forEach(function (it) { summary[it.id] = children[it.id].length > 0; });
    function leaves(id) {
      if (!children[id]) return [];
      if (!children[id].length) return [id];
      var out = [];
      children[id].forEach(function (c) { out = out.concat(leaves(c)); });
      return out;
    }
    return { nos: nos, parent: parent, children: children, summary: summary, leaves: leaves };
  }

  function number(items) {
    items = items || [];
    var its = isV1(items) ? v1Items(items) : fillLvl(items), t = tree(its);
    return items.map(function (it) { return { id: it.id, no: t.nos[it.id] }; });
  }

  function plannedPct(item, todayISO) {
    if (!dated(item) || !isoOk(todayISO)) return null;
    var p = (daysBetween(item.start, todayISO) + 1) / durOf(item) * 100;
    return Math.max(0, Math.min(100, p));
  }

  function actualOf(item, P, todayISO) {
    var sys = DRC.sysName(item.system), linked = !!item.system && String(item.system).trim() !== '';
    if (!linked) {
      var s = String(item.pct == null ? '' : item.pct).trim(), v = s === '' ? NaN : +s;
      return { pct: isFinite(v) ? v : null, start: null, finish: null, state: 'none' };
    }
    var bad = function (state) { return { pct: null, start: null, finish: null, state: state }; };
    if (!P || P.systems.indexOf(sys) < 0) return bad('nosys');
    var cfg = P.cfgs[sys], task = item.task == null ? '' : String(item.task);
    if (task) {
      var inTask = (cfg.tasks || []).indexOf(task) >= 0 && (cfg.areas || []).some(function (a) { return DRC.areaTasksOf(cfg, a).indexOf(task) >= 0; });
      if (!inTask) return bad('notask');
    }
    var ck = sys + '\u0001' + task, C = cacheOf(P, todayISO);
    if (C.m[ck]) return C.m[ck];
    var metric = function (r) {
      var prog = DRC.maskReport(r, cfg).prog;
      return task ? DRC.taskPct(prog, task, cfg) : DRC.overall(prog, cfg);
    };
    var si = sysInfo(P, sys, todayISO, C);
    if (!si.now) return (C.m[ck] = bad('noreport'));
    var start = null, finish = null;
    si.dates.forEach(function (d) {
      var v = metric(si.at[d]);
      if (v === null) return;
      if (start === null && v > 0) start = d;
      if (finish === null && v >= 100) finish = d;
    });
    return (C.m[ck] = { pct: metric(si.now), start: start, finish: finish, state: 'ok' });
  }

  /** per-bundle memo (the bundle is rebuilt whenever the data changes, so it never goes stale): reports grouped by system once, one pick per date */
  function cacheOf(P, todayISO) {
    var C = P._planCache;
    if (!C || C.today !== todayISO) C = P._planCache = { today: todayISO, sys: {}, m: {} };
    return C;
  }
  function sysInfo(P, sys, todayISO, C) {
    if (C.sys[sys]) return C.sys[sys];
    var mine = [], byDate = {};
    P.reports.forEach(function (r) {
      if (!r || !isoOk(r.date) || r.date > todayISO || DRC.sysName(r.system) !== sys) return;
      mine.push(r); (byDate[r.date] = byDate[r.date] || []).push(r);
    });
    var at = {}, dates = Object.keys(byDate).sort();
    dates.forEach(function (d) { at[d] = DASH.reportAt(byDate[d], sys, d, false); });   // the same pick as reportAt over every report (a date's own reports rank first)
    return (C.sys[sys] = { now: dates.length ? at[dates[dates.length - 1]] : null, dates: dates, at: at });
  }

  function behindOf(planned, actual) { return planned !== null && planned - (actual === null ? 0 : actual) >= 1 - 1e-9; }
  function gapOf(planned, actual) { return planned === null ? null : Math.round(planned - (actual === null ? 0 : actual)); }
  /** duration-weighted means of task entries [{w, planned, actual}] -> {planned, actual} (null when nothing counts) */
  function roll(list) {
    var sw = 0, sp = 0, sa = 0;
    list.forEach(function (t) { sw += t.w; sp += t.w * t.planned; sa += t.w * (t.actual === null ? 0 : t.actual); });   // same weights both ways: unknown / blank actual = 0
    return { planned: sw ? sp / sw : null, actual: sw ? sa / sw : null };
  }
  function monthStart(iso) { return iso.slice(0, 8) + '01'; }
  function monthEnd(iso) { var p = iso.split('-'); return new Date(Date.UTC(+p[0], +p[1], 0)).toISOString().slice(0, 10); }

  function predText(preds) {
    return preds.map(function (p) { return p.no + (p.lag > 0 ? '+' + p.lag : p.lag < 0 ? String(p.lag) : ''); }).join(', ');
  }

  function view(sched, P, todayISO) {
    var items = migrate(sched).items, T = tree(items), rows = [], all = [], lo = null, hi = null, ent = {}, byId = {};
    items.forEach(function (it) { byId[it.id] = it; });
    function mkRow(it) {
      var sum = T.summary[it.id];
      var preds = (it.preds || []).map(function (p) {
        var pi = byId[p.id];
        return { id: p.id, lag: p.lag, no: T.nos[p.id], usable: !!pi && !T.summary[p.id] && dated(pi) };
      });
      return { id: it.id, kind: sum ? 'summary' : 'task', lvl: it.lvl, summary: sum, parent: T.parent[it.id], no: T.nos[it.id], desc: it.desc || '', start: '', finish: '', dur: null,
        hl: !!it.hl, dated: false, planned: null, actual: null, behind: false, gap: null, link: null, actualStart: null, actualFinish: null, preds: preds, predText: predText(preds) };
    }
    items.forEach(function (it) {
      var row = mkRow(it);
      rows.push(row);
      if (row.summary) return;
      var a = actualOf(it, P, todayISO);
      row.link = { system: it.system || '', task: it.task || '', state: a.state };
      row.actual = a.pct; row.actualStart = a.start; row.actualFinish = a.finish;
      if (dated(it)) {
        row.dated = true; row.start = it.start; row.dur = durOf(it); row.finish = finishOf(it);
        row.planned = plannedPct(it, todayISO); row.behind = behindOf(row.planned, a.pct); row.gap = gapOf(row.planned, a.pct);
        var e = { w: row.dur, planned: row.planned, actual: a.pct, start: row.start, finish: row.finish };
        all.push(e); ent[it.id] = e;
        if (lo === null || row.start < lo) lo = row.start;
        if (hi === null || row.finish > hi) hi = row.finish;
      }
    });
    rows.forEach(function (g) {
      if (!g.summary) return;
      var ts = T.leaves(g.id).map(function (id) { return ent[id]; }).filter(Boolean);
      if (!ts.length) return;
      var s = ts.reduce(function (m, t) { return t.start < m ? t.start : m; }, ts[0].start);
      var f = ts.reduce(function (m, t) { return t.finish > m ? t.finish : m; }, ts[0].finish);
      var r = roll(ts);
      g.dated = true; g.start = s; g.finish = f; g.dur = durFrom(s, f);
      g.planned = r.planned; g.actual = r.actual; g.behind = behindOf(r.planned, r.actual); g.gap = gapOf(r.planned, r.actual);
    });
    var tot = roll(all);
    var cs = sched && sched.contractStart, cf = sched && sched.contractFinish;
    var contract = isoOk(cs) && isoOk(cf) && cf >= cs ? { start: cs, finish: cf } : null;
    if (contract) { if (lo === null || cs < lo) lo = cs; if (hi === null || cf > hi) hi = cf; }
    return {
      rows: rows,
      total: { planned: tot.planned, actual: tot.actual, behind: behindOf(tot.planned, tot.actual), gap: gapOf(tot.planned, tot.actual) },
      span: lo === null ? null : { from: monthStart(lo), to: monthEnd(hi) },
      contract: contract
    };
  }

  var EN_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var HEAD = ['Item', 'Description', 'Duration (days)', 'Start', 'Finish', 'ก่อนหน้า', 'แผน %', 'จริง %'];
  function spaces(n) { return new Array(n + 1).join('  '); }

  function months(span) {
    var out = [];
    if (!span || !isoOk(span.from) || !isoOk(span.to)) return out;
    var n = daysBetween(span.from, span.to) + 1;
    for (var i = 0; i < n; i++) {
      var d = addDays(span.from, i), label = EN_MONTHS[+d.slice(5, 7) - 1] + '-' + d.slice(2, 4);
      if (out.length && out[out.length - 1].label === label) out[out.length - 1].to = i;
      else out.push({ label: label, from: i, to: i });
    }
    return out;
  }

  function excelModel(v, meta, todayISO) {
    meta = meta || {};
    var days = [], n = 0, from = v && v.span ? v.span.from : null, months_ = months(v && v.span);
    if (from) {
      n = daysBetween(from, v.span.to) + 1;
      for (var i = 0; i < n; i++) days.push(addDays(from, i));
    }
    var todayIdx = from && isoOk(todayISO) && todayISO >= from && todayISO <= v.span.to ? daysBetween(from, todayISO) : null;
    function bar(s, f, color) {
      if (!from || !isoOk(s) || !isoOk(f) || f < s) return null;
      var a = Math.max(0, daysBetween(from, s)), b = Math.min(n - 1, daysBetween(from, f));
      return a > b ? null : { from: a, to: b, color: color };
    }
    var pc = function (x) { return x === null || x === undefined ? null : Math.round(x); };
    var dt = function (x) { return isoOk(x) ? { date: x } : null; };
    var rows = [
      { type: 'title', cells: ['Project : ' + (meta.project || '')], bar: null, fill: null, bold: true, behind: false },
      { type: 'title', cells: ['Contractor : ' + (meta.contractor || '')], bar: null, fill: null, bold: true, behind: false },
      { type: 'header', cells: HEAD.slice(), bar: null, fill: '#D9D9D9', bold: true, behind: false }
    ];
    if (v && v.contract) {
      rows.push({ type: 'contract', cells: ['', 'สัญญา', daysBetween(v.contract.start, v.contract.finish) + 1, dt(v.contract.start), dt(v.contract.finish), '',
        pc(v.total.planned), pc(v.total.actual)], bar: bar(v.contract.start, v.contract.finish, '#FF0000'), fill: '#FFC000', bold: true, behind: false });
    }
    ((v && v.rows) || []).forEach(function (r) {
      var sum = r.kind === 'summary';
      rows.push({
        type: sum ? 'summary' : 'task',
        cells: [r.no, spaces(r.lvl || 0) + (r.desc || ''), r.dated ? r.dur : null, r.dated ? dt(r.start) : null, r.dated ? dt(r.finish) : null, r.predText || '', pc(r.planned), pc(r.actual)],
        bar: r.dated ? bar(r.start, r.finish, sum ? '#F4B183' : '#FF0000') : null,
        fill: r.hl ? '#F8CBAD' : null, bold: sum, behind: !!r.behind
      });
      if (!sum) {
        var ab = r.actualStart ? bar(r.actualStart, r.actualFinish || todayISO, '#2F6FB0') : null;
        rows.push({ type: 'actual', cells: [null, null, null, null, null, null, null, null], bar: ab, fill: null, bold: false, behind: false });
      }
    });
    return { days: days, months: months_, todayIdx: todayIdx, rows: rows };
  }

  // ---------------------------------------------------------------- scheduler + edit operations
  var MSG_CYCLE = 'เชื่อมวนกันไม่ได้', MSG_SELF = 'งานเชื่อมกับตัวเองไม่ได้', MSG_SUMMARY = 'หมวดเป็นงานก่อนหน้าไม่ได้';
  var idSeq = 0;

  function newId() {
    idSeq++;
    return Date.now().toString(36) + idSeq.toString(36) + Math.floor(Math.random() * 1296).toString(36);
  }
  function copyItem(it) {
    var o = {}, k;
    for (k in it) if (Object.prototype.hasOwnProperty.call(it, k)) o[k] = it[k];
    o.preds = (it.preds || []).map(function (p) { return { id: p.id, lag: p.lag }; });
    return o;
  }
  function copyAll(items) { return (items || []).map(copyItem); }
  function indexOfId(items, id) { for (var i = 0; i < items.length; i++) if (items[i].id === id) return i; return -1; }
  function blockEnd(items, i) { var j = i + 1; while (j < items.length && items[j].lvl > items[i].lvl) j++; return j; }
  function refuse(items, msg, extra) { var r = { items: items, error: msg }; for (var k in (extra || {})) r[k] = extra[k]; return r; }

  /** FS scheduler: a leaf's start = max over its usable predecessors (leaf with start + dur, as scheduled) of finish + 1 + lag */
  function schedule(items) {
    var out = copyAll(items), T = tree(out), idx = {}, vp = [], indeg = [], succ = [], i, j;
    out.forEach(function (it, n) { idx[it.id] = n; indeg[n] = 0; succ[n] = []; });
    out.forEach(function (it, n) {
      vp[n] = T.summary[it.id] ? [] : it.preds.filter(function (p) { return idx[p.id] !== undefined && p.id !== it.id && !T.summary[p.id]; });
      vp[n].forEach(function (p) { indeg[n]++; succ[idx[p.id]].push(n); });
    });
    var queue = [], order = [];
    for (i = 0; i < out.length; i++) if (!indeg[i]) queue.push(i);
    for (var qi = 0; qi < queue.length; qi++) {
      i = queue[qi]; order.push(i);
      for (j = 0; j < succ[i].length; j++) if (--indeg[succ[i][j]] === 0) queue.push(succ[i][j]);
    }
    if (order.length < out.length) return { items: items, dashed: {}, error: MSG_CYCLE };
    var dashed = {};
    order.forEach(function (n) {
      var it = out[n], best = null, bad = [];
      vp[n].forEach(function (p) {
        var pi = out[idx[p.id]];
        if (!dated(pi)) { bad.push(p.id); return; }
        var at = daysBetween('2000-01-01', pi.start) + durOf(pi) + Math.max(p.lag, -durOf(pi));   // days since 2000-01-01, so the max is a plain number
        if (best === null || at > best) best = at;
      });
      if (best !== null) it.start = addDays('2000-01-01', best);
      if (bad.length) dashed[it.id] = bad;
    });
    return { items: out, dashed: dashed, error: null };
  }

  /** the usable predecessor giving the latest start: {id, at (ISO), pred} or null; ties -> the first listed; items must already be scheduled */
  function driving(items, id) {
    var it = items[indexOfId(items, id)], T = tree(items), best = null;
    ((it && it.preds) || []).forEach(function (p) {
      var k = indexOfId(items, p.id), pi = items[k];
      if (k < 0 || T.summary[p.id] || !dated(pi)) return;
      var at = addDays(pi.start, durOf(pi) + Math.max(p.lag, -durOf(pi)));
      if (best === null || at > best.at) best = { id: p.id, at: at, pred: p };
    });
    return best;
  }

  /** {id, at} = the earliest start a drag can give task id: its driving predecessor's start (lag >= -dur) or another usable predecessor's
   *  (finish + 1 + lag), whichever is later (the first listed on ties); null without usable predecessors. items as scheduled. */
  function earliestStart(items, id) {
    var it = items[indexOfId(items, id)], dr = it && driving(items, id), T, best = null;
    if (!dr) return null;
    T = tree(items);
    it.preds.forEach(function (p) {
      var k = indexOfId(items, p.id), pi = items[k];
      if (k < 0 || T.summary[p.id] || !dated(pi)) return;
      var at = p.id === dr.id ? pi.start : addDays(pi.start, durOf(pi) + Math.max(p.lag, -durOf(pi)));
      if (best === null || at > best.at) best = { id: p.id, at: at };
    });
    return best;
  }

  function parsePreds(text, items, selfId) {
    var T = tree(items || []), byNo = {}, out = [], seen = {}, err = null;
    Object.keys(T.nos).forEach(function (id) { byNo[T.nos[id]] = id; });
    String(text == null ? '' : text).split(',').some(function (tok) {
      tok = tok.trim();
      if (!tok) return false;
      var m = /^(\d+(?:\.\d+)*)\s*(?:([+-])\s*(\d+))?$/.exec(tok), id = m ? byNo[m[1]] : undefined;
      if (id === undefined) { err = 'ไม่พบงานลำดับ ' + tok; return true; }
      if (id === selfId) { err = MSG_SELF; return true; }
      if (T.summary[id]) { err = MSG_SUMMARY; return true; }
      if (seen[id]) return false;
      seen[id] = true;
      var lag = m[2] ? (m[2] === '-' ? -1 : 1) * parseInt(m[3], 10) : 0, pi = items[indexOfId(items, id)], d = durOf(pi);
      if (d !== null && lag < -d) lag = -d;
      out.push({ id: id, lag: lag });
      return false;
    });
    if (err) return { preds: [], error: err };
    var cand = copyAll(items), k = indexOfId(cand, selfId);
    if (k >= 0) { cand[k].preds = out; if (schedule(cand).error) return { preds: [], error: MSG_CYCLE }; }
    return { preds: out, error: null };
  }

  function formatPreds(item, items) {
    var nos = tree(items || []).nos;
    return predText(((item && item.preds) || []).filter(function (p) { return nos[p.id] !== undefined; }).map(function (p) { return { no: nos[p.id], lag: p.lag }; }));
  }

  function insertBelow(items, id, newItem) {
    var out = copyAll(items), i = id == null ? -1 : indexOfId(out, id), n = copyItem(newItem);
    if (i < 0) { n.lvl = 0; out.push(n); return { items: out }; }
    n.lvl = out[i].lvl;
    out.splice(blockEnd(out, i), 0, n);
    return { items: out };
  }

  /** ids -> indexes of the selected rows that are not inside another selected row's subtree, in order */
  function topSelected(items, ids) {
    var set = {}, res = [], end = -1;
    (ids || []).forEach(function (id) { set[id] = true; });
    items.forEach(function (it, i) {
      if (!set[it.id] || i < end) return;
      res.push(it.id); end = blockEnd(items, i);
    });
    return res;
  }
  function hasData(w, it) {
    var own = !!it.start || (it.dur !== null && it.dur !== undefined && it.dur !== '') || !!it.system || !!it.task || (it.pct !== '' && it.pct != null) || (it.preds && it.preds.length > 0);
    return own || w.some(function (o) { return o.preds.some(function (p) { return p.id === it.id; }); });
  }
  function shiftBlock(w, i, e, d) { for (var k = i; k < e; k++) w[k].lvl += d; }

  function indent(items, ids) {
    var w = copyAll(items), converts = [];
    var sel = topSelected(w, ids);
    if (!sel.length) return refuse(items, 'เลื่อนเข้าไม่ได้', { converts: [] });
    for (var s = 0; s < sel.length; s++) {
      var i = indexOfId(w, sel[s]), e = i < 0 ? 0 : blockEnd(w, i), mx = 0, k;
      if (i <= 0 || w[i - 1].lvl < w[i].lvl) return refuse(items, 'เลื่อนเข้าไม่ได้', { converts: [] });
      for (k = i; k < e; k++) mx = Math.max(mx, w[k].lvl);
      if (mx + 1 > MAX_LVL) return refuse(items, 'เลื่อนเข้าไม่ได้', { converts: [] });
      var prev = w[i - 1];
      if (prev.lvl === w[i].lvl && converts.indexOf(prev.id) < 0 && hasData(w, prev)) converts.push(prev.id);
      shiftBlock(w, i, e, 1);
    }
    return { items: w, converts: converts };
  }

  function applyIndent(items, ids) {
    var r = indent(items, ids);
    return r.error ? r : { items: normalize(r.items), converts: r.converts };
  }

  function outdent(items, ids) {
    var w = copyAll(items), converts = [], sel = topSelected(w, ids);
    if (!sel.length) return refuse(items, 'เลื่อนออกไม่ได้', { converts: [] });
    for (var s = 0; s < sel.length; s++) {
      var i = indexOfId(w, sel[s]);
      if (i < 0 || w[i].lvl < 1) return refuse(items, 'เลื่อนออกไม่ได้', { converts: [] });
      var e = blockEnd(w, i);
      shiftBlock(w, i, e, -1);
    }
    // the rows after an outdented row that were its siblings are now its children: judge once the whole selection has moved
    w.forEach(function (it, i) { if (i + 1 < w.length && w[i + 1].lvl > it.lvl && sel.indexOf(it.id) >= 0 && hasData(w, it)) converts.push(it.id); });
    return { items: w, converts: converts };
  }

  function applyOutdent(items, ids) {
    var r = outdent(items, ids);
    return r.error ? r : { items: normalize(r.items), converts: r.converts };
  }

  function moveTo(items, id, beforeId, lvl) {
    var i = indexOfId(items, id);
    if (i < 0) return refuse(items, 'ย้ายไม่ได้');
    var e = blockEnd(items, i), block = copyAll(items.slice(i, e)), rest = copyAll(items.slice(0, i).concat(items.slice(e))), pos;
    if (beforeId == null) pos = rest.length;
    else {
      pos = indexOfId(rest, beforeId);
      if (pos < 0) { if (indexOfId(items, beforeId) < 0) return refuse(items, 'ย้ายไม่ได้'); pos = i; }   // dropped on itself: stay in place
    }
    var prev = pos > 0 ? rest[pos - 1] : null, next = pos < rest.length ? rest[pos] : null, mx = 0;
    block.forEach(function (b) { mx = Math.max(mx, b.lvl - block[0].lvl); });
    var lo = next ? next.lvl : 0;
    var hi = prev ? (next && next.lvl > prev.lvl ? prev.lvl + 1 : prev.lvl) : 0;
    hi = Math.min(hi, MAX_LVL - mx);
    if (lo > hi) return refuse(items, 'ย้ายไม่ได้');
    var want = isFinite(+lvl) ? Math.floor(+lvl) : block[0].lvl, L = Math.max(lo, Math.min(hi, want)), d = L - block[0].lvl;
    block.forEach(function (b) { b.lvl += d; });
    return { items: rest.slice(0, pos).concat(block, rest.slice(pos)) };
  }

  function siblingsOf(items, id) {
    var T = tree(items), p = T.parent[id];
    return p ? T.children[p] : items.filter(function (it) { return T.parent[it.id] === null; }).map(function (it) { return it.id; });
  }
  function moveUp(items, id) {
    var sib = siblingsOf(items, id), k = sib.indexOf(id);
    if (k <= 0) return refuse(items, 'ย้ายขึ้นไม่ได้');
    var r = moveTo(items, id, sib[k - 1], items[indexOfId(items, id)].lvl);
    return r.error ? refuse(items, 'ย้ายขึ้นไม่ได้') : r;
  }
  function moveDown(items, id) {
    var sib = siblingsOf(items, id), k = sib.indexOf(id);
    if (k < 0 || k >= sib.length - 1) return refuse(items, 'ย้ายลงไม่ได้');
    var r = moveTo(items, sib[k + 1], id, items[indexOfId(items, sib[k + 1])].lvl);
    return r.error ? refuse(items, 'ย้ายลงไม่ได้') : r;
  }

  function remove(items, ids) {
    var gone = {}, removed = [], keep = [];
    topSelected(items, ids).forEach(function (id) {
      var i = indexOfId(items, id), e = blockEnd(items, i);
      for (var k = i; k < e; k++) gone[items[k].id] = true;
    });
    items.forEach(function (it) { if (gone[it.id]) removed.push(clone(it)); else keep.push(copyItem(it)); });
    keep.forEach(function (it) { it.preds = it.preds.filter(function (p) { return !gone[p.id]; }); });
    return { items: keep, removed: removed, undo: function () { return clone(items); } };
  }

  function link(items, ids) {
    ids = ids || [];
    var w = copyAll(items), T = tree(w), k;
    if (ids.length < 2) return refuse(items, 'เลือกงานอย่างน้อย 2 งาน');
    for (k = 0; k < ids.length; k++) {
      if (indexOfId(w, ids[k]) < 0) return refuse(items, 'ไม่พบงานที่เลือก');
      if (T.summary[ids[k]]) return refuse(items, MSG_SUMMARY);
    }
    for (k = 1; k < ids.length; k++) {
      if (ids[k] === ids[k - 1]) return refuse(items, MSG_SELF);
      var succ = w[indexOfId(w, ids[k])];
      if (succ.preds.some(function (p) { return p.id === ids[k - 1]; })) continue;
      succ.preds.push({ id: ids[k - 1], lag: 0 });
    }
    if (schedule(w).error) return refuse(items, MSG_CYCLE);
    return { items: w };
  }

  function unlink(items, ids) {
    var w = copyAll(items), set = {};
    (ids || []).forEach(function (id) { set[id] = true; });
    w.forEach(function (it) {
      if (!set[it.id]) return;
      if (ids.length === 1) it.preds = [];
      else it.preds = it.preds.filter(function (p) { return !set[p.id]; });
    });
    return { items: w };
  }

  function dragTo(items, id, mode, startISO, finishISO) {
    var s0 = schedule(items);
    if (s0.error) return { items: items, limitedBy: null, error: s0.error };
    var base = s0.items, i = indexOfId(base, id), T = tree(base);
    if (i < 0 || T.summary[id]) return { items: items, limitedBy: null, error: 'ย้ายงานนี้ไม่ได้' };
    var it = base[i], dr = driving(base, id), s = startISO, dur = durOf(it);
    if (mode === 'finish') {
      var ds = durFrom(it.start, finishISO);
      if (ds === null) return { items: items, limitedBy: null, error: 'วันที่ไม่ถูกต้อง' };
      it.dur = ds;
      return { items: schedule(base).items, limitedBy: null };
    }
    if (!isoOk(s)) return { items: items, limitedBy: null, error: 'วันที่ไม่ถูกต้อง' };
    if (mode === 'start') { dur = durFrom(s, finishISO); if (dur === null) return { items: items, limitedBy: null, error: 'วันที่ไม่ถูกต้อง' }; }
    else if (dur === null) dur = durFrom(s, finishISO);
    it.dur = dur;
    if (!dr) { it.start = s; return { items: schedule(base).items, limitedBy: null }; }
    var pi = base[indexOfId(base, dr.id)], lag = daysBetween(addDays(pi.start, durOf(pi)), s);
    dr.pred.lag = Math.max(lag, -durOf(pi));
    var r = schedule(base), res = r.items, now = res[i];
    if (mode === 'start' && now.start !== s) {         // the left end could not go where it was dropped: keep the finish
      var d2 = durFrom(now.start, finishISO);
      now.dur = d2 === null ? 1 : d2;
      res = schedule(res).items; now = res[i];
    }
    var lim = null;
    if (now.start !== s) { var d = driving(res, id); lim = d ? d.id : null; }
    return { items: res, limitedBy: lim };
  }

  var PLAN = { migrate: migrate, normalize: normalize, tree: tree, excelModel: excelModel, addDays: addDays, daysBetween: daysBetween, finishOf: finishOf, durFrom: durFrom, fmtTh: fmtTh, schedule: schedule, parsePreds: parsePreds, formatPreds: formatPreds, newId: newId, insertBelow: insertBelow, indent: indent, outdent: outdent, applyIndent: applyIndent, applyOutdent: applyOutdent,
    moveUp: moveUp, moveDown: moveDown, moveTo: moveTo, remove: remove, link: link, unlink: unlink, dragTo: dragTo, earliestStart: earliestStart, number: number, months: months, plannedPct: plannedPct, actualOf: actualOf, view: view };
  if (typeof module === 'object' && module.exports) module.exports = PLAN;
  else root.PLAN = PLAN;
})(this);
