/**
 * TEPUIA 75 — Google Sheets backend (Apps Script web app).
 *
 * !!! WARNING: paste ONLY this file (Code.gs) into the Apps Script project.
 * !!! NEVER paste tests/fakegas.js or tests/gas/mocks.js (or any test file) into it:
 * !!! they replace Google services and token checks with fakes that accept any
 * !!! "fake:<email>" token, which would let anyone in as anyone.
 *
 * Deploy: Extensions > Apps Script in the Google Sheet, paste this file,
 *   Project Settings > Script properties: CLIENT_ID = <OAuth Web client ID>
 *   Run setup() once, then Deploy > Web app (Execute as: Me, Who has access: Anyone).
 *
 * Request  (POST, Content-Type text/plain):  {op, args:[...], idToken, reqId?}
 *   reqId (write ops): retries with the same reqId replay the first result (no double write)
 * Response (JSON): {ok:true, data} | {ok:false, code:'AUTH'|'FORBIDDEN'|'NOTFOUND'|'BAD', msg}
 *
 * ops: whoami() versions() list(col) get(col,id) add(col,obj) set(col,id,obj)
 *      update(col,id,patch) del(col,id) counterNext(key) importSeed(seed)  [admin]
 *      fileUpload(kind,mime,base64,meta) -> {id}   fileGet(id) -> {mime,base64}   fileDel(id) -> {ok:true}
 *      (Drive folder TEPUIA75-files/<projectId>/ via Drive REST v3; scope drive.file only; see appsscript.json)
 * col: 'projects' | 'doclog' | 'counters' | 'x_<name>' | 'mep-x-<name>' (-> tab x_<name>)
 *
 * Tabs: users (email | name | admin | old_names) and one tab per collection with
 * rows  id | updatedAt | json | json2 | json3 ...  (JSON split every 45,000 chars).
 *
 * Also loaded as a plain script by the browser fake (tests/fakegas.js) and by
 * node tests (tests/gas/test_backend.js) with tests/gas/mocks.js — so: Apps Script
 * APIs only, no Node APIs, no module system, and every helper ends in "_".
 */

var GAS_CHUNK_ = 45000;            // chars of JSON per cell (Sheets limit is 50,000)
var GAS_MARK_ = '~';               // prefix on every json cell so Sheets never coerces it
var GAS_MAX_JSON_ = 1000000;       // refuse documents bigger than this
var GAS_BASE_TABS_ = ['projects', 'doclog', 'counters'];
var GAS_X_NAMES_ = ['zones', 'daily', 'issues', 'drcfg'];   // app stores (mkStore) -> tabs x_<name>
var GAS_CFG_TTL_ = 21600;          // seconds CLIENT_ID / versions stay in CacheService
var GAS_MEMO_ = {};                // per-request memo (reset at the start of handle_)
var GAS_OWNED_TABS_ = ['projects', 'doclog'];   // row-level owner/admin rule: only they may set/update/del a row
var GAS_DATA_HEADER_ = ['id', 'updatedAt', 'json'];
var GAS_USERS_HEADER_ = ['email', 'name', 'admin', 'old_names'];
var GAS_LOCK_WAIT_MS_ = 4000;      // < the client's 10 s request timeout, so 'busy' arrives in time
var GAS_LOCK_DEPTH_ = 0;           // withLock_ nesting depth (re-entrant)
var GAS_IDEM_OPS_ = ['add', 'set', 'update', 'del', 'counterNext', 'fileUpload', 'fileDel'];   // accept a reqId
var GAS_NOLOCK_OPS_ = ['fileUpload', 'fileDel'];   // idempotent ops whose work (Drive I/O) must NOT run under the script lock
var GAS_FILES_ROOT_ = 'TEPUIA75-files';   // Drive folder holding every uploaded file (one subfolder per project)
var GAS_FILE_MAX_BYTES_ = 4 * 1024 * 1024;   // decoded size limit per upload (the client resizes first)
var GAS_FILE_MIMES_ = ['image/jpeg', 'image/png'];
var GAS_FILE_KINDS_ = ['plan', 'drphoto'];
var GAS_IDEM_TTL_ = 600;           // seconds a reqId's result is replayable

/* ======================= entry points ======================= */

function doPost(e) {
  var res;
  try {
    var txt = e && e.postData && e.postData.contents;
    if (typeof txt !== 'string' || !txt) {
      res = err_('BAD', 'empty body');
    } else {
      var body;
      try { body = JSON.parse(txt); } catch (x) { body = undefined; }
      res = body === undefined ? err_('BAD', 'body is not JSON') : handle_(body);
    }
  } catch (x2) {
    res = err_('BAD', String((x2 && x2.message) || x2));
  }
  return ContentService.createTextOutput(JSON.stringify(res)).setMimeType(ContentService.MimeType.JSON);
}

/** Dispatch one request. Never throws. */
function handle_(body) {
  GAS_MEMO_ = {};
  try {
    if (!isObj_(body)) return err_('BAD', 'body must be an object');
    var token = body.idToken;
    if (typeof token !== 'string' || !token) return err_('AUTH', 'missing idToken');
    var ident = verifyToken_(token);
    if (!ident || !ident.email) return err_('AUTH', 'invalid or expired token');
    var u = findUser_(ident.email);
    if (!u) return err_('FORBIDDEN', 'not in allowlist');
    // name: display only (from token). usersName/oldNames: from the allowlist row, used for legacy ownership.
    var me = { email: u.email, name: ident.name || u.name || u.email, admin: u.admin, usersName: u.name, oldNames: u.oldNames };

    var op = body.op;
    if (typeof op !== 'string' || !Object.prototype.hasOwnProperty.call(GAS_OPS_, op)) return err_('BAD', 'unknown op');
    var args = argsOf_(op, body.args);
    if (body.reqId !== undefined && body.reqId !== null && GAS_IDEM_OPS_.indexOf(op) >= 0) {
      return { ok: true, data: idempotent_(me, String(op), args, body.reqId) };
    }
    return { ok: true, data: GAS_OPS_[op](me, args) };
  } catch (e) {
    if (e && e.gasCode) return err_(e.gasCode, e.message);
    return err_('BAD', String((e && e.message) || e));
  }
}

/** CLIENT_ID from script properties, cached (per request + CacheService 6 h) to spare the properties quota. */
function clientId_() {
  if (GAS_MEMO_.clientId !== undefined) return GAS_MEMO_.clientId;
  var cache = CacheService.getScriptCache();
  var v = cache.get('cfg:CLIENT_ID');
  if (!v) {
    v = PropertiesService.getScriptProperties().getProperty('CLIENT_ID') || '';
    if (v) cache.put('cfg:CLIENT_ID', v, GAS_CFG_TTL_);
  }
  GAS_MEMO_.clientId = v;
  return v;
}

/** {tab: version} served from CacheService; on a miss rebuilt from properties (under the lock). */
function versionsMap_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('cfg:versions');
  if (hit) return JSON.parse(hit);
  return withLock_(function () {
    var again = cache.get('cfg:versions');
    if (again) return JSON.parse(again);
    var props = PropertiesService.getScriptProperties().getProperties();
    var out = {};
    GAS_BASE_TABS_.forEach(function (t) { out[t] = 0; });
    GAS_X_NAMES_.forEach(function (n) { out['x_' + n] = 0; });
    Object.keys(props).forEach(function (k) {
      if (k.indexOf('ver:') === 0) out[k.slice(4)] = Number(props[k]) || 0;
    });
    cache.put('cfg:versions', JSON.stringify(out), GAS_CFG_TTL_);
    return out;
  });
}

/** Run once from the editor: creates tabs + headers; adds you as admin if users is empty. */
function setup() {
  withLock_(function () {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var us = ss.getSheetByName('users') || ss.insertSheet('users');
    if (us.getLastRow() === 0) {
      us.getRange(1, 1, 1, GAS_USERS_HEADER_.length).setValues([GAS_USERS_HEADER_]);
      us.setFrozenRows(1);
    }
    if (us.getLastRow() < 2) {
      var me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
      if (me) us.getRange(2, 1, 1, 4).setValues([[me, '', true, '']]);
    }
    GAS_BASE_TABS_.forEach(function (t) { dataSheet_(t, true); });
    CacheService.getScriptCache().remove('cfg:CLIENT_ID');   // re-run setup() after changing CLIENT_ID
    CacheService.getScriptCache().remove('cfg:versions');
    if (!PropertiesService.getScriptProperties().getProperty('CLIENT_ID')) {
      Logger.log('Set script property CLIENT_ID (Project Settings > Script properties) before deploying.');
    }
  });
  filesRootId_(true);   // Drive folder TEPUIA75-files (outside the lock); also asks for the Drive permission
  return 'ok';
}

/**
 * Import seed data {collection:[{id,...}], ...}. From the editor: run with no
 * argument after pasting `var SEED = {...}` into another file; the importer is you.
 * Over the API: op importSeed (admin only); the importer is the caller.
 * Collections: projects, doclog, counters, x_<n> / mep-x-<n> / bare <n> (zones, daily, issues, drcfg).
 * All-or-nothing: an unknown collection, a non-array, a non-object doc or a missing/invalid id
 * fails the whole import before anything is written. Ids are kept (re-import overwrites, no duplicates).
 * Returns and logs {tab: count, ..., skipped: 0}.
 */
function importSeed(seed) {
  if (seed === undefined || seed === null) seed = (typeof SEED !== 'undefined') ? SEED : null;
  if (!seed) throw new Error('No seed: pass an object or define var SEED = {...}');
  var importer = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  return importSeed_(seed, importer);
}

/**
 * For the editor's Run button (README-th.md, section "นำเข้าข้อมูลเดิม"): imports the SEED
 * pasted into a separate file (Seed.gs: var SEED = <contents of seed.json>;). Arguments are ignored.
 * The summary appears in the Execution log.
 */
function runImportSeed() {
  if (typeof SEED === 'undefined' || !SEED) throw new Error('No SEED: add a file Seed with  var SEED = <contents of seed.json>;  then run runImportSeed again');
  return importSeed(SEED);
}

/* ======================= ops ======================= */

var GAS_OPS_ = {
  whoami: function (me) {
    // usersName / oldNames: lets the client mirror canEdit_ for legacy rows (no enteredEmail)
    return { email: me.email, name: me.name, admin: !!me.admin, usersName: me.usersName || '', oldNames: me.oldNames || [] };
  },

  versions: function () {
    return versionsMap_();
  },

  list: function (me, a) {
    var tab = docTab_(a[0]);
    return readAll_(dataSheet_(tab, false)).map(function (r) { return withId_(r.id, r.doc); });
  },

  get: function (me, a) {
    var tab = docTab_(a[0]), id = needId_(a[1]);
    var r = findDoc_(dataSheet_(tab, false), id);
    return r ? withId_(id, r.doc) : null;
  },

  add: function (me, a) {
    var tab = docTab_(a[0]), obj = needObj_(a[1]);
    return withLock_(function () {
      var sh = dataSheet_(tab, true);
      var id = Utilities.getUuid().replace(/-/g, '').slice(0, 20);
      var doc = clone_(obj);
      delete doc.id;
      doc.enteredEmail = me.email;
      doc.enteredName = me.name;
      doc.updatedAt = nowIso_();
      writeRow_(sh, sh.getLastRow() + 1, id, doc);
      bump_(tab);
      return id;
    });
  },

  set: function (me, a) {
    var tab = docTab_(a[0]), id = needId_(a[1]), obj = needObj_(a[2]);
    return withLock_(function () {
      var sh = dataSheet_(tab, true);
      var cur = findDoc_(sh, id);
      var doc = clone_(obj);
      delete doc.id;
      if (cur) {
        if (owned_(tab) && !canEdit_(me, cur.doc)) fail_('FORBIDDEN', 'only the owner or an admin can change this document');
        ['enteredEmail', 'enteredName'].forEach(function (f) {
          if (cur.doc[f] === undefined) delete doc[f]; else doc[f] = cur.doc[f];
        });
      } else {
        doc.enteredEmail = me.email;
        doc.enteredName = me.name;
      }
      doc.updatedAt = nowIso_();
      writeRow_(sh, cur ? cur.row : sh.getLastRow() + 1, id, doc);
      bump_(tab);
      return id;
    });
  },

  update: function (me, a) {
    var tab = docTab_(a[0]), id = needId_(a[1]), patch = clone_(needObj_(a[2]));
    delete patch.id;
    delete patch.enteredEmail;
    delete patch.enteredName;
    return withLock_(function () {
      var sh = dataSheet_(tab, false);
      var cur = sh && findDoc_(sh, id);
      if (!cur) fail_('NOTFOUND', 'no such document');
      if (owned_(tab) && !canEdit_(me, cur.doc)) fail_('FORBIDDEN', 'only the owner or an admin can change this document');
      var doc = cur.doc;
      Object.keys(patch).forEach(function (k) { doc[k] = patch[k]; });
      doc.updatedAt = nowIso_();
      writeRow_(sh, cur.row, id, doc);
      bump_(tab);
      return id;
    });
  },

  del: function (me, a) {
    var tab = docTab_(a[0]), id = needId_(a[1]);
    return withLock_(function () {
      var sh = dataSheet_(tab, false);
      var cur = sh && findDoc_(sh, id);
      if (!cur) fail_('NOTFOUND', 'no such document');
      if (owned_(tab) && !canEdit_(me, cur.doc)) fail_('FORBIDDEN', 'only the owner or an admin can delete');
      sh.deleteRow(cur.row);
      bump_(tab);
      return id;
    });
  },

  counterNext: function (me, a) {
    var key = a[0];
    if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(key)) fail_('BAD', 'bad counter key');
    return withLock_(function () {
      var sh = dataSheet_('counters', true);
      var cur = findDoc_(sh, key);
      var doc = cur ? cur.doc : {};
      var n = (Number(doc.n) || 0) + 1;
      doc.n = n;
      doc.updatedAt = nowIso_();
      writeRow_(sh, cur ? cur.row : sh.getLastRow() + 1, key, doc);
      bump_('counters');
      return n;
    });
  },

  importSeed: function (me, a) {
    if (!me.admin) fail_('FORBIDDEN', 'admin only');
    return importSeed_(a[0], me.email);
  },

  // Drive file ops: no script lock (Drive is slow and not part of the sheet's consistency).
  fileUpload: function (me, a) {
    var kind = a[0], mime = a[1], b64 = a[2], meta = a[3];
    if (GAS_FILE_KINDS_.indexOf(kind) < 0) fail_('BAD', 'bad kind');
    if (GAS_FILE_MIMES_.indexOf(mime) < 0) fail_('BAD', 'mime must be image/jpeg or image/png');
    if (typeof b64 !== 'string' || !b64) fail_('BAD', 'missing file data');
    if (!isObj_(meta)) fail_('BAD', 'meta must be an object');
    if (!validId_(meta.projectId)) fail_('BAD', 'bad projectId');
    var system = meta.system === undefined || meta.system === null ? '' : String(meta.system).slice(0, 100);
    if (b64.length > Math.ceil(GAS_FILE_MAX_BYTES_ / 3) * 4 + 8) fail_('BAD', 'file too large');   // cheap check before decoding
    var bytes;
    try { bytes = Utilities.base64Decode(b64); } catch (x) { fail_('BAD', 'file data is not valid base64'); }
    if (!bytes || !bytes.length) fail_('BAD', 'empty file');
    if (bytes.length > GAS_FILE_MAX_BYTES_) fail_('BAD', 'file too large (max 4 MB)');
    var ext = mime === 'image/png' ? '.png' : '.jpg';
    var base = String(meta.name === undefined || meta.name === null ? kind : meta.name).replace(/\.[A-Za-z0-9]{1,5}$/, '').replace(/[^A-Za-z0-9._\u0E00-\u0E7F-]+/g, '_').slice(0, 60) || kind;
    var up = function () {
      return driveUpload_(bytes, mime, {
        name: nowIso_().replace(/[^0-9]/g, '').slice(0, 14) + '_' + base + ext,
        mimeType: mime,
        parents: [projectFolderId_(meta.projectId, true)],
        description: JSON.stringify({ by: me.email, kind: kind, system: system })
      });
    };
    try { return { id: up() }; } catch (e) {
      if (!e || e.gasCode !== 'NOTFOUND') throw e;
      forgetDeletedFolders_(meta.projectId);   // the owner deleted a stored folder: make it again, once
      return { id: up() };
    }
  },

  fileGet: function (me, a) {
    var id = needId_(a[0]);
    var meta = ownedFile_(id);
    var blob = driveFetch_(GAS_DRIVE_API_ + '/' + encodeURIComponent(id) + '?alt=media', { method: 'get' }).getBlob();
    return { mime: meta.mimeType, base64: Utilities.base64Encode(blob.getBytes()) };
  },

  fileDel: function (me, a) {
    var id = needId_(a[0]);
    var meta = ownedFile_(id);
    var by = '';
    try { by = String((JSON.parse(meta.description || '') || {}).by || '').trim().toLowerCase(); } catch (x) { by = ''; }
    if (!me.admin && by !== me.email) fail_('FORBIDDEN', 'only the uploader or an admin can delete this file');
    driveTrash_(id);
    return { ok: true };
  }
};

var GAS_ARGNAMES_ = {
  list: ['col'], get: ['col', 'id'], add: ['col', 'obj'], set: ['col', 'id', 'obj'],
  update: ['col', 'id', 'patch'], del: ['col', 'id'], counterNext: ['key'], importSeed: ['seed'],
  fileUpload: ['kind', 'mime', 'base64', 'meta'], fileGet: ['id'], fileDel: ['id']
};

/* ======================= auth ======================= */

/**
 * Verify a Google ID token -> {email, name} or null.
 * Tests / the browser fake may define a global __VERIFY_OVERRIDE__(token) to replace this.
 * Results are cached by SHA-256 of the token until (at most) the token expires,
 * so tokeninfo is called at most once per token.
 */
function verifyToken_(token) {
  // !!! __VERIFY_OVERRIDE__ exists for tests/fakegas.js only. NEVER paste tests/fakegas.js or
  // !!! tests/gas/mocks.js into the Apps Script project: defining this global there would let
  // !!! anyone sign in as anyone. In production it must stay undefined.
  if (typeof __VERIFY_OVERRIDE__ === 'function') {
    var o = __VERIFY_OVERRIDE__(token);
    return o && o.email ? { email: String(o.email).trim().toLowerCase(), name: String(o.name || '') } : null;
  }
  if (typeof token !== 'string' || token.length > 8192) return null;
  var clientId = clientId_();
  if (!clientId) return null;

  var cache = CacheService.getScriptCache();
  var key = 'tok:' + sha256Hex_(token);
  var hit = cache.get(key);
  if (hit) {
    var c = JSON.parse(hit);
    if (c.bad) return null;
    if (c.aud === clientId && c.exp * 1000 > Date.now()) return { email: c.email, name: c.name };
  }

  var res;
  try {
    res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
  } catch (e) {
    fail_('BAD', 'auth service unavailable');            // transient: not cached
  }
  var status = res.getResponseCode();
  var claims = null;
  if (status === 200) {
    try { claims = JSON.parse(res.getContentText()); } catch (e2) { fail_('BAD', 'auth service unavailable'); }
  } else if (status !== 400) {
    fail_('BAD', 'auth service unavailable');            // 5xx / 429 etc: not cached
  }
  var nowS = Math.floor(Date.now() / 1000);
  var exp = claims ? Number(claims.exp) : 0;
  var good = !!claims &&
    claims.aud === clientId &&
    (claims.iss === 'accounts.google.com' || claims.iss === 'https://accounts.google.com') &&
    String(claims.email_verified) === 'true' &&
    typeof claims.email === 'string' && claims.email.length > 0 &&
    exp > nowS;
  if (!good) {
    cache.put(key, JSON.stringify({ bad: 1 }), 300);
    return null;
  }
  var who = { email: claims.email.trim().toLowerCase(), name: String(claims.name || '') };
  var ttl = Math.min(21600, exp - nowS);
  if (ttl >= 1) cache.put(key, JSON.stringify({ email: who.email, name: who.name, exp: exp, aud: clientId }), ttl);
  return who;
}

function users_() {
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('users');
  if (!sh || sh.getLastRow() < 2) return [];
  var vals = sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues();
  var out = [];
  vals.forEach(function (r) {
    var email = cellStr_(r[0]).trim().toLowerCase();
    if (!email) return;
    out.push({
      email: email,
      name: cellStr_(r[1]).trim(),
      admin: r[2] === true || cellStr_(r[2]).trim().toUpperCase() === 'TRUE',
      oldNames: cellStr_(r[3]).split(/[,;|\n]/).map(function (s) { return s.trim(); }).filter(function (s) { return s; })
    });
  });
  return out;
}

function findUser_(email) {
  email = String(email || '').trim().toLowerCase();
  var us = users_();
  for (var i = 0; i < us.length; i++) if (us[i].email === email) return us[i];
  return null;
}

function canEdit_(me, doc) {
  if (me.admin) return true;
  if (doc.enteredEmail) return String(doc.enteredEmail).trim().toLowerCase() === me.email;
  if (doc.enteredName) {
    // never the token's name claim (user-controlled): only the caller's users row
    var n = String(doc.enteredName).trim();
    return (!!me.usersName && n === me.usersName) || (me.oldNames || []).indexOf(n) >= 0;
  }
  return true; // legacy row with no owner at all
}

/* ======================= import ======================= */

function importSeed_(seed, importer) {
  if (typeof seed === 'string') { try { seed = JSON.parse(seed); } catch (e) { fail_('BAD', 'seed is not JSON'); } }
  if (!isObj_(seed)) fail_('BAD', 'seed must be {collection:[docs]}');
  importer = String(importer || '').trim().toLowerCase();

  // validate everything first: nothing is written unless the whole seed is good
  var plan = [];
  Object.keys(seed).forEach(function (col) {
    var tab = importTab_(col);
    if (!tab) fail_('BAD', 'unknown collection "' + col + '" (expected projects, doclog, counters, zones, daily, issues, drcfg)');
    var docs = seed[col];
    if (!Array.isArray(docs)) fail_('BAD', 'collection "' + col + '" must be an array');
    docs.forEach(function (src, i) {
      if (!isObj_(src)) fail_('BAD', col + '[' + i + '] is not an object');
      if (!validId_(src.id)) fail_('BAD', col + '[' + i + '] has an invalid id: ' + JSON.stringify(src.id === undefined ? null : src.id));
    });
    plan.push({ tab: tab, docs: docs });
  });

  var byOldName = {};
  users_().forEach(function (u) { u.oldNames.forEach(function (n) { if (!byOldName[n]) byOldName[n] = u.email; }); });

  var summary = withLock_(function () {
    var out = {};
    var maxNo = {};                    // counter key -> highest trailing doc number in imported doclog rows
    plan.forEach(function (p) {
      var tab = p.tab;
      var sh = dataSheet_(tab, true);
      var rowOf = {};
      readAll_(sh).forEach(function (r) { rowOf[r.id] = r.row; });
      var next = sh.getLastRow() + 1;
      p.docs.forEach(function (src) {
        var d = clone_(src);
        var id = d.id;
        delete d.id;
        if (tab !== 'counters') {
          if (!d.enteredEmail) {
            var nm = typeof d.enteredName === 'string' ? d.enteredName.trim() : '';
            d.enteredEmail = (nm && byOldName[nm]) || importer;
          }
          d.enteredEmail = String(d.enteredEmail).trim().toLowerCase();
          if (d.editedBy && String(d.editedBy).indexOf('@') < 0) d.editedBy = d.enteredEmail;
        }
        if (tab === 'doclog') {
          var m = /(\d+)\s*$/.exec(String(d.no || ''));
          if (m && typeof d.kind === 'string' && d.kind) {
            var key = counterKey_(d.kind, d.projectId);
            maxNo[key] = Math.max(maxNo[key] || 0, Number(m[1]));
          }
        }
        if (typeof d.updatedAt !== 'string' || !d.updatedAt) d.updatedAt = nowIso_();
        var row = rowOf[id] || next++;
        rowOf[id] = row;
        writeRow_(sh, row, id, d);
      });
      bump_(tab);
      out[tab] = (out[tab] || 0) + p.docs.length;
    });
    // never issue a number that already exists: counter n >= highest imported doc number (kind + project)
    var keys = Object.keys(maxNo);
    if (keys.length) {
      var csh = dataSheet_('counters', true);
      keys.forEach(function (key) {
        var cur = findDoc_(csh, key);
        var doc = cur ? cur.doc : {};
        if ((Number(doc.n) || 0) >= maxNo[key]) return;
        doc.n = maxNo[key];
        doc.updatedAt = nowIso_();
        writeRow_(csh, cur ? cur.row : csh.getLastRow() + 1, key, doc);
      });
      bump_('counters');
    }
    out.skipped = 0;
    return out;
  });
  Logger.log('importSeed: ' + JSON.stringify(summary));
  return summary;
}

/** Seed collection name -> tab. Also accepts the bare Claude store names (zones, daily, issues, drcfg). */
function importTab_(col) {
  var t = tabFor_(col);
  if (t) return t;
  return (typeof col === 'string' && GAS_X_NAMES_.indexOf(col) >= 0) ? 'x_' + col : null;
}

/** Same key as the app's nextDocNumber: kind__projectId ('noproj' when empty), sanitised, max 120. */
function counterKey_(kind, pid) {
  return String(kind + '__' + (pid || 'noproj')).replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 120);
}

/* ======================= storage ======================= */

function tabFor_(col) {
  if (typeof col !== 'string') return null;
  if (GAS_BASE_TABS_.indexOf(col) >= 0) return col;
  var m = /^(?:x_|mep-x-)([a-z]{1,40})$/.exec(col);
  return m && GAS_X_NAMES_.indexOf(m[1]) >= 0 ? 'x_' + m[1] : null;
}

/** Collection for the generic document ops: counters are reachable only via counterNext/importSeed. */
function docTab_(col) {
  var t = needTab_(col);
  if (t === 'counters') fail_('FORBIDDEN', 'counters change only through counterNext');
  return t;
}

function owned_(tab) { return GAS_OWNED_TABS_.indexOf(tab) >= 0; }

function dataSheet_(tab, create) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName(tab);
  if (!sh && create) sh = ss.insertSheet(tab);
  if (sh && create && sh.getLastRow() === 0) {
    sh.getRange(1, 1, 1, GAS_DATA_HEADER_.length).setValues([GAS_DATA_HEADER_]);
    sh.setFrozenRows(1);
  }
  return sh;
}

/** All documents of a sheet: [{row, id, doc}] (rows with unreadable JSON are skipped). */
function readAll_(sh) {
  if (!sh) return [];
  var last = sh.getLastRow();
  if (last < 2) return [];
  var width = Math.max(sh.getLastColumn(), 3);
  var vals = sh.getRange(2, 1, last - 1, width).getValues();
  var out = [];
  vals.forEach(function (r, i) {
    var d = parseRow_(r);
    if (d) out.push({ row: i + 2, id: d.id, doc: d.doc });
  });
  return out;
}

function findDoc_(sh, id) {
  if (!sh) return null;
  var last = sh.getLastRow();
  if (last < 2) return null;
  var ids = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < ids.length; i++) {
    if (cellStr_(ids[i][0]) === id) {
      var row = i + 2;
      var d = parseRow_(sh.getRange(row, 1, 1, Math.max(sh.getLastColumn(), 3)).getValues()[0]);
      if (d && d.id === id) return { row: row, doc: d.doc };
      // rows moved between the two reads (a delete without our lock): one consistent full read
      var all = readAll_(sh);
      for (var j = 0; j < all.length; j++) if (all[j].id === id) return { row: all[j].row, doc: all[j].doc };
      return null;
    }
  }
  return null;
}

function parseRow_(r) {
  var id = cellStr_(r[0]);
  if (!id) return null;
  var json = '';
  for (var c = 2; c < r.length; c++) {
    var s = cellStr_(r[c]);
    if (s.charAt(0) === GAS_MARK_) s = s.slice(1);
    json += s;
  }
  try {
    var doc = JSON.parse(json);
    return isObj_(doc) ? { id: id, doc: doc } : null;
  } catch (e) {
    Logger.log('unreadable row ' + id + ': ' + e);
    return null;
  }
}

/** Write one document at `row`, as plain text, clearing leftover chunk cells. Caller holds the lock. */
function writeRow_(sh, row, id, doc) {
  var json = JSON.stringify(doc);
  if (json.length > GAS_MAX_JSON_) fail_('BAD', 'document too large');
  var chunks = [];
  var i = 0;
  do {
    var end = Math.min(i + GAS_CHUNK_, json.length);
    var cc = json.charCodeAt(end - 1);
    if (end < json.length && cc >= 0xd800 && cc <= 0xdbff) end--; // don't split a surrogate pair
    chunks.push(GAS_MARK_ + json.slice(i, end));
    i = end;
  } while (i < json.length);

  var cells = [id, String(doc.updatedAt || nowIso_())].concat(chunks);
  var width = Math.max(cells.length, sh.getLastColumn(), GAS_DATA_HEADER_.length);
  while (cells.length < width) cells.push('');
  if (sh.getMaxColumns() < width) sh.insertColumnsAfter(sh.getMaxColumns(), width - sh.getMaxColumns());
  if (sh.getMaxRows() < row) sh.insertRowsAfter(sh.getMaxRows(), Math.max(100, row - sh.getMaxRows()));

  // extend the header with json2, json3... when a document needs more columns
  var head = sh.getRange(1, 1, 1, width).getValues()[0];
  for (var k = 2 + 1; k < 2 + chunks.length; k++) {
    if (cellStr_(head[k]) === '') sh.getRange(1, k + 1).setValue('json' + (k - 1));
  }

  var rng = sh.getRange(row, 1, 1, width);
  rng.setNumberFormat('@');
  rng.setValues([cells]);
}

/** Caller holds the lock. Properties stay authoritative; the cached map is updated in place. */
function bump_(tab) {
  var p = PropertiesService.getScriptProperties();
  var k = 'ver:' + tab;
  var n = (Number(p.getProperty(k)) || 0) + 1;
  p.setProperty(k, String(n));
  var cache = CacheService.getScriptCache();
  var hit = cache.get('cfg:versions');
  if (hit) {
    var m = JSON.parse(hit);
    m[tab] = n;
    cache.put('cfg:versions', JSON.stringify(m), GAS_CFG_TTL_);
  }
}

/**
 * Run fn holding the script lock. Re-entrant (nested calls reuse the outer lock).
 * Waits at most GAS_LOCK_WAIT_MS_ so 'busy' reaches the client before its 10 s timeout.
 */
function withLock_(fn) {
  if (GAS_LOCK_DEPTH_ > 0) return fn();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(GAS_LOCK_WAIT_MS_)) fail_('BAD', 'busy — try again');
  GAS_LOCK_DEPTH_++;
  try {
    var r = fn();
    SpreadsheetApp.flush();
    return r;
  } finally {
    GAS_LOCK_DEPTH_--;
    lock.releaseLock();
  }
}

/**
 * Write op with a client request id: a repeated reqId (the client retrying after a
 * timeout or lost response) replays the stored result instead of writing twice.
 * Lookup, write and store all happen under one lock; results kept GAS_IDEM_TTL_ s.
 * Only successes are stored, so a failed attempt can be retried with the same reqId.
 */
function idempotent_(me, op, args, reqId) {
  if (typeof reqId !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(reqId)) fail_('BAD', 'bad reqId');
  var key = 'req:' + reqId + ':' + sha256Hex_(me.email).slice(0, 32);
  var cache = CacheService.getScriptCache();
  var run = function () {
    var hit = cache.get(key);
    if (hit) {
      var c = JSON.parse(hit);
      if (c.op === op) return c.data;
    }
    var data = GAS_OPS_[op](me, args);
    var val = JSON.stringify({ op: op, data: data === undefined ? null : data });
    if (val.length < 90000) cache.put(key, val, GAS_IDEM_TTL_);
    return data;
  };
  // Drive ops: check -> Drive call -> record WITHOUT the lock (two concurrent duplicates may make two files).
  return GAS_NOLOCK_OPS_.indexOf(op) >= 0 ? run() : withLock_(run);
}

/* ======================= Drive helpers ======================= */
// Drive REST v3 through UrlFetchApp with the script's own OAuth token. The manifest grants only
// drive.file, which covers files and folders this script created — DriveApp would need full drive.
// Folder ids live in Script Properties: FILES_ROOT_ID (TEPUIA75-files) and files:p:<projectId>.

var GAS_DRIVE_API_ = 'https://www.googleapis.com/drive/v3/files';
var GAS_DRIVE_UPLOAD_ = 'https://www.googleapis.com/upload/drive/v3/files';
var GAS_FOLDER_MIME_ = 'application/vnd.google-apps.folder';
var GAS_ROOT_PROP_ = 'FILES_ROOT_ID';

/**
 * One Drive REST call -> the HTTPResponse when 2xx. Maps 404 -> NOTFOUND, 403 -> FORBIDDEN,
 * anything else (and a network failure) -> BAD, so a permission or quota problem is never
 * mistaken for "file gone".
 */
function driveFetch_(url, params) {
  var p = params || {};
  p.muteHttpExceptions = true;
  p.headers = { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() };
  var res;
  try { res = UrlFetchApp.fetch(url, p); } catch (e) { fail_('BAD', 'Drive unavailable — try again'); }
  var st = res.getResponseCode();
  if (st >= 200 && st < 300) return res;
  if (st === 404) fail_('NOTFOUND', 'no such file');
  if (st === 403) fail_('FORBIDDEN', 'Drive refused access');
  fail_('BAD', 'Drive error ' + st + ' — try again');
}

function driveJson_(url, params) { return JSON.parse(driveFetch_(url, params).getContentText()); }

/** Create a folder (under parentId, or My Drive when none) -> its id. */
function driveNewFolder_(name, parentId) {
  var meta = { name: name, mimeType: GAS_FOLDER_MIME_ };
  if (parentId) meta.parents = [parentId];
  return driveJson_(GAS_DRIVE_API_ + '?fields=id', { method: 'post', contentType: 'application/json', payload: JSON.stringify(meta) }).id;
}

/**
 * The folder id stored under property `key`, creating the folder once when `create`.
 * Drive work stays outside the script lock: make the folder first, then record it under the
 * lock with a re-check; a racing request that lost keeps the winner's id and trashes its own.
 */
function storedFolder_(key, name, parentId, create) {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty(key);
  if (id || !create) return id || null;
  var made = driveNewFolder_(name, parentId);
  var won;
  try {
    won = withLock_(function () {
      var cur = props.getProperty(key);
      if (cur) return cur;
      props.setProperty(key, made);
      return made;
    });
  } catch (e) { won = null; }
  if (won !== made) {
    try { driveTrash_(made); } catch (x) { /* best effort */ }
    if (!won) fail_('BAD', 'busy — try again');
  }
  return won;
}

/** The TEPUIA75-files folder id (created when `create`), or null. */
function filesRootId_(create) { return storedFolder_(GAS_ROOT_PROP_, GAS_FILES_ROOT_, null, create); }

function projectFolderId_(projectId, create) {
  var root = filesRootId_(create);
  if (!root) return null;
  return storedFolder_('files:p:' + projectId, projectId, root, create);
}

/** Drop stored folder ids whose folder is gone (deleted or in the trash) so they are made again. */
function forgetDeletedFolders_(projectId) {
  var props = PropertiesService.getScriptProperties();
  ['files:p:' + projectId, GAS_ROOT_PROP_].forEach(function (key) {
    var id = props.getProperty(key);
    if (!id) return;
    var gone;
    try { gone = !!driveMeta_(id, 'trashed').trashed; } catch (e) { if (!e || e.gasCode !== 'NOTFOUND') throw e; gone = true; }
    if (gone) props.deleteProperty(key);
  });
}

/** Upload bytes as a new file (multipart) -> its id. */
function driveUpload_(bytes, mime, meta) {
  var b = 'tepuia75' + Utilities.getUuid().replace(/-/g, '');
  var head = '--' + b + '\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n' + JSON.stringify(meta) +
    '\r\n--' + b + '\r\nContent-Type: ' + mime + '\r\n\r\n';
  var payload = Utilities.newBlob(head).getBytes().concat(bytes, Utilities.newBlob('\r\n--' + b + '--\r\n').getBytes());
  return driveJson_(GAS_DRIVE_UPLOAD_ + '?uploadType=multipart&fields=id', {
    method: 'post', contentType: 'multipart/related; boundary=' + b, payload: payload
  }).id;
}

function driveTrash_(id) {
  driveFetch_(GAS_DRIVE_API_ + '/' + encodeURIComponent(id) + '?fields=id', { method: 'patch', contentType: 'application/json', payload: JSON.stringify({ trashed: true }) });
}

function driveMeta_(id, fields) {
  return driveJson_(GAS_DRIVE_API_ + '/' + encodeURIComponent(id) + '?fields=' + encodeURIComponent(fields), { method: 'get' });
}

/** Metadata {id,mimeType,description,...} of a file under TEPUIA75-files and not trashed; NOTFOUND / FORBIDDEN otherwise. */
function ownedFile_(id) {
  var root = filesRootId_(false);
  var meta = driveMeta_(id, 'id,mimeType,trashed,parents,description');
  if (!root || !underFolder_(meta.parents || [], root)) fail_('FORBIDDEN', 'not an app file');
  if (meta.trashed) fail_('NOTFOUND', 'no such file');
  return meta;
}

/** True when one of `parents` is rootId or has it as an ancestor (bounded depth). */
function underFolder_(parents, rootId) {
  var level = parents.slice();
  for (var depth = 0; depth < 4 && level.length; depth++) {
    if (level.indexOf(rootId) >= 0) return true;
    var next = [];
    for (var i = 0; i < level.length && i < 5; i++) {
      var up;
      try { up = driveMeta_(level[i], 'parents').parents || []; } catch (e) { if (e && e.gasCode === 'NOTFOUND') continue; throw e; }
      next = next.concat(up);
    }
    level = next;
  }
  return false;
}

/* ======================= small helpers ======================= */

function argsOf_(op, raw) {
  if (Array.isArray(raw)) return raw;
  if (raw === undefined || raw === null) return [];
  if (isObj_(raw)) return (GAS_ARGNAMES_[op] || []).map(function (n) { return raw[n]; });
  fail_('BAD', 'args must be an array');
}

function needTab_(col) {
  var t = tabFor_(col);
  if (!t) fail_('BAD', 'unknown collection');
  return t;
}

function validId_(id) { return typeof id === 'string' && /^[A-Za-z0-9_.:-]{1,200}$/.test(id); }

function needId_(id) {
  if (!validId_(id)) fail_('BAD', 'bad id');
  return id;
}

function needObj_(o) {
  if (!isObj_(o)) fail_('BAD', 'expected an object');
  return o;
}

function isObj_(o) { return o !== null && typeof o === 'object' && Object.prototype.toString.call(o) === '[object Object]'; }

function clone_(o) { return JSON.parse(JSON.stringify(o)); }

function withId_(id, doc) {
  var o = { id: id };
  Object.keys(doc).forEach(function (k) { if (k !== 'id') o[k] = doc[k]; });
  return o;
}

function cellStr_(v) {
  if (v === null || v === undefined) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return isNaN(v.getTime()) ? '' : v.toISOString();
  return String(v);
}

function nowIso_() { return new Date().toISOString(); }

function sha256Hex_(s) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)
    .map(function (b) { return ('0' + (b & 0xff).toString(16)).slice(-2); }).join('');
}

function err_(code, msg) { return { ok: false, code: code, msg: String(msg || '') }; }

function fail_(code, msg) {
  var e = new Error(msg);
  e.gasCode = code;
  throw e;
}
