/* PLANX — paints PLAN.excelModel() into an .xlsx with ExcelJS (sheet "แผนงาน"). Browser: global PLANX. Node: require('./plan-xlsx.js').
 *
 *   build(ExcelJS, model)         Workbook. Layout: rows 1-2 titles, row 3 month header (merged over each month's day columns), row 4 header,
 *                                 then the model's body rows; 8 text columns, then one narrow column per day (row 4 has no day numbers: they render as ##### at that width).
 *                                 Page setup: landscape, fit to 1 page wide (any number tall). Frozen below the header / after column H.
 *                                 Dates are Excel dates ('[$-41E]d-mmm-yy'); today's column gets a red left border (month row down).
 *   download(model, filename)     Promise. Browser only: loads vendor/exceljs/exceljs.min.js once (script tag), builds, saves via Blob + <a download>.
 */
(function (root) {
  'use strict';
  var TEXT_COLS = 8, DAY_W = 0.9, DATE_FMT = '[$-41E]d-mmm-yy';
  var WIDTHS = [7, 46, 10, 12, 12, 10, 8, 8];
  var GREY = '#D9D9D9', RED = '#FF0000';
  var loading = null;

  function argb(hex) { return 'FF' + hex.replace('#', '').toUpperCase(); }
  function fill(hex) { return { type: 'pattern', pattern: 'solid', fgColor: { argb: argb(hex) } }; }

  function build(ExcelJS, model) {
    var wb = new ExcelJS.Workbook();
    var ws = wb.addWorksheet('แผนงาน');
    var n = model.days.length, first = TEXT_COLS + 1;
    var thin = { style: 'thin', color: { argb: 'FF808080' } }, dotted = { style: 'dotted', color: { argb: 'FF808080' } };
    var redLine = { style: 'medium', color: { argb: argb(RED) } };
    var today = model.todayIdx === null || model.todayIdx === undefined ? -1 : model.todayIdx;
    WIDTHS.forEach(function (w, i) { ws.getColumn(i + 1).width = w; });
    for (var i = 0; i < n; i++) ws.getColumn(first + i).width = DAY_W;

    var body = model.rows.filter(function (r) { return r.type !== 'title' && r.type !== 'header'; });
    var titles = model.rows.filter(function (r) { return r.type === 'title'; });
    var header = model.rows.filter(function (r) { return r.type === 'header'; })[0];

    titles.forEach(function (r, k) {
      var c = ws.getCell(1 + k, 1);
      c.value = r.cells[0];
      c.font = { bold: true, size: 12 };
    });

    function todayBorder(c, bottom) {
      var b = {};
      if (bottom) b.bottom = bottom;
      b.left = redLine;
      c.style = Object.assign({}, c.style, { border: b });
    }

    // month row (3) and header row (4)
    var MR = 3, HR = 4;
    for (var k = 1; k <= TEXT_COLS; k++) { ws.getCell(MR, k).fill = fill(GREY); ws.getCell(HR, k).fill = fill(GREY); }
    model.months.forEach(function (m) {
      var c1 = first + m.from, c2 = first + m.to;
      if (c2 > c1) (ws.mergeCellsWithoutStyle || ws.mergeCells).call(ws, MR, c1, MR, c2); // without style: each day cell keeps its own fill / today border
      var c = ws.getCell(MR, c1);
      c.value = m.label;
      c.font = { bold: true, size: 9 };
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.fill = fill(GREY);
      for (var x = c1 + 1; x <= c2; x++) ws.getCell(MR, x).fill = fill(GREY);
    });
    if (header) header.cells.forEach(function (v, k2) {
      var c = ws.getCell(HR, k2 + 1);
      c.value = v;
      c.font = { bold: true, size: 10 };
      c.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      c.border = { top: thin, bottom: thin };
    });
    model.days.forEach(function (d, i2) {
      var c = ws.getCell(HR, first + i2);      // no day number: at DAY_W it would render as #####
      c.alignment = { horizontal: 'center', vertical: 'middle' };
      c.fill = fill(GREY);
      c.border = { top: thin, bottom: thin };
    });
    if (today >= 0) { todayBorder(ws.getCell(MR, first + today)); todayBorder(ws.getCell(HR, first + today), thin); }
    ws.getRow(HR).height = 24;

    body.forEach(function (r, idx) {
      var rn = HR + 1 + idx, isActual = r.type === 'actual';
      var row = ws.getRow(rn);
      if (isActual) row.height = 8;
      var rowFill = r.fill ? fill(r.fill) : null;
      for (var k3 = 0; k3 < TEXT_COLS; k3++) {
        var c = ws.getCell(rn, k3 + 1), v = r.cells[k3];
        if (v !== null && v !== undefined && v !== '') {
          if (typeof v === 'object' && v.date) {
            var p = v.date.split('-');
            c.value = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]));
            c.numFmt = DATE_FMT;
          } else c.value = v;
        }
        c.font = { bold: !!r.bold, size: 10, color: k3 === 7 && r.behind ? { argb: argb(RED) } : undefined };
        c.alignment = { vertical: 'middle', horizontal: k3 === 1 ? 'left' : 'center' };
        if (rowFill) c.fill = rowFill;
        c.border = { bottom: dotted };
      }
      var barFrom = r.bar ? r.bar.from : -1, barTo = r.bar ? r.bar.to : -2;
      for (var i3 = 0; i3 < n; i3++) {
        var dc = ws.getCell(rn, first + i3);
        if (i3 >= barFrom && i3 <= barTo) dc.fill = fill(r.bar.color);
        if (i3 === today) todayBorder(dc, dotted); else dc.border = { bottom: dotted };
      }
    });

    ws.views = [{ state: 'frozen', xSplit: TEXT_COLS, ySplit: HR, topLeftCell: ws.getCell(HR + 1, first).address, showGridLines: false }];
    ws.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
    return wb;
  }

  function load(src) {
    if (root.ExcelJS) return Promise.resolve(root.ExcelJS);
    if (loading) return loading;
    loading = new Promise(function (ok, fail) {
      var s = root.document.createElement('script');
      s.src = src || 'vendor/exceljs/exceljs.min.js';
      s.async = true;
      s.onload = function () { root.ExcelJS ? ok(root.ExcelJS) : (loading = null, fail(new Error('ExcelJS missing'))); };
      s.onerror = function () { loading = null; fail(new Error('ExcelJS load failed: ' + s.src)); };
      root.document.head.appendChild(s);
    });
    return loading;
  }

  function download(model, filename) {
    return load().then(function (E) {
      return build(E, model).xlsx.writeBuffer();
    }).then(function (buf) {
      var blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      var url = root.URL.createObjectURL(blob), a = root.document.createElement('a');
      a.href = url; a.download = filename; a.style.display = 'none';
      root.document.body.appendChild(a); a.click();
      setTimeout(function () { a.remove(); root.URL.revokeObjectURL(url); }, 60000);
    });
  }

  var PLANX = { build: build, download: download };
  if (typeof module === 'object' && module.exports) module.exports = PLANX;
  else root.PLANX = PLANX;
})(this);
