/* USERMENU — the signed-in name button + sign-out menu shared by every page (needs gdb.js loaded first).
 *
 *   USERMENU.mount(el, opts) -> {close()}
 *       Renders into el a button with the signed-in name (hidden until someone is signed in); tapping it opens a
 *       menu with the e-mail and `ออกจากระบบ`. Mounting again into a new element (a page that redraws its header)
 *       is fine: elements that left the document are dropped.
 *       opts.beforeSignOut  () => Promise<boolean>   resolve true when nothing is waiting to be sent (work sent);
 *                           false (or a rejection) asks "ยังส่งงานไม่ครบ …" with ออกจากระบบเลย / ยกเลิก.
 *       opts.afterSignOut   () => void   after GDB.signOut(); default: reload the page (the page's own sign-in gate
 *                           then shows and nothing of the previous user stays in memory).
 *   USERMENU.start(cfg)   for a page with no sign-in of its own (the home page): when a sign-in is kept in this
 *                         browser, init GDB and sign in silently so the button can show; never prompts.
 *
 * The button follows GDB: it shows after onAuth('ok') and goes away on 'denied' and on sign-out.
 */
(function (root) {
  'use strict';
  var mounts = [];            // [{el, opts, box, btn, pop}]
  var who = null;             // {email, name, admin} | null
  var hooked = false;
  var seq = 0;                // drops a refresh that was overtaken
  var busy = false;

  var CSS =
    '.um{position:relative;display:inline-block;font-size:13px}' +
    '.um[hidden]{display:none}' +
    '.um-btn{font:inherit;display:inline-flex;align-items:center;gap:6px;min-height:44px;max-width:240px;padding:0 12px;border-radius:10px;' +
    'border:1px solid var(--line,#3C2C1B);background:var(--field,#1d150d);color:var(--ink,#F2E6D8);cursor:pointer;touch-action:manipulation;white-space:nowrap}' +
    '.um-btn span{overflow:hidden;text-overflow:ellipsis}' +
    '.um-btn:focus-visible,.um-item:focus-visible,.um-dlg button:focus-visible{outline:2px solid var(--acc,#E09A4C);outline-offset:2px}' +
    '.um-pop{position:absolute;right:0;top:calc(100% + 6px);z-index:9990;min-width:220px;padding:8px;border-radius:12px;' +
    'background:var(--panel,#241A10);color:var(--ink,#F2E6D8);border:1px solid var(--line,#3C2C1B);box-shadow:0 10px 30px rgba(0,0,0,.4);text-align:left}' +
    '.um-mail{padding:4px 8px 8px;color:var(--mute,#C0A88E);font-size:12px;word-break:break-all}' +
    '.um-item{display:block;width:100%;font:inherit;font-size:15px;min-height:44px;padding:0 12px;border:0;border-radius:8px;background:transparent;' +
    'color:inherit;text-align:left;cursor:pointer;touch-action:manipulation}' +
    '.um-item:hover{background:var(--field,#1d150d)}' +
    '.um-ov{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;background:rgba(0,0,0,.55)}' +
    '.um-dlg{width:min(380px,90vw);padding:22px;border-radius:12px;background:var(--panel,#241A10);color:var(--ink,#F2E6D8);' +
    'border:1px solid var(--line,#3C2C1B);box-shadow:0 10px 40px rgba(0,0,0,.45);font-size:15px;line-height:1.5}' +
    '.um-dlg p{margin:0 0 16px}' +
    '.um-dlg .um-row{display:flex;gap:10px;justify-content:flex-end;flex-wrap:wrap}' +
    '.um-dlg button{font:inherit;font-size:15px;min-height:44px;padding:0 16px;border-radius:10px;border:1px solid var(--line,#3C2C1B);' +
    'background:var(--field,#1d150d);color:inherit;cursor:pointer;touch-action:manipulation}' +
    '.um-dlg button.um-go{background:#8A2F25;border-color:#B3463A;color:#fff;font-weight:700}' +
    '@media print{.um,.um-ov{display:none!important}}';

  function css() {
    if (document.getElementById('um-style')) return;
    var st = document.createElement('style'); st.id = 'um-style'; st.textContent = CSS;
    (document.head || document.documentElement).appendChild(st);
  }

  function label() { return who ? (who.name || who.email) + (who.admin ? ' · ผู้ดูแล' : '') : ''; }

  function closeAll() {
    mounts.forEach(function (m) { if (m.pop) { m.pop.remove(); m.pop = null; m.btn.setAttribute('aria-expanded', 'false'); } });
  }

  function paint() {
    mounts = mounts.filter(function (m) { return document.documentElement.contains(m.el); });
    mounts.forEach(function (m) {
      m.box.hidden = !who;
      m.btn.firstChild.textContent = label();
      if (!who && m.pop) { m.pop.remove(); m.pop = null; }
      if (m.pop) m.pop.querySelector('.um-mail').textContent = who ? who.email : '';
    });
  }

  /** read who is signed in from GDB (no extra request: the sign-in already fetched it) */
  function refresh() {
    var n = ++seq;
    if (!root.GDB) return Promise.resolve();
    var u = root.GDB.user(), email = '', name = '';
    return u.id().then(function (id) {
      email = id || '';
      if (!email) return null;
      return u.profiles([email]).then(function (pr) { name = (pr[email] && pr[email].name) || ''; })
        .then(function () { return u.can('admin'); })
        .then(function (adm) { return { email: email, name: name || email, admin: !!adm }; });
    }).then(function (w) {
      if (n !== seq || !w) return;
      who = w; paint();
    }, function () {});
  }

  function hook() {
    if (hooked || !root.GDB) return;
    hooked = true;
    root.GDB.onAuth(function (ev) {
      if (ev === 'ok') refresh();
      else if (ev === 'denied') { seq++; who = null; paint(); }
    });
  }

  function dialog(text, yes, no, onYes) {
    var ov = document.createElement('div'); ov.className = 'um-ov';
    var d = document.createElement('div'); d.className = 'um-dlg'; d.setAttribute('role', 'alertdialog'); d.setAttribute('aria-modal', 'true');
    var p = document.createElement('p'); p.textContent = text;
    var row = document.createElement('div'); row.className = 'um-row';
    var bn = document.createElement('button'); bn.type = 'button'; bn.textContent = no;
    var by = document.createElement('button'); by.type = 'button'; by.className = 'um-go'; by.textContent = yes;
    row.appendChild(bn); row.appendChild(by); d.appendChild(p); d.appendChild(row); ov.appendChild(d);
    function done() { ov.remove(); document.removeEventListener('keydown', key, true); }
    function key(e) { if (e.key === 'Escape') { e.preventDefault(); done(); } }
    bn.addEventListener('click', done);
    by.addEventListener('click', function () { done(); onYes(); });
    document.addEventListener('keydown', key, true);
    document.body.appendChild(ov);
    bn.focus();
  }

  function doSignOut(opts) {
    try { root.GDB.signOut(); } catch (e) {}
    seq++; who = null; paint();
    if (opts && typeof opts.afterSignOut === 'function') opts.afterSignOut();
    else root.location.reload();
  }

  function signOut(opts) {
    if (busy) return;
    busy = true;
    var ask = (opts && typeof opts.beforeSignOut === 'function') ? opts.beforeSignOut : function () { return true; };
    Promise.resolve().then(ask).then(function (ok) { return ok === true; }, function () { return false; }).then(function (sent) {
      busy = false;
      if (sent) { doSignOut(opts); return; }
      dialog('ยังส่งงานไม่ครบ — ออกจากระบบตอนนี้งานจะค้างในเครื่องนี้', 'ออกจากระบบเลย', 'ยกเลิก', function () { doSignOut(opts); });
    });
  }

  function mount(el, opts) {
    if (!el) return null;
    css(); hook();
    el.textContent = '';
    var box = document.createElement('span'); box.className = 'um'; box.hidden = true;
    var btn = document.createElement('button'); btn.type = 'button'; btn.className = 'um-btn';
    btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-expanded', 'false');
    btn.appendChild(document.createElement('span'));
    btn.appendChild(document.createTextNode('▾'));
    box.appendChild(btn); el.appendChild(box);
    var m = { el: el, opts: opts || {}, box: box, btn: btn, pop: null };
    mounts.push(m);
    function close() { if (m.pop) { m.pop.remove(); m.pop = null; btn.setAttribute('aria-expanded', 'false'); } }
    btn.addEventListener('click', function (e) {
      e.stopPropagation();
      if (m.pop) { close(); return; }
      closeAll();
      var pop = document.createElement('div'); pop.className = 'um-pop'; pop.setAttribute('role', 'menu');
      var mail = document.createElement('div'); mail.className = 'um-mail'; mail.textContent = who ? who.email : '';
      var out = document.createElement('button'); out.type = 'button'; out.className = 'um-item'; out.setAttribute('role', 'menuitem');
      out.textContent = 'ออกจากระบบ';
      out.addEventListener('click', function () { close(); signOut(m.opts); });
      pop.appendChild(mail); pop.appendChild(out); box.appendChild(pop);
      m.pop = pop; btn.setAttribute('aria-expanded', 'true');
      out.focus();
    });
    box.addEventListener('keydown', function (e) { if (e.key === 'Escape' && m.pop) { close(); btn.focus(); } });
    paint(); refresh();
    return { close: close };
  }

  document.addEventListener('click', function (e) {
    if (e.target && e.target.closest && e.target.closest('.um')) return;
    closeAll();
  });

  function start(cfg) {
    if (!root.GDB || !cfg || !cfg.execUrl || !cfg.clientId || !root.GDB.hasKept(cfg.clientId)) return Promise.resolve();
    hook();
    return root.GDB.init({ execUrl: cfg.execUrl, clientId: cfg.clientId, pollMs: cfg.pollMs })
      .then(function () { return root.GDB.signIn(); })
      .then(function () { return refresh(); }, function () {});
  }

  root.USERMENU = { mount: mount, start: start };
})(window);
