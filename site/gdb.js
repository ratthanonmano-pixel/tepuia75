/* GDB — browser adapter for the Google Apps Script backend (apps-script/Code.gs).
 *
 * Mirrors the slice of Claude's `db` / `user` capabilities the app uses, so the app
 * can swap `claude.use('db')` for GDB.db() and `claude.use('user')` for GDB.user().
 * Loads Google Identity Services only when GDB.init() runs (never in Claude mode).
 *
 *   GDB.init({execUrl, clientId, pollMs?}) -> Promise<void>
 *   GDB.signIn()        -> Promise<{email,name,admin}>   (rejects: code 'denied' | 'NO_PROMPT' | ...)
 *   GDB.renderButton(el)   Google's button, for when the one-tap prompt can't show
 *   GDB.hasKept(clientId) -> bool   a still-valid sign-in is kept in this browser (signIn() will not prompt); usable before init
 *   GDB.onAuth(cb)         cb('ok' | 'denied' | 'expired')
 *   GDB.onStatus(cb)       cb('ok' | 'offline' | 'auth') on every change
 *   GDB.status()        -> 'ok' | 'offline' | 'auth'
 *   GDB.retry()         -> Promise<status>   (re-polls; use for the "ลองอีกครั้ง" button)
 *   GDB.whoami()        -> Promise<{email,name,admin}|null>
 *   GDB.legacyNames()   -> {usersName, oldNames[]}  the signed-in user's users-tab name + old_names
 *                          (rows without enteredEmail are theirs when enteredName matches; mirrors Code.gs canEdit_)
 *   GDB.user()          -> {id(), can(cap), profiles(ids)}   all async, like claude.use('user')
 *   GDB.call(op, args, {timeoutMs}) -> Promise<data>   any backend op (no reqId; reads and one-off calls)
 *   GDB.files.upload(kind, blob, meta) -> {id}; .get(id) -> Blob; .del(id)   (kind 'plan'|'drphoto'; 60 s timeout;
 *        an upload retried after OFFLINE reuses its reqId, so the server keeps one file)
 *   GDB.db()            -> {collection(name), doc('col/id'), counterNext(key)}
 *        collection(n).add(obj) -> {id}; .doc(id).get() -> {exists,id,data()};
 *        .doc(id).set(obj) / .update(patch, opts?) / .delete(opts?); .onSnapshot(cb, err) -> unsubscribe
 *        opts {token?, rev?} (doclog edit lock / stale-write guard, see Code.gs) go to the server as-is.
 *        update resolves to {id, rev} (the new rev) for doclog on a lockApi server, else undefined.
 *        snapshots are {docs:[{id, data()}]} like Claude's.
 *   GDB.lock            doclog edit lock (server with whoami.lockApi only):
 *        .supported() -> bool    the server has lockApi (false until sign-in, and against an old Code.gs)
 *        .token()     -> string  this tab's lock token (made on first use; kept across a reload in sessionStorage,
 *                                new after sign-out / account change and in a duplicated tab)
 *        .newToken()  -> string  replace it: start a new edit session (a token an admin cleared is refused
 *                                by lockTake with UNLOCKED_BY for good)
 *        .take(id, token?) -> {lockedUntil, rev}; .beat(id, token?) -> {lockedUntil};
 *        .release(id, token?) -> true; .clear(id) -> true [admin]     (token defaults to .token())
 *        No retries beyond rpc's own, no reqId: lock ops are idempotent for the same token.
 *   GDB.defects         defect / punch list (x_defects; server state machine, see Code.gs; read it with
 *                       db().collection('defects') like the other stores — plain writes there are FORBIDDEN):
 *        .supported() -> bool    the server has whoami.defectApi (false until sign-in, and against an old Code.gs)
 *        .add(row) -> the stored row {id, no:'D-001', rev:1, status:'open', log, ...}   row.id client-made; an
 *                     identical re-send after OFFLINE reuses the reqId (like add); the server also returns the
 *                     stored row for an id it already has, so a retry never takes a second number
 *        .edit(id, patch, rev) -> {rev};  .act(id, act, data?, rev) -> {rev, status}   (an identical re-send after
 *                     OFFLINE reuses the reqId too: a committed write whose reply was lost replays, never a false STALE)
 *                     act fixed|reject|close|reopen|delete|move; rejects STALE (data {rev}), FORBIDDEN, BAD, NOTFOUND
 *
 * Errors reject with Error{code, data?}: OFFLINE (network/timeout/backend busy), AUTH,
 * FORBIDDEN, NOTFOUND, BAD, and from doclog writes LOCKED (data {lockedBy, lockedName, lockedUntil}),
 * UNLOCKED_BY (data {unlockedName}), STALE (data {rev}). Never alerts; the app reads status()/onStatus.
 * Polling: one `versions` op per round, every pollMs (20 s), when the tab becomes
 * visible, and right after our own writes; `list` only for collections whose
 * version moved. No rounds while document.hidden. A `list` that was in flight
 * when one of our writes to that collection resolved is discarded (re-listed).
 * Writes carry a reqId: a call's own retries reuse it, and so does an identical
 * add/counterNext/defectAdd/defectEdit/defectAct re-sent within 9 min after an OFFLINE failure; the server
 * replays instead of re-writing. set/update/del get a fresh reqId per call.
 * signOut() and 'denied' drop cached data, names AND onSnapshot subscriptions:
 * subscribe again after the next sign-in.
 */
(function () {
  'use strict';
  var GIS_SRC = 'https://accounts.google.com/gsi/client';
  var TIMEOUT_MS = 10000;                 // per request (writes, versions, get, whoami)
  var FILE_TIMEOUT_MS = 60000;            // file upload / download carry base64 payloads
  var LIST_TIMEOUT_MS = 25000;            // list returns whole tabs (snapshots included): allow longer
  var TRANSIENT = /busy|try again|unavailable/i;   // BAD messages that are not the caller's fault
  var BACKOFF = [600, 1800];              // retries for transient backend errors
  var REFRESH_WAIT_MS = 15000;            // give up a silent token refresh after this
  var REFRESH_EARLY_MS = 5 * 60 * 1000;   // refresh this long before the token expires

  var cfg = null;                         // {execUrl, clientId, pollMs}
  var gisReady = null;                    // Promise<void>
  var token = null, tokenExp = 0;         // tokenExp: ms epoch, 0 = unknown
  var me = null;                          // {email,name,admin}
  var legacy = { usersName: '', oldNames: [] };   // caller's users-tab name / old_names (legacy row ownership)
  var state = 'auth';
  var authCbs = [], statusCbs = [];
  var waiters = [];                       // [{resolve}] waiting for the next credential
  var refreshing = null;                  // Promise<bool>
  var refreshTimer = null;
  var subs = {};                          // tab -> [{cb, err}]
  var cache = {};                         // tab -> {ver, docs:[plain objects with id]}
  var names = {};                         // email -> display name seen in data
  var writeGen = {};                      // tab -> count of our writes that resolved
  var dataOwner = null;                   // email whose data is in cache
  var epoch = 0;                          // bumped on sign-out / denied: drops in-flight results
  var failedWrites = {};                  // JSON([op,args]) -> {reqId, at}: writes that ended OFFLINE
  var IDEM_MS = 9 * 60 * 1000;            // reuse a failed write's reqId this long (server keeps 10 min)
  var pollTimer = null, polling = null, pollAgain = false;
  var lockApi = false;                    // whoami.lockApi: the server has the doclog edit lock
  var defectApi = false;                  // whoami.defectApi: the server has x_defects + the defect ops
  var lockToken = null;                   // this tab's lock token (made on first use; kept in sessionStorage, see myLockToken)
  var LOCK_SS = 'gdb-locktok', tabId = newReqId('b'), born = Date.now(), bc = null;

  /* ---------------- small helpers ---------------- */
  function err(code, msg, data) { var e = new Error(msg || code); e.code = code; if (data !== undefined) e.data = data; return e; }
  function clone(o) { return o === undefined ? undefined : JSON.parse(JSON.stringify(o)); }
  function emit(list, v) { list.slice().forEach(function (cb) { try { cb(v); } catch (e) { setTimeout(function () { throw e; }); } }); }
  function setStatus(s) { if (s !== state) { state = s; emit(statusCbs, s); } }
  function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
  function newReqId(prefix) {
    var a = new Uint8Array(12), out = prefix || 'w';
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(a);
    else for (var i = 0; i < a.length; i++) a[i] = Math.floor(Math.random() * 256);
    for (var j = 0; j < a.length; j++) out += ('0' + a[j].toString(16)).slice(-2);
    return out;
  }
  /** Forget everything that belongs to the signed-in user (data, names, subscriptions). */
  function dropUserData() {
    epoch++;
    lockToken = null;                     // the next account on this tab gets its own lock token
    try { sessionStorage.removeItem(LOCK_SS); } catch (e) {}
    subs = {};
    cache = {};
    names = {};
    writeGen = {};
    failedWrites = {};
  }

  /** App collection name -> backend tab ('zones' / 'mep-x-zones' / 'x_zones' -> 'x_zones'). */
  function tabOf(name) {
    name = String(name || '');
    if (name === 'projects' || name === 'doclog' || name === 'counters') return name;
    if (name.indexOf('x_') === 0) return name;
    if (name.indexOf('mep-x-') === 0) return 'x_' + name.slice(6);
    return 'x_' + name;
  }

  function jwtExp(t) {
    try {
      var p = String(t).split('.')[1];
      if (!p) return 0;
      var j = JSON.parse(decodeURIComponent(escape(atob(p.replace(/-/g, '+').replace(/_/g, '/')))));
      return j && j.exp ? Number(j.exp) * 1000 : 0;
    } catch (e) { return 0; }
  }

  function learnNames(docs) {
    docs.forEach(function (d) {
      if (d && typeof d.enteredEmail === 'string' && d.enteredName) names[d.enteredEmail.toLowerCase()] = String(d.enteredName);
    });
  }

  /* ---------------- Google Identity Services ---------------- */
  function loadGis() {
    if (window.google && window.google.accounts && window.google.accounts.id) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = GIS_SRC;
      s.async = true;
      s.onload = function () {
        if (window.google && window.google.accounts && window.google.accounts.id) resolve();
        else reject(err('OFFLINE', 'Google sign-in did not load'));
      };
      s.onerror = function () { reject(err('OFFLINE', 'Google sign-in did not load')); };
      document.head.appendChild(s);
    });
  }

  /* ---- the sign-in is kept for the other pages of the app (form / Daily Report / Dashboard) ----
     Google's ID token is valid for about an hour; it is kept in this browser until then, so moving
     between pages (or reloading) does not ask for Google again. Sign-out / not allowed / a rejected
     token forget it. */
  var KEEP_MIN_MS = REFRESH_EARLY_MS;     // don't reuse a token that is already due for a refresh
  function keepKey() { return 'gdb-auth:' + (cfg ? cfg.clientId : ''); }
  function keepToken(t, exp) {
    try { localStorage.setItem(keepKey(), JSON.stringify({ t: t, exp: exp || (Date.now() + 50 * 60 * 1000) })); } catch (e) {}
  }
  /** forget the kept token — only if it is this page's (another tab may have kept a newer one) */
  function forgetToken() {
    try {
      var v = JSON.parse(localStorage.getItem(keepKey()) || 'null');
      if (!v || !token || v.t === token) localStorage.removeItem(keepKey());
    } catch (e) {}
  }
  function keptToken() {
    try {
      var v = JSON.parse(localStorage.getItem(keepKey()) || 'null');
      if (v && v.t && Number(v.exp) - Date.now() > KEEP_MIN_MS) return v;
    } catch (e) {}
    try { localStorage.removeItem(keepKey()); } catch (e) {}
    return null;
  }

  function onCredential(resp) {
    var t = resp && resp.credential;
    if (!t) return;
    token = t;
    tokenExp = jwtExp(t);
    keepToken(t, tokenExp);
    scheduleRefresh();
    var w = waiters; waiters = [];
    w.forEach(function (x) { x.resolve(t); });
    if (!w.length) afterSignIn().catch(function () {});   // e.g. Google's button clicked on its own
  }

  /** Ask GIS for a credential. Resolves the token, or null if the prompt can't show / times out. */
  function requestToken() {
    return new Promise(function (resolve) {
      var done = false;
      var w = { resolve: function (t) { if (!done) { done = true; clearTimeout(to); resolve(t); } } };
      var to = setTimeout(function () { drop(); w.resolve(null); }, REFRESH_WAIT_MS);
      function drop() { waiters = waiters.filter(function (x) { return x !== w; }); }
      waiters.push(w);
      try {
        window.google.accounts.id.prompt(function (n) {
          if (!n) return;
          var notShown = (n.isNotDisplayed && n.isNotDisplayed()) || (n.isSkippedMoment && n.isSkippedMoment()) || (n.isDismissedMoment && n.isDismissedMoment() && n.getDismissedReason && n.getDismissedReason() !== 'credential_returned');
          if (notShown) { drop(); w.resolve(null); }
        });
      } catch (e) { drop(); w.resolve(null); }
    });
  }

  /** Silent token refresh (one at a time). Resolves true when a new token arrived. */
  function refresh() {
    if (!refreshing) {
      refreshing = (gisReady || Promise.reject(err('AUTH', 'not initialised')))
        .then(requestToken)
        .then(function (t) { return !!t; }, function () { return false; })
        .then(function (ok) { refreshing = null; return ok; });
    }
    return refreshing;
  }

  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    if (!tokenExp) return;
    var wait = tokenExp - Date.now() - REFRESH_EARLY_MS;
    refreshTimer = setTimeout(function () { if (me) refresh(); }, Math.max(1000, wait));
  }

  function expired() {
    forgetToken();
    token = null;
    tokenExp = 0;
    clearTimeout(refreshTimer);
    setStatus('auth');
    emit(authCbs, 'expired');
  }

  function legacyOf(who) {
    return { usersName: String((who && who.usersName) || ''), oldNames: (who && Array.isArray(who.oldNames) ? who.oldNames : []).map(String) };
  }

  function denied() {
    try { localStorage.removeItem(keepKey()); } catch (e) {}
    legacy = { usersName: '', oldNames: [] };
    dropUserData();
    dataOwner = null;
    token = null;
    me = null;
    tokenExp = 0;
    clearTimeout(refreshTimer);
    setStatus('auth');
    emit(authCbs, 'denied');
  }

  /** whoami with the current token; on success fire onAuth('ok') and start polling. */
  function afterSignIn() {
    return rpc('whoami', [], { noRefresh: true }).then(function (who) {
      if (dataOwner && dataOwner !== who.email) { epoch++; cache = {}; names = {}; writeGen = {}; failedWrites = {}; lockToken = null; }
      dataOwner = who.email;
      me = { email: who.email, name: who.name, admin: !!who.admin };
      legacy = legacyOf(who);
      lockApi = !!who.lockApi;
      defectApi = !!who.defectApi;
      if (me.name) names[me.email] = me.name;
      setStatus('ok');
      emit(authCbs, 'ok');
      startPolling();
      pollSoon();
      return clone(me);
    }, function (e) {
      if (e.code === 'FORBIDDEN') { denied(); throw err('denied', 'บัญชีนี้ยังไม่ได้รับอนุญาต — ติดต่อผู้ดูแล'); }
      if (e.code === 'AUTH') { forgetToken(); token = null; setStatus('auth'); }
      throw e;
    });
  }

  /* ---------------- transport ---------------- */
  function post(body, ms) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer;
    var timeout = new Promise(function (_, reject) {
      timer = setTimeout(function () { if (ctl) ctl.abort(); reject(err('OFFLINE', 'timeout')); }, ms || TIMEOUT_MS);
    });
    var req = fetch(cfg.execUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },   // simple request: no CORS preflight
      body: JSON.stringify(body),
      redirect: 'follow',
      credentials: 'omit',
      signal: ctl ? ctl.signal : undefined
    }).then(function (res) {
      return res.text().then(function (txt) {
        try { return JSON.parse(txt); } catch (e) { throw err('OFFLINE', 'bad response (' + res.status + ')'); }
      });
    }, function (e) {
      throw err('OFFLINE', (e && e.message) || 'network error');
    });
    return Promise.race([req, timeout]).then(function (r) { clearTimeout(timer); return r; }, function (e) { clearTimeout(timer); throw e; });
  }

  /** One API call with retry for transient errors and a silent token refresh on AUTH. */
  function rpc(op, args, o) {
    o = o || {};
    if (!cfg) return Promise.reject(err('AUTH', 'GDB.init() not called'));
    var attempt = 0, refreshed = false;
    var reqId = o.reqId;                  // same id on every retry of this write: the server replays
    function go() {
      if (!token) return Promise.reject(err('AUTH', 'not signed in'));
      var body = { op: op, args: args, idToken: token };
      if (reqId) body.reqId = reqId;
      return post(body, o.timeoutMs || (op === 'list' ? LIST_TIMEOUT_MS : TIMEOUT_MS)).then(function (r) {
        if (r && r.ok === true) { if (op !== 'whoami' || me) setStatus('ok'); return r.data; }
        var code = (r && r.code) || 'BAD', msg = (r && r.msg) || '';
        if (code === 'BAD' && TRANSIENT.test(msg)) {
          if (attempt < BACKOFF.length) return sleep(BACKOFF[attempt++]).then(go);
          setStatus('offline');
          throw err('OFFLINE', msg);
        }
        if (code === 'AUTH') {
          if (!o.noRefresh && !refreshed) {
            refreshed = true;
            return refresh().then(function (ok) {
              if (ok) return go();
              expired();
              throw err('AUTH', msg);
            });
          }
          throw err('AUTH', msg);
        }
        if (code === 'FORBIDDEN' && /allowlist/.test(msg) && op !== 'whoami') { denied(); }
        throw err(code, msg, r && r.data);
      }, function (e) {
        if (e.code === 'OFFLINE') setStatus('offline');
        throw e;
      });
    }
    return go();
  }

  /**
   * A write. Carries a reqId so a retry never writes twice: the same id is used for
   * this call's own retries. For add/counterNext/defectAdd/defectEdit/defectAct only (not idempotent by nature; the
   * defect edit/act args include the base rev, so a replay can never stand in for a later value), an
   * identical re-send after this write ended OFFLINE (it may still have committed)
   * within IDEM_MS reuses it too. set/update/del always get a fresh reqId per call:
   * they are idempotent, and replaying an old result would hide a newer value
   * (set X=1 timed out, set X=2, set X=1 must leave 1).
   */
  var DEFECT_OPS = ['defectAdd', 'defectEdit', 'defectAct'];   // retried like add: edit/act carry rev, so a replay can't hide a newer value
  function write(op, args, tab, timeoutMs) {
    var key = null;
    if (op === 'add' || op === 'counterNext' || DEFECT_OPS.indexOf(op) >= 0) { try { key = JSON.stringify([op, args]); } catch (e) { key = null; } }
    else if (op === 'fileUpload') key = uploadKey(args);
    var now = Date.now(), prev = key && failedWrites[key];
    Object.keys(failedWrites).forEach(function (k) { if (now - failedWrites[k].at > IDEM_MS) delete failedWrites[k]; });
    var reqId = prev && now - prev.at <= IDEM_MS ? prev.reqId : newReqId();
    var ep = epoch;
    return rpc(op, args, { reqId: reqId, timeoutMs: timeoutMs }).then(function (d) {
      if (key) delete failedWrites[key];
      if (tab && ep === epoch) writeGen[tab] = (writeGen[tab] || 0) + 1;
      pollSoon();
      return d;
    }, function (e) {
      if (key) {
        if (e.code === 'OFFLINE') failedWrites[key] = { reqId: reqId, at: prev ? prev.at : now };
        else delete failedWrites[key];
      }
      throw e;
    });
  }

  /** Retry key for an upload: kind, mime, meta and a hash of the payload (not the 5 MB string itself). */
  function uploadKey(a) {
    var b = String(a[2] || ''), h = 5381;
    for (var i = 0; i < b.length; i++) h = ((h * 33) ^ b.charCodeAt(i)) | 0;
    return JSON.stringify(['fileUpload', a[0], a[1], a[3], b.length, h]);
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { var u = String(fr.result); resolve(u.slice(u.indexOf(',') + 1)); };
      fr.onerror = function () { reject(err('BAD', 'cannot read file')); };
      fr.readAsDataURL(blob);
    });
  }

  function base64ToBlob(b64, mime) {
    var bin = atob(b64), a = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i);
    return new Blob([a], { type: mime });
  }

  var filesApi = {
    upload: function (kind, blob, meta) {
      return blobToBase64(blob).then(function (b64) {
        return write('fileUpload', [kind, blob.type, b64, meta || {}], null, FILE_TIMEOUT_MS);
      }).then(function (d) { return { id: d.id }; });
    },
    get: function (id) {
      return rpc('fileGet', [id], { timeoutMs: FILE_TIMEOUT_MS }).then(function (d) { return base64ToBlob(d.base64, d.mime); });
    },
    del: function (id) { return write('fileDel', [id], null, TIMEOUT_MS).then(function () {}); }
  };

  /* ---------------- polling ---------------- */
  function startPolling() {
    if (pollTimer) return;
    var ms = (cfg && cfg.pollMs) || 20000;
    pollTimer = setInterval(function () { pollSoon(); }, ms);
  }

  function pollSoon() {
    if (document.hidden) return Promise.resolve();       // visibilitychange catches up
    if (polling) { pollAgain = true; return polling; }
    polling = pollOnce().then(function () {
      polling = null;
      if (pollAgain) { pollAgain = false; return pollSoon(); }
    }, function () { polling = null; pollAgain = false; });
    return polling;
  }

  function pollOnce() {
    var tabs = Object.keys(subs).filter(function (t) { return subs[t].length; });
    if (!tabs.length || !token || !me) return Promise.resolve();
    var ep = epoch;
    return rpc('versions', []).then(function (vers) {
      if (ep !== epoch) return;
      var todo = tabs.filter(function (t) { return !cache[t] || cache[t].ver !== (vers[t] || 0); });
      return Promise.all(todo.map(function (t) {
        var ver = vers[t] || 0, gen = writeGen[t] || 0;
        return rpc('list', [t]).then(function (docs) {
          if (ep !== epoch) return;                          // signed out / other account meanwhile
          // one of our writes to t resolved while this list was in flight: the list may
          // predate it. Don't fire stale data; the write's pollSoon() lists again.
          if ((writeGen[t] || 0) !== gen) { pollAgain = true; return; }
          docs = Array.isArray(docs) ? docs : [];
          learnNames(docs);
          cache[t] = { ver: ver, docs: docs };
          fire(t);
        }, function (e) {
          if (ep === epoch && e.code !== 'OFFLINE' && e.code !== 'AUTH') (subs[t] || []).forEach(function (s) { if (s.err) try { s.err(e); } catch (x) {} });
        });
      }));
    }, function () { /* status already set; next round tries again */ });
  }

  function snapOf(t) {
    var docs = (cache[t] && cache[t].docs) || [];
    return {
      docs: docs.map(function (d) {
        var body = {};
        Object.keys(d).forEach(function (k) { if (k !== 'id') body[k] = d[k]; });
        return { id: d.id, data: function () { return clone(body); } };
      })
    };
  }

  function fire(t) {
    (subs[t] || []).slice().forEach(function (s) { deliverTo(s, t); });
  }
  function deliverTo(s, t) {
    try { s.cb(snapOf(t)); } catch (e) { setTimeout(function () { throw e; }); }
  }

  /* ---------------- db ---------------- */
  function docRef(name, id) {
    var t = tabOf(name);
    return {
      id: id,
      get: function () {
        return rpc('get', [t, id]).then(function (d) {
          var body;
          if (d) { body = {}; Object.keys(d).forEach(function (k) { if (k !== 'id') body[k] = d[k]; }); }
          return { exists: !!d, id: id, data: function () { return clone(body); } };
        });
      },
      set: function (obj) { return write('set', [t, id, obj], t).then(function () {}); },
      update: function (patch, opts) {
        return write('update', opts ? [t, id, patch, opts] : [t, id, patch], t).then(function (d) {
          return d && typeof d === 'object' ? { id: d.id, rev: d.rev } : undefined;   // doclog: {id, rev}
        });
      },
      delete: function (opts) { return write('del', opts ? [t, id, opts] : [t, id], t).then(function () {}); }
    };
  }

  function collection(name) {
    var t = tabOf(name);
    return {
      add: function (obj) { return write('add', [t, obj], t).then(function (id) { return { id: id }; }); },
      doc: function (id) { return docRef(name, id); },
      onSnapshot: function (cb, errCb) {
        var s = { cb: cb, err: errCb };
        (subs[t] = subs[t] || []).push(s);
        if (cache[t]) setTimeout(function () { if ((subs[t] || []).indexOf(s) >= 0) deliverTo(s, t); }, 0);
        pollSoon();
        return function () { subs[t] = (subs[t] || []).filter(function (x) { return x !== s; }); };
      }
    };
  }

  var dbApi = {
    collection: collection,
    doc: function (path) {
      var i = String(path).indexOf('/');
      return docRef(String(path).slice(0, i), String(path).slice(i + 1));
    },
    counterNext: function (key) { return write('counterNext', [key], 'counters'); }
  };

  function lockOp(op, args) {
    return rpc(op, args).then(function (d) {
      if (op !== 'lockBeat') pollSoon();          // others' lock state shows in the doclog list
      return d;
    });
  }
  /* The lock token is kept in sessionStorage ({e: email, t: token}): a reload (or a discarded tab coming back) keeps holding
     its lock; a new tab gets its own. A DUPLICATED tab inherits sessionStorage, so every tab announces its token on the
     BroadcastChannel 'tepuia-lock' and, when another live tab has the same one, the newer tab takes a new token. */
  function ssGet() { try { var v = JSON.parse(sessionStorage.getItem(LOCK_SS) || 'null'); return v && v.t ? v : null; } catch (e) { return null; } }
  function ssSet(t) { try { sessionStorage.setItem(LOCK_SS, JSON.stringify({ e: me ? me.email : '', t: t })); } catch (e) {} }
  function curTok() { return lockToken || (ssGet() || {}).t || null; }
  function lockHello() { var t = curTok(); if (bc && t) { try { bc.postMessage({ k: 'hello', t: t, tab: tabId, born: born }); } catch (e) {} } }
  try {
    bc = new BroadcastChannel('tepuia-lock');
    bc.onmessage = function (ev) {
      var m = ev.data || {}, t = curTok();
      if (!t || m.t !== t || m.tab === tabId) return;
      if (born > m.born || (born === m.born && tabId > m.tab)) { lockToken = newReqId('t'); ssSet(lockToken); lockHello(); }
      else if (m.k === 'hello') { try { bc.postMessage({ k: 'mine', t: t, tab: tabId, born: born }); } catch (e) {} }
    };
  } catch (e) { bc = null; }
  lockHello();
  function myLockToken() {
    if (!lockToken) { var v = ssGet(); lockToken = (v && v.e && me && v.e === me.email && v.t) || newReqId('t'); ssSet(lockToken); lockHello(); }
    return lockToken;
  }

  var lockApiObj = {
    supported: function () { return !!(me && lockApi); },
    token: myLockToken,
    newToken: function () { lockToken = newReqId('t'); ssSet(lockToken); lockHello(); return lockToken; },
    take: function (id, tok) { return lockOp('lockTake', [id, tok || myLockToken()]); },
    beat: function (id, tok) { return lockOp('lockBeat', [id, tok || myLockToken()]); },
    release: function (id, tok) { return lockOp('lockRelease', [id, tok || myLockToken()]); },
    clear: function (id) { return lockOp('lockClear', [id]); }
  };

  var DEFECTS = 'x_defects';
  var defectsApi = {
    supported: function () { return !!(me && defectApi); },
    add: function (row) { return write('defectAdd', [row], DEFECTS); },
    edit: function (id, patch, rev) { return write('defectEdit', [id, patch, rev], DEFECTS); },
    act: function (id, act, data, rev) { return write('defectAct', [id, act, data || {}, rev], DEFECTS); }
  };

  var userApi = {
    id: function () { return Promise.resolve(me ? me.email : null); },
    can: function (cap) {
      if (!me) return Promise.resolve(false);
      if (cap === 'admin') return Promise.resolve(!!me.admin);
      return Promise.resolve(true);         // in the allowlist = may read and write
    },
    profiles: function (ids) {
      var out = {};
      (ids || []).forEach(function (id) { out[id] = { name: names[String(id).toLowerCase()] || '' }; });
      return Promise.resolve(out);
    }
  };

  /* ---------------- public ---------------- */
  window.GDB = {
    init: function (o) {
      o = o || {};
      if (!o.execUrl || !o.clientId) return Promise.reject(err('BAD', 'execUrl and clientId are required'));
      cfg = { execUrl: String(o.execUrl), clientId: String(o.clientId), pollMs: Number(o.pollMs) || 20000 };
      if (!gisReady) {
        gisReady = loadGis().then(function () {
          window.google.accounts.id.initialize({
            client_id: cfg.clientId,
            callback: onCredential,
            auto_select: true,
            cancel_on_tap_outside: false,
            itp_support: true,             // One Tap on Safari / Firefox (ITP / ETP browsers)
            use_fedcm_for_prompt: true     // Chrome: FedCM One Tap (Google's default now)
          });
        });
        gisReady.catch(function () { gisReady = null; });
        document.addEventListener('visibilitychange', function () {
          if (document.visibilityState === 'visible') pollSoon();
        });
      }
      return gisReady;
    },
    signIn: function () {
      if (!gisReady) return Promise.reject(err('AUTH', 'GDB.init() not called'));
      // a token not checked yet (e.g. the first check failed offline) is tried again before asking Google
      var kept = token ? (!me && tokenExp - Date.now() > KEEP_MIN_MS ? { t: token, exp: tokenExp } : null) : keptToken();
      if (kept) {                          // signed in on another page of the app: no Google prompt
        token = kept.t; tokenExp = jwtExp(kept.t) || Number(kept.exp); scheduleRefresh();
        return afterSignIn().catch(function (e) {
          if (e && e.code === 'AUTH') return GDB.signIn();   // rejected (afterSignIn forgot it): ask Google
          throw e;
        });
      }
      return gisReady.then(requestToken).then(function (t) {
        if (!t) throw err('NO_PROMPT', 'Google prompt not shown — use GDB.renderButton');
        return afterSignIn();
      });
    },
    renderButton: function (el, opts) {
      if (!gisReady || !el) return Promise.resolve();
      return gisReady.then(function () {
        window.google.accounts.id.renderButton(el, Object.assign({ type: 'standard', theme: 'outline', size: 'large', text: 'signin_with', locale: 'th' }, opts || {}));
      });
    },
    signOut: function () {
      try { localStorage.removeItem(keepKey()); } catch (e) {}
      legacy = { usersName: '', oldNames: [] };
      dropUserData();
      dataOwner = null;
      token = null; me = null; tokenExp = 0;
      clearTimeout(refreshTimer);
      try { window.google.accounts.id.disableAutoSelect(); } catch (e) {}
      setStatus('auth');
    },
    hasKept: function (clientId) {
      try {
        var v = JSON.parse(localStorage.getItem('gdb-auth:' + clientId) || 'null');
        return !!(v && v.t && Number(v.exp) - Date.now() > KEEP_MIN_MS);
      } catch (e) { return false; }
    },
    onAuth: function (cb) { if (typeof cb === 'function') authCbs.push(cb); },
    onStatus: function (cb) { if (typeof cb === 'function') statusCbs.push(cb); },
    status: function () { return state; },
    retry: function () {
      if (!token || !me) return Promise.resolve(state);
      var subscribed = Object.keys(subs).some(function (t) { return subs[t].length; });
      var p = subscribed ? pollSoon() : rpc('versions', []);   // a poll round already calls versions
      return Promise.resolve(p).then(function () {}, function () {}).then(function () { return state; });
    },
    whoami: function () {
      if (!token) return Promise.resolve(null);
      return rpc('whoami', []).then(function (who) {
        me = { email: who.email, name: who.name, admin: !!who.admin };
        legacy = legacyOf(who);
        lockApi = !!who.lockApi;
        defectApi = !!who.defectApi;
        return clone(me);
      });
    },
    legacyNames: function () { return me ? clone(legacy) : { usersName: '', oldNames: [] }; },
    call: function (op, args, o) { return rpc(String(op), args || [], { timeoutMs: o && o.timeoutMs }); },
    files: filesApi,
    lock: lockApiObj,
    defects: defectsApi,
    user: function () { return userApi; },
    db: function () { return dbApi; }
  };
})();
