/* DFC — pure Defect / Punch-list helpers (no DOM). Browser: global DFC. Node: require('./defect-core.js').
 * Dates are Asia/Bangkok (UTC+7, no DST); weeks start Monday. Row shape: see docs/superpowers/specs/2026-12-15-defect-design.md.
 *
 *   STATUS                {open,fixed,closed: {label, color}}  red / orange / green
 *   today(now?)           'YYYY-MM-DD' in Asia/Bangkok
 *   isOverdue(d, today)   status open and due < today
 *   areaOf(plan, x, y)    name of the first plan.zones[{area,pts:[[x,y]..]}] containing the point ('' if none; concave ok)
 *   filter(list, f, today) f {planId?, area?, system?, assignee?, status?:[..], overdue?, q?}; deleted rows excluded
 *   counts(list, today)   {open, fixed, closed, overdue} (deleted excluded)
 *   weekly(list, weeks, today)  [{week:'YYYY-MM-DD' (Monday), opened, closed}] oldest first, last = this week
 *   closedOn(d, date)     currently closed and its LAST 'close' in log fell on date (a reopen+close counts once)
 *   oldestOpen(list, n, today)  the n oldest open defects by createdAt
 *   assignees(list)       distinct non-empty assignees, Thai sort
 *   exportRows(list, plans) [{no,title,zone,system,assignee,due,status,created,age}] (status in Thai; age in days:
 *                         created -> today, or -> the close date for a closed defect)
 *   canAct(d, act, me)    me {email, admin}; act fixed|close|reject|reopen|delete|move|edit — mirrors the server rules
 */
(function (root) {
  'use strict';
  var STATUS = {
    open: { label: 'เปิดอยู่', color: '#d83a2e' },
    fixed: { label: 'แก้แล้ว รอตรวจ', color: '#e8902a' },
    closed: { label: 'ปิดแล้ว', color: '#2e9d5b' }
  };
  var BKK_MS = 7 * 3600 * 1000, DAY_MS = 86400000;

  function has(v) { return v != null && String(v).trim() !== ''; }
  function live(list) { return Array.isArray(list) ? list.filter(function (d) { return d && !d.deleted; }) : []; }

  // ISO string / ms / Date -> 'YYYY-MM-DD' in Bangkok ('' when unparseable)
  function dateOf(v) {
    if (v == null || v === '') return '';
    var t = v instanceof Date ? v.getTime() : new Date(v).getTime();
    if (isNaN(t)) return '';
    return new Date(t + BKK_MS).toISOString().slice(0, 10);
  }
  function today(now) { return dateOf(now || new Date()); }
  function dayNum(iso) { return Math.floor(Date.parse(iso + 'T00:00:00Z') / DAY_MS); }
  function mondayOf(iso) {
    var n = dayNum(iso), dow = (new Date(n * DAY_MS).getUTCDay() + 6) % 7; // Mon=0
    return new Date((n - dow) * DAY_MS).toISOString().slice(0, 10);
  }

  function isOverdue(d, t) { return !!d && d.status === 'open' && has(d.due) && String(d.due) < String(t); }

  function inPoly(pts, x, y) {
    var c = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0], yi = pts[i][1], xj = pts[j][0], yj = pts[j][1];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  function areaOf(plan, x, y) {
    var zs = plan && Array.isArray(plan.zones) ? plan.zones : [];
    for (var i = 0; i < zs.length; i++) {
      var z = zs[i];
      if (z && Array.isArray(z.pts) && z.pts.length >= 3 && inPoly(z.pts, x, y)) return z.area || '';
    }
    return '';
  }

  function filter(list, f, t) {
    f = f || {};
    var q = has(f.q) ? String(f.q).trim().toLowerCase() : '';
    return live(list).filter(function (d) {
      if (f.planId && d.planId !== f.planId) return false;
      if (f.area && d.area !== f.area) return false;
      if (f.system && d.system !== f.system) return false;
      if (f.assignee && d.assignee !== f.assignee) return false;
      if (Array.isArray(f.status) && f.status.length && f.status.indexOf(d.status) < 0) return false;
      if (f.overdue && !isOverdue(d, t)) return false;
      if (q) {
        var hay = [d.no, d.title, d.detail, d.assignee, d.area, d.system].join('\n').toLowerCase();
        if (hay.indexOf(q) < 0) return false;
      }
      return true;
    });
  }

  function counts(list, t) {
    var c = { open: 0, fixed: 0, closed: 0, overdue: 0 };
    live(list).forEach(function (d) {
      if (c[d.status] != null) c[d.status]++;
      if (isOverdue(d, t)) c.overdue++;
    });
    return c;
  }

  function closeDate(d) {
    var log = d && Array.isArray(d.log) ? d.log : [];
    for (var i = log.length - 1; i >= 0; i--) if (log[i] && log[i].act === 'close') return dateOf(log[i].at);
    return '';
  }
  function closedOn(d, date) {
    return !!d && !d.deleted && d.status === 'closed' && closeDate(d) !== '' && closeDate(d) === date;
  }

  function weekly(list, weeks, t) {
    var n = Math.floor(Number(weeks)) || 0, out = [], idx = {};
    if (n <= 0) return out;
    var cur = dayNum(mondayOf(t));
    for (var i = n - 1; i >= 0; i--) {
      var w = new Date((cur - 7 * i) * DAY_MS).toISOString().slice(0, 10);
      idx[w] = out.length; out.push({ week: w, opened: 0, closed: 0 });
    }
    live(list).forEach(function (d) {
      var c = dateOf(d.createdAt);
      if (c) { var k = idx[mondayOf(c)]; if (k != null) out[k].opened++; }
      if (d.status === 'closed') {
        var x = closeDate(d);
        if (x) { var m = idx[mondayOf(x)]; if (m != null) out[m].closed++; }
      }
    });
    return out;
  }

  function oldestOpen(list, n, t) {
    var k = Math.max(0, Math.floor(Number(n)) || 0);
    return live(list).filter(function (d) { return d.status === 'open'; }).sort(function (a, b) {
      var x = String(a.createdAt || ''), y = String(b.createdAt || '');
      var ta = Date.parse(x), tb = Date.parse(y);
      if (!isNaN(ta) && !isNaN(tb) && ta !== tb) return ta - tb;
      return String(a.no || '') < String(b.no || '') ? -1 : String(a.no || '') > String(b.no || '') ? 1 : 0;
    }).slice(0, k);
  }

  function assignees(list) {
    var seen = {}, out = [];
    live(list).forEach(function (d) {
      if (!has(d.assignee)) return;
      var a = String(d.assignee).trim();
      if (!seen[a]) { seen[a] = 1; out.push(a); }
    });
    return out.sort(function (a, b) { return a.localeCompare(b, 'th'); });
  }

  function exportRows(list, plans) {
    var t = today();
    return live(list).map(function (d) {
      var created = dateOf(d.createdAt), end = d.status === 'closed' && closeDate(d) ? closeDate(d) : t;
      return {
        no: d.no || '', title: d.title || '', zone: d.area || '', system: d.system || '', assignee: d.assignee || '',
        due: d.due || '', status: (STATUS[d.status] || { label: d.status || '' }).label, created: created,
        age: created ? Math.max(0, dayNum(end) - dayNum(created)) : 0
      };
    });
  }

  function hasAfterFile(d) {
    return Array.isArray(d.after) && d.after.some(function (a) { return a && typeof a.fileId === 'string' && has(a.fileId); });   // = Code.gs hasUploaded_
  }
  function canAct(d, act, me) {
    if (!d || d.deleted || !me || !has(me.email)) return false;
    var owner = !!me.admin || (has(d.createdBy) && String(d.createdBy).toLowerCase() === String(me.email).toLowerCase());
    switch (act) {
      case 'fixed': return d.status === 'open' && hasAfterFile(d);
      case 'close': case 'reject': return d.status === 'fixed' && owner;
      case 'reopen': return d.status === 'closed' && owner;
      case 'delete': return owner;
      case 'move': return d.status === 'open' && owner;
      case 'edit': return d.status === 'open' || d.status === 'fixed';
      default: return false;
    }
  }

  var DFC = {
    STATUS: STATUS, today: today, isOverdue: isOverdue, areaOf: areaOf, filter: filter, counts: counts, weekly: weekly,
    closedOn: closedOn, oldestOpen: oldestOpen, assignees: assignees, exportRows: exportRows, canAct: canAct
  };
  if (typeof module === 'object' && module.exports) module.exports = DFC;
  else root.DFC = DFC;
})(this);
