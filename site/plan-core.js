/* PLAN — pure helpers of the schedule page (plan.html, "แผนงาน"). No DOM. Browser: global PLAN (needs DRC and DASH). Node: require('./plan-core.js').
 * Actual % comes from the Daily Report through the Dashboard's own helpers (DASH.reportAt, DRC.maskReport, DRC.overall / DRC.taskPct), so the
 * schedule never disagrees with the DR / Dashboard for a system on the same day.
 *
 *   addDays(iso, n)              iso + n days;  daysBetween(a, b)  b - a in days
 *   finishOf(item)               start + dur - 1 (calendar days inclusive), null when the item is not dated
 *   durFrom(startISO, finishISO) finish - start + 1; null when either is missing or finish < start
 *   fmtTh(iso)                   '20-พ.ย.-26' (day-ThaiShortMonth-2digit Gregorian year); '' for falsy
 *   number(items)                [{id, no}] in item order: top-level tasks and groups share one count ('1','2',...), tasks of a group are 'g.k'
 *   plannedPct(item, todayISO)   clamp((today - start + 1) / dur * 100, 0, 100), unrounded; null when not dated (start AND dur >= 1)
 *   actualOf(item, P, todayISO)  {pct, start, finish, state}; P = DASH.bundle(rows, pid)
 *                                state: 'none' (unlinked: pct = item.pct as a number, null when blank) | 'ok' | 'noreport' (system known, no report
 *                                dated <= today) | 'nosys' | 'notask' (task not in the system's cfg.tasks, or in no area's areaTasksOf);
 *                                nosys / notask / noreport: pct null. 'ok' with pct null = a report with no number for it yet.
 *                                start / finish = first report date (<= today) whose value is > 0 / >= 100, one value per distinct report date
 *                                (that of DASH.reportAt(reports, sys, date, false)); null otherwise (and always null when unlinked)
 *   view(sched, P, todayISO)     {rows:[Row], total:{planned, actual, behind, gap}, span:{from, to}|null, contract:{start, finish}|null}
 *                                Row = {id, kind, no, desc, start, finish, dur, hl, dated, planned, actual, behind, gap, link:{system, task, state}|null,
 *                                actualStart, actualFinish}
 *     - task: own dates; group: start/finish/dur derived from its dated tasks (min start, max finish), link null, actualStart/Finish null
 *     - weights = dur of dated tasks (undated: weight 0 everywhere). planned mean = Σ dur·planned / Σ dur over the dated tasks (a not-yet-started
 *       task contributes 0·weight); actual mean = Σ dur·actual / Σ dur over the SAME tasks, a blank / unknown actual counting 0 (final-review F1);
 *       no dated task -> both null
 *     - behind (unrounded): planned - (actual, null counted 0) >= 1; false when planned is null or 0 with no actual
 *     - gap = Math.round(planned - actual (null as 0)), a signed integer for display ("ช้า N%" when behind); null when not dated. total.gap likewise
 *       (null when nothing dated); total = the duration-weighted mean of every dated task of the plan, groups or not
 *     - span = contract ∪ dated tasks widened to the 1st of the first month / the last day of the last month; null with neither.
 *       contract = {start, finish} when both are valid dates, finish >= start; else null (not part of the span)
 *
 *   excelModel(view, meta, todayISO)  {days:[iso], months:[{label:'Nov-26', from, to}], todayIdx:int|null, rows:[XRow]}; the ExcelJS layer (plan-xlsx.js) only paints it
 *     meta = {project, contractor}; days = every day of view.span ([] when null); month from/to = 0-based day indexes; todayIdx null when today is outside
 *     XRow = {type:'title'|'header'|'contract'|'group'|'task'|'actual', cells:[string|number|{date:iso}|null] (7: Item, Description, Duration (days), Start,
 *            Finish, แผน %, จริง %; title rows have one cell), bar:{from,to,color}|null, fill:'#RRGGBB'|null, bold, behind}
 *     rows: title, title, header, [contract], then per item: group | task + actual. % cells are rounded integers or null. Bars are clipped to the span
 *     (null when fully outside). Actual bar: actualStart -> (actualFinish || today); null without actualStart. fill = colour of the 7 text cells only (contract '#FFC000',
 *     header grey, others '#F8CBAD' when highlighted). Bar colours: plan and contract #FF0000, group #F4B183, actual #2F6FB0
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

  function number(items) {
    var out = [], top = 0, g = 0, k = 0, inGroup = false;
    (items || []).forEach(function (it) {
      if (it.kind === 'group') { top++; inGroup = true; k = 0; out.push({ id: it.id, no: String(top) }); g = top; }
      else if (inGroup) { k++; out.push({ id: it.id, no: g + '.' + k }); }
      else { top++; out.push({ id: it.id, no: String(top) }); }
    });
    return out;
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

  function view(sched, P, todayISO) {
    var items = (sched && sched.items) || [], nos = number(items), rows = [], all = [], lo = null, hi = null;
    var group = null;
    function mkRow(it, no) {
      return { id: it.id, kind: it.kind === 'group' ? 'group' : 'task', no: no, desc: it.desc || '', start: '', finish: '', dur: null, hl: !!it.hl, dated: false,
        planned: null, actual: null, behind: false, gap: null, link: null, actualStart: null, actualFinish: null };
    }
    function finishGroup() {
      if (!group) return;
      var g = group.row, ts = group.tasks;
      if (ts.length) {
        var s = ts.reduce(function (m, t) { return t.start < m ? t.start : m; }, ts[0].start);
        var f = ts.reduce(function (m, t) { return t.finish > m ? t.finish : m; }, ts[0].finish);
        var r = roll(ts);
        g.dated = true; g.start = s; g.finish = f; g.dur = durFrom(s, f);
        g.planned = r.planned; g.actual = r.actual; g.behind = behindOf(r.planned, r.actual); g.gap = gapOf(r.planned, r.actual);
      }
      group = null;
    }
    items.forEach(function (it, i) {
      var row = mkRow(it, nos[i].no);
      if (it.kind === 'group') { finishGroup(); rows.push(row); group = { row: row, tasks: [] }; return; }
      var a = actualOf(it, P, todayISO);
      row.link = { system: it.system || '', task: it.task || '', state: a.state };
      row.actual = a.pct; row.actualStart = a.start; row.actualFinish = a.finish;
      if (dated(it)) {
        row.dated = true; row.start = it.start; row.dur = durOf(it); row.finish = finishOf(it);
        row.planned = plannedPct(it, todayISO); row.behind = behindOf(row.planned, a.pct); row.gap = gapOf(row.planned, a.pct);
        var e = { w: row.dur, planned: row.planned, actual: a.pct, start: row.start, finish: row.finish };
        all.push(e); if (group) group.tasks.push(e);
        if (lo === null || row.start < lo) lo = row.start;
        if (hi === null || row.finish > hi) hi = row.finish;
      }
      rows.push(row);
    });
    finishGroup();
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
  var HEAD = ['Item', 'Description', 'Duration (days)', 'Start', 'Finish', 'แผน %', 'จริง %'];

  function excelModel(v, meta, todayISO) {
    meta = meta || {};
    var days = [], months = [], n = 0, from = v && v.span ? v.span.from : null;
    if (from) {
      n = daysBetween(from, v.span.to) + 1;
      for (var i = 0; i < n; i++) {
        var d = addDays(from, i);
        days.push(d);
        var label = EN_MONTHS[+d.slice(5, 7) - 1] + '-' + d.slice(2, 4);
        if (months.length && months[months.length - 1].label === label) months[months.length - 1].to = i;
        else months.push({ label: label, from: i, to: i });
      }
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
      rows.push({ type: 'contract', cells: ['', 'สัญญา', daysBetween(v.contract.start, v.contract.finish) + 1, dt(v.contract.start), dt(v.contract.finish),
        pc(v.total.planned), pc(v.total.actual)], bar: bar(v.contract.start, v.contract.finish, '#FF0000'), fill: '#FFC000', bold: true, behind: false });
    }
    ((v && v.rows) || []).forEach(function (r) {
      var group = r.kind === 'group';
      rows.push({
        type: group ? 'group' : 'task',
        cells: [r.no, r.desc || '', r.dated ? r.dur : null, r.dated ? dt(r.start) : null, r.dated ? dt(r.finish) : null, pc(r.planned), pc(r.actual)],
        bar: r.dated ? bar(r.start, r.finish, group ? '#F4B183' : '#FF0000') : null,
        fill: r.hl ? '#F8CBAD' : null, bold: group, behind: !!r.behind
      });
      if (!group) {
        var ab = r.actualStart ? bar(r.actualStart, r.actualFinish || todayISO, '#2F6FB0') : null;
        rows.push({ type: 'actual', cells: [null, null, null, null, null, null, null], bar: ab, fill: null, bold: false, behind: false });
      }
    });
    return { days: days, months: months, todayIdx: todayIdx, rows: rows };
  }

  var PLAN = { excelModel: excelModel, addDays: addDays, daysBetween: daysBetween, finishOf: finishOf, durFrom: durFrom, fmtTh: fmtTh, number: number, plannedPct: plannedPct, actualOf: actualOf, view: view };
  if (typeof module === 'object' && module.exports) module.exports = PLAN;
  else root.PLAN = PLAN;
})(this);
