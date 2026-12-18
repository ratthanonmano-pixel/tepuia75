/* DASH — pure helpers of the meeting dashboard (dashboard.html). No DOM. Browser: global DASH (needs DRC). Node: require('./dash-core.js').
 * Every % comes from dr-core.js (DRC.overall of DRC.maskReport, DRC.projOverall): the same numbers as the Daily Report.
 *
 *   defects(list, pid|[pids], today)  the Defect row: {open, fixed, overdue, closedWeek, total, weeks[8], oldest[5]} (needs DFC)
 *   (settings rows are read with DRC.isCfgRow / DRC.cfgFrom / DRC.projCfgFrom — the same code as dr.js)
 *   bundle(rows, pid)            one project's data: {pid, reports, cfgs:{system: cfg}, configured:{system: true}, systems, projCfg:{sysWeights}, weighted}
 *                                (configured: the systems that have a settings row)
 *                                rows = {x_daily, x_issues, x_drcfg, doclog} (whole collections)
 *   sysPctAt(reports, sys, dateISO, cfg, past)  % of one system on a date, null with no report dated <= dateISO:
 *                                now (past falsy): its newest report dated <= dateISO (final over draft on the same date,
 *                                then the newest updatedAt) — what the Daily Report shows now;
 *                                a past date (past true): its latest FINAL report dated <= dateISO, else its latest draft
 *                                (as dr.js's chart, which drops drafts that were never saved as reports)
 *   reportAt(reports, sys, dateISO, past)  the report sysPctAt reads (same pick rule), or null
 *   projectPctAt(P, dateISO, past)  the project's % on a date: DRC.projOverall of every system's sysPctAt, where (Ruling 7)
 *                                a configured system with no number by dateISO (no report, or blank cells only — Ruling 9)
 *                                counts 0% (planned scope not started yet)
 *                                — but only when some system has a number then: no figures at all stays null (empty state)
 *   delta7(P, latestISO)         Math.round(% now) - Math.round(% on the past date 7 days before) (as dr.js shows Δ); null if either is null
 *   weeklySeries(P, latestISO)   [{date, pct}] ascending: the Sundays before the latest date (past) and the latest date (now),
 *                                at most 12, no null points
 *   latestDate(reports)          the newest valid report date, or null
 *   manpower(reports, latestISO?) {date, m, f, total, avg7, days} — the sum over systems (one report per project+system)
 *                                of the newest report day; avg7 = mean daily total of the last 7 report days; null with none
 *   docStatus(doclog, pid|[pid]) {kinds:[{kind, name, approved, sent, draft, rejected, total}], approved, sent, draft, rejected, total}
 *                                approved = อนุมัติ + อนุมัติมีเงื่อนไข, sent = ส่งแล้ว / รอผล, rejected = ไม่อนุมัติ / รอแก้ไข,
 *                                draft = รอส่ง and any other status (the status page shows those as its first option, รอส่ง)
 *   openIssues(issues, pid|[pid], today)  {count, maxAge, top:[{no, text, system, opened, age}] (5, oldest first: DRC.sortIssues)}
 *   summary(rows, pid, today)    one project's numbers: {pct, delta, latest, weighted, series, systems:[{sys, pct, notStarted?, blank?}], manpower, docs, issues,
 *                                unweighted:{systems:[system], tasks:[{sys, tasks:[task]}]}}; systems: a configured system with no number
 *                                (no report, or blank cells only) by the latest date shows 0% with notStarted: true (Rulings 7, 9); blank: true = it has a report but no
 *                                number and is not counted (no number anywhere, or no settings row); unweighted: what has no weight while
 *                                weights are set (DRC.unweightedSystems / DRC.unweightedTasks — not counted in the %)
 *   kindName(kind)               the form's name of a doclog kind (form.html's form list), else the kind code
 */
(function (root) {
  'use strict';
  var DFC = root.DFC || (typeof require === 'function' ? require('./defect-core.js') : null);   // defects only
  var DRC = root.DRC || (typeof require === 'function' ? require('./dr-core.js') : null);
  // form.html TYPES (+ rfi), in the form list's order
  var KINDS = [['rfi', 'Request for Inspection'], ['rec', 'Receptacle Test Report'], ['lt', 'Lighting Test Report'], ['lx', 'Illumination (Lux) Test Report'],
    ['fa', 'Fire Alarm Test Report'], ['el', 'Emergency Light & Exit Sign Test Report'], ['pa', 'Public Address Test Report'],
    ['db', 'Distribution Board Current & Voltage'], ['vt', 'Ventilation Air Balance Test Report'], ['ir', 'Insulation Resistance (Megger) Test Report'],
    ['pt', 'Pipe Pressure Test Report']];
  var ST = { 'อนุมัติ': 'approved', 'อนุมัติมีเงื่อนไข': 'approved', 'ส่งแล้ว / รอผล': 'sent', 'รอส่ง': 'draft', 'ไม่อนุมัติ / รอแก้ไข': 'rejected' };
  var ISO_RE = /^\d{4}-\d\d-\d\d$/;

  var thSort = function (a, b) { return String(a).localeCompare(String(b), 'th'); };
  function isoOk(d) { return ISO_RE.test(String(d || '')); }
  function addDays(iso, n) {
    var p = String(iso).split('-'), t = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2] + n));
    return t.toISOString().slice(0, 10);
  }
  function dow(iso) { var p = String(iso).split('-'); return new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay(); }
  function pidTest(pid) {
    if (Array.isArray(pid)) return function (r) { return pid.indexOf(r && r.projectId) >= 0; };
    return function (r) { return !!r && r.projectId === pid; };
  }
  var isFinal = function (r) { return (r.status || 'final') === 'final'; };
  /** sort order: newest date first; on one date the final report, then the newest updatedAt */
  function newest(a, b) {
    return String(b.date).localeCompare(String(a.date)) || (isFinal(b) ? 1 : 0) - (isFinal(a) ? 1 : 0) ||
      String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
  }

  function bundle(rows, pid) {
    var mine = pidTest(pid);
    var reports = (rows.x_daily || []).filter(mine);
    var cfgRows = (rows.x_drcfg || []).filter(function (r) { return mine(r) && DRC.isCfgRow(r); });
    var proj = (rows.x_drcfg || []).filter(function (r) { return mine(r) && r.type === 'proj'; })[0] || null;
    var names = {}, cfgs = {}, configured = {};
    cfgRows.forEach(function (r) { names[DRC.sysName(r.system)] = 1; configured[DRC.sysName(r.system)] = true; });
    reports.forEach(function (r) { names[DRC.sysName(r.system)] = 1; });
    var systems = Object.keys(names).sort(thSort);
    systems.forEach(function (s) { cfgs[s] = DRC.cfgFrom(cfgRows.filter(function (r) { return DRC.sysName(r.system) === s; })[0] || null); });
    var projCfg = DRC.projCfgFrom(proj);
    var weighted = Object.keys(projCfg.sysWeights).length > 0 || systems.some(function (s) { return Object.keys(cfgs[s].taskWeights).length > 0; });
    return { pid: pid, reports: reports, cfgs: cfgs, configured: configured, systems: systems, projCfg: projCfg, weighted: weighted };
  }

  /** the report a system shows on a date (see sysPctAt), or null */
  function reportAt(reports, sys, dateISO, past) {
    var list = (reports || []).filter(function (r) { return r && isoOk(r.date) && r.date <= dateISO && DRC.sysName(r.system) === sys; }).sort(newest);
    return (past && list.filter(isFinal)[0]) || list[0] || null;
  }
  function sysPctAt(reports, sys, dateISO, cfg, past) {
    if (!isoOk(dateISO)) return null;
    var r = reportAt(reports, sys, dateISO, past);
    return r ? DRC.overall(DRC.maskReport(r, cfg).prog, cfg) : null;
  }
  /** {system: pct} on a date as the project % counts them (Rulings 7, 9): a configured system with no number on/before D
   *  (no report, or only blank cells) is 0% once some system has a number; with no number at all every system stays null (no fake 0%).
   *  notStarted (optional {}): gets {system: true} for the systems counted 0% that way. */
  function sysPcts(P, dateISO, past, notStarted) {
    var m = {}, any = false, idle = [];
    P.systems.forEach(function (s) {
      var r = reportAt(P.reports, s, dateISO, past);
      m[s] = r ? DRC.overall(DRC.maskReport(r, P.cfgs[s]).prog, P.cfgs[s]) : null;
      if (m[s] !== null) any = true;
      else if (P.configured && P.configured[s]) idle.push(s);   // no report, or one with blank cells only (Ruling 9)
    });
    if (any) idle.forEach(function (s) { m[s] = 0; if (notStarted) notStarted[s] = true; });
    return m;
  }
  function projectPctAt(P, dateISO, past) {
    if (!isoOk(dateISO)) return null;
    return DRC.projOverall(sysPcts(P, dateISO, past), P.projCfg);
  }
  function delta7(P, latestISO) {
    if (!isoOk(latestISO)) return null;
    var o = projectPctAt(P, latestISO), po = projectPctAt(P, addDays(latestISO, -7), true);
    return o === null || po === null ? null : Math.round(o) - Math.round(po);
  }
  function weeklySeries(P, latestISO) {
    if (!isoOk(latestISO)) return [];
    var dates = [latestISO], d = addDays(latestISO, -dow(latestISO));
    if (d === latestISO) d = addDays(d, -7);
    while (dates.length < 12) { dates.push(d); d = addDays(d, -7); }
    return dates.reverse().map(function (x) { return { date: x, pct: projectPctAt(P, x, x !== latestISO) }; })
      .filter(function (p) { return p.pct !== null; });
  }
  function latestDate(reports) {
    var best = null;
    (reports || []).forEach(function (r) { if (r && isoOk(r.date) && (best === null || r.date > best)) best = r.date; });
    return best;
  }
  function num(v) { return +v || 0; }                     // exactly as dr.js reads ช / ญ ("5คน" -> 0)
  function manpower(reports, latestISO) {
    var byDay = {};                                       // date -> {project|system: report}
    (reports || []).forEach(function (r) {
      if (!r || !isoOk(r.date) || (latestISO && r.date > latestISO)) return;
      var k = (r.projectId || '') + '|' + DRC.sysName(r.system), day = byDay[r.date] = byDay[r.date] || {};
      if (!day[k] || newest(r, day[k]) < 0) day[k] = r;
    });
    var dates = Object.keys(byDay).sort().reverse();
    if (!dates.length) return null;
    var tot = function (d) {
      var m = 0, f = 0;
      Object.keys(byDay[d]).forEach(function (k) { m += num(byDay[d][k].mpM); f += num(byDay[d][k].mpF); });
      return { m: m, f: f };
    };
    var t0 = tot(dates[0]), last7 = dates.slice(0, 7);
    var avg = last7.reduce(function (s, d) { var t = tot(d); return s + t.m + t.f; }, 0) / last7.length;
    return { date: dates[0], m: t0.m, f: t0.f, total: t0.m + t0.f, avg7: avg, days: last7.length };
  }

  function kindName(k) {
    for (var i = 0; i < KINDS.length; i++) if (KINDS[i][0] === k) return KINDS[i][1];
    return String(k == null ? '' : k);
  }
  function kindOrder(k) { for (var i = 0; i < KINDS.length; i++) if (KINDS[i][0] === k) return i; return KINDS.length; }
  function docStatus(doclog, pid) {
    var mine = pidTest(pid), by = {}, out = { kinds: [], approved: 0, sent: 0, draft: 0, rejected: 0, total: 0 };
    (doclog || []).filter(mine).forEach(function (r) {
      var k = String(r.kind || ''), b = ST[r.status] || 'draft';
      var e = by[k] = by[k] || { kind: k, name: kindName(k), approved: 0, sent: 0, draft: 0, rejected: 0, total: 0 };
      e[b]++; e.total++; out[b]++; out.total++;
    });
    out.kinds = Object.keys(by).map(function (k) { return by[k]; })
      .sort(function (a, b) { return kindOrder(a.kind) - kindOrder(b.kind) || thSort(a.kind, b.kind); });
    return out;
  }

  function openIssues(issues, pid, today) {
    var mine = pidTest(pid);
    var list = DRC.sortIssues((issues || []).filter(mine), today).map(function (x) {
      var i = x.i;
      return { no: i.no, text: String(i.text == null ? '' : i.text), system: DRC.sysName(i.system), opened: i.opened || '', age: x.age };
    });
    var ages = list.map(function (x) { return x.age; }).filter(function (x) { return x !== null; });
    return { count: list.length, maxAge: ages.length ? Math.max.apply(null, ages) : null, top: list.slice(0, 5) };
  }

  /** Defect row: pid = one id or an array (ทุกโปรเจกต์). {open, fixed, overdue, closedWeek (this Monday-week), total (not deleted),
   *  weeks: DFC.weekly 8 weeks, oldest: top 5 open [{id, no, title, assignee, age (days), projectId}]} — all numbers from DFC. */
  function defects(list, pid, today) {
    var mine = pidTest(pid), L = (list || []).filter(mine), c = DFC.counts(L, today), w = DFC.weekly(L, 8, today);
    return {
      open: c.open, fixed: c.fixed, overdue: c.overdue, closedWeek: w.length ? w[w.length - 1].closed : 0, total: c.open + c.fixed + c.closed,
      weeks: w,
      oldest: DFC.oldestOpen(L, 5, today).map(function (d) {
        var cd = DFC.today(d.createdAt);
        return { id: d.id, no: d.no, title: String(d.title == null ? '' : d.title), assignee: String(d.assignee || ''), projectId: d.projectId, age: cd ? Math.max(0, DRC.daysBetween(cd, today)) : null };
      })
    };
  }

  function summary(rows, pid, today) {
    var P = bundle(rows, pid), latest = latestDate(P.reports);
    var idle = {}, pcts = latest ? sysPcts(P, latest, false, idle) : {};
    var systems = P.systems.map(function (s) {
      var o = { sys: s, pct: latest ? pcts[s] : null };
      if (idle[s]) o.notStarted = true;
      else if (o.pct == null && latest && reportAt(P.reports, s, latest)) o.blank = true;   // a report, but no number yet
      return o;
    })
      .sort(function (a, b) { return (b.pct == null ? -1 : b.pct) - (a.pct == null ? -1 : a.pct) || thSort(a.sys, b.sys); });
    return {
      pid: pid, latest: latest, weighted: P.weighted,
      pct: latest ? DRC.projOverall(pcts, P.projCfg) : null,
      delta: delta7(P, latest), series: weeklySeries(P, latest), systems: systems,
      manpower: manpower(P.reports), docs: docStatus(rows.doclog, pid), issues: openIssues(rows.x_issues, pid, today),
      unweighted: {
        systems: DRC.unweightedSystems(P.systems, P.projCfg),
        tasks: P.systems.map(function (s) { return { sys: s, tasks: DRC.unweightedTasks(P.cfgs[s]) }; }).filter(function (x) { return x.tasks.length; })
      }
    };
  }

  var DASH = {
    bundle: bundle, reportAt: reportAt, sysPctAt: sysPctAt, projectPctAt: projectPctAt, delta7: delta7, weeklySeries: weeklySeries,
    latestDate: latestDate, manpower: manpower, docStatus: docStatus, openIssues: openIssues, defects: defects, summary: summary, kindName: kindName
  };
  if (typeof module === 'object' && module.exports) module.exports = DASH;
  else root.DASH = DASH;
})(this);
