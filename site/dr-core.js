/* DRC — pure Daily Report helpers (no DOM). Browser: global DRC. Node: require('./dr-core.js').
 *
 *   pctOf(v)            "80" / "80%" -> 80, "5/14" -> 35.71…, "" / "-" / other text -> null
 *   overall(prog)       mean of the non-null pctOf of every cell ({"area|task": value}) -> number|null
 *   delta(cur, prev)    cur - prev, null when either is null
 *   stalled(v, pv)      same value as the previous report and still < 100 (numbers only)
 *   areaPct(prog, area, task|'*')   one cell, or the mean of all cells of the area
 *   summaryLine(rep, prev, issues)  "ภาพรวม 68% (+6%) · ช่าง ช6 ญ2 10:00-17:00" [+ "\n⚠️ …"]
 *   lineText(rep, prev, issues, cfg, projectName)   the LINE message of one system's report (masks rep/prev itself)
 *   areaTasksOf(cfg, area)  the tasks of one area: cfg.areaTasks[area] (in cfg.tasks order, unknown tasks dropped),
 *                           or every cfg.tasks when the area has no list
 *   maskReport(rep, cfg)    shallow copy of rep whose prog drops, for areas with an explicit areaTasks list only,
 *                           cells of tasks not in areaTasksOf (areas with no list and areas not in cfg.areas
 *                           keep every cell, as before areaTasks); null -> null; rep is never changed
 *   helpers: key(a,t), sysName(s), fmtV(v), fmtDate(iso), daysBetween(from,to), openIssues(list), docId(prefix,key)
 */
(function (root) {
  'use strict';
  var NO_SYSTEM = 'ไม่ระบุระบบ';

  function has(v) { return v != null && String(v).trim() !== ''; }
  function key(area, task) { return area + '|' + task; }
  function sysName(s) { return has(s) ? String(s).trim() : NO_SYSTEM; }

  function pctOf(v) {
    v = String(v == null ? '' : v).trim();
    if (!v || v === '-') return null;
    var m = v.match(/^(\d+(?:\.\d+)?)\s*\/\s*(\d+(?:\.\d+)?)$/);
    if (m) return +m[2] ? (+m[1] / +m[2]) * 100 : null;
    m = v.match(/^(\d+(?:\.\d+)?)\s*%?$/);
    return m ? +m[1] : null;
  }

  function mean(list) {
    var a = list.filter(function (x) { return x !== null; });
    return a.length ? a.reduce(function (s, x) { return s + x; }, 0) / a.length : null;
  }

  function overall(prog) {
    if (!prog) return null;
    return mean(Object.keys(prog).map(function (k) { return pctOf(prog[k]); }));
  }

  function delta(cur, prev) { return cur == null || prev == null ? null : cur - prev; }

  function stalled(v, pv) {
    var p = pctOf(v), q = pctOf(pv);
    return p !== null && q !== null && Math.abs(p - q) < 1e-9 && p < 100;
  }

  function areaPct(prog, area, task) {
    prog = prog || {};
    if (task !== '*') return pctOf(prog[key(area, task)]);
    var pre = area + '|';
    return mean(Object.keys(prog).filter(function (k) { return k.indexOf(pre) === 0; }).map(function (k) { return pctOf(prog[k]); }));
  }

  function areaTasksOf(cfg, area) {
    var tasks = (cfg && cfg.tasks) || [], own = cfg && cfg.areaTasks && cfg.areaTasks[area];
    if (!Array.isArray(own)) return tasks;
    return tasks.filter(function (t) { return own.indexOf(t) >= 0; });
  }

  function maskReport(rep, cfg) {
    if (!rep) return null;
    var out = Object.assign({}, rep), prog = rep.prog || {}, areas = (cfg && cfg.areas) || [], keep = {};
    Object.keys(prog).forEach(function (k) {
      var i = k.indexOf('|'), a = i < 0 ? k : k.slice(0, i), t = i < 0 ? '' : k.slice(i + 1);
      var own = cfg && cfg.areaTasks && cfg.areaTasks[a];
      // only an area with its own list is masked; areas with no list (old rows) keep every key exactly as before
      if (areas.indexOf(a) < 0 || !Array.isArray(own) || areaTasksOf(cfg, a).indexOf(t) >= 0) keep[k] = prog[k];
    });
    out.prog = keep;
    return out;
  }

  function fmtV(v) { v = String(v == null ? '' : v).trim(); return /^\d+(\.\d+)?$/.test(v) ? v + '%' : v; }
  /** '2026-11-05' -> '5/11/2026' */
  function fmtDate(iso) {
    if (!has(iso)) return '';
    var p = String(iso).split('-');
    return p.length === 3 ? (+p[2]) + '/' + (+p[1]) + '/' + p[0] : String(iso);
  }
  function utc(iso) {
    var p = String(iso || '').split('-');
    if (p.length !== 3) return NaN;
    return Date.UTC(+p[0], +p[1] - 1, +p[2]);
  }
  /** whole days from `from` to `to` (ISO dates), null when either is missing/invalid */
  function daysBetween(from, to) {
    var a = utc(from), b = utc(to);
    return isNaN(a) || isNaN(b) ? null : Math.round((b - a) / 864e5);
  }
  function openIssues(list) {
    return (list || []).filter(function (i) { return i && i.status !== 'closed'; })
      .sort(function (a, b) { return (+a.no || 0) - (+b.no || 0); });
  }

  /** cells of rep that are stalled against prev */
  function stalledCount(rep, prev) {
    var cur = (rep && rep.prog) || {}, old = (prev && prev.prog) || {};
    return Object.keys(cur).filter(function (k) { return stalled(cur[k], old[k]); }).length;
  }

  function summaryLine(rep, prev, issues) {
    rep = rep || {};
    var o = overall(rep.prog), po = prev ? overall(prev.prog) : null;
    var head = 'ภาพรวม ' + (o === null ? '-' : Math.round(o) + '%');
    var d = o === null || po === null ? null : delta(Math.round(o), Math.round(po));
    if (d !== null) head += ' (' + (d >= 0 ? '+' : '') + d + '%)';
    head += ' · ช่าง ช' + (has(rep.mpM) ? String(rep.mpM).trim() : 0) + ' ญ' + (has(rep.mpF) ? String(rep.mpF).trim() : 0);
    if (has(rep.tFrom) || has(rep.tTo)) head += ' ' + (rep.tFrom || '') + '-' + (rep.tTo || '');
    var warn = [], n = stalledCount(rep, prev), iss = openIssues(issues);
    if (n) warn.push('ไม่ขยับ ' + n + ' รายการ');
    if (iss.length) {
      var ages = iss.map(function (i) { return daysBetween(i.opened, rep.date); }).filter(function (x) { return x !== null; });
      warn.push('ปัญหาค้าง ' + iss.length + ' เรื่อง' + (ages.length ? ' (นานสุด ' + Math.max.apply(null, ages) + ' วัน)' : ''));
    }
    return warn.length ? head + '\n⚠️ ' + warn.join(' · ') : head;
  }

  function lineText(rep, prev, issues, cfg, projectName) {
    rep = maskReport(rep || {}, cfg); prev = maskReport(prev, cfg);     // one rule for headline, stalled and detail
    var prog = rep.prog || {}, old = (prev && prev.prog) || {}, L = [];
    var areas = (cfg && cfg.areas) || [];
    L.push('Daily report ' + fmtDate(rep.date) + ' — ' + sysName(rep.system));
    L.push(summaryLine(rep, prev, issues));
    if (has(projectName)) L.push('โครงการ: ' + projectName);
    L.push('MANPOWER ช่างไฟ ช ' + (rep.mpM || 0) + ' ญ ' + (rep.mpF || 0) + ' คน' +
      (has(rep.tFrom) || has(rep.tTo) ? ' ' + (rep.tFrom || '') + '-' + (rep.tTo || '') : ''));
    L.push('--- ความคืบหน้า ---');
    areas.forEach(function (a) {
      var ts = areaTasksOf(cfg, a).filter(function (t) { return has(prog[key(a, t)]); });
      if (!ts.length) return;
      L.push(a);
      ts.forEach(function (t) {
        var v = prog[key(a, t)];
        L.push(' - ' + t + ' ' + fmtV(v) + (stalled(v, old[key(a, t)]) ? ' (ไม่ขยับจากรายงานก่อน)' : ''));
      });
    });
    var iss = openIssues(issues);
    if (iss.length) {
      L.push('--- ปัญหาค้าง ---');
      iss.forEach(function (i) {
        var age = daysBetween(i.opened, rep.date);
        L.push('#' + i.no + ' ' + i.text + (has(i.owner) ? ' | ผู้รับผิดชอบ: ' + i.owner : '') +
          (has(i.opened) ? ' | ค้าง ' + (age === null ? '' : age) + ' วัน (ตั้งแต่ ' + fmtDate(i.opened) + ')' : ''));
      });
    }
    if (has(rep.plan)) {
      L.push('--- แผนพรุ่งนี้ ---');
      String(rep.plan).split('\n').filter(has).forEach(function (x) { L.push('- ' + x.replace(/^\s*-\s*/, '')); });
    }
    if (has(rep.note)) L.push('หมายเหตุ: ' + rep.note);
    return L.join('\n');
  }

  /** A stable, backend-valid document id for a logical key (Thai text allowed in the key). */
  function docId(prefix, k) {
    var s = String(k), h1 = 0x811c9dc5, h2 = 5381;
    for (var i = 0; i < s.length; i++) {
      var c = s.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 16777619);
      h2 = (Math.imul(h2, 33) ^ c) | 0;
    }
    return prefix + '-' + (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16);
  }

  var DRC = {
    NO_SYSTEM: NO_SYSTEM, has: has, key: key, sysName: sysName, pctOf: pctOf, overall: overall, delta: delta,
    stalled: stalled, stalledCount: stalledCount, areaPct: areaPct, areaTasksOf: areaTasksOf, maskReport: maskReport, fmtV: fmtV, fmtDate: fmtDate,
    daysBetween: daysBetween, openIssues: openIssues, summaryLine: summaryLine, lineText: lineText, docId: docId
  };
  if (typeof module === 'object' && module.exports) module.exports = DRC;
  else root.DRC = DRC;
})(this);
