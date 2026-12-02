/* Apollo Admin UI kit: shared look + helpers for the new admin/staff pages.
   Usage in a page:
     <div id="app"></div>
     <script src="admin-ui.js"></script>
     <script>AdminUI.boot({ title:'Reports', perm:'reports' }).then(function(me){ ... });</script>
   - Works for the owner (existing admin login) AND staff (manager / front desk).
   - Redirects to the right login if signed out, shows "no access" if the role lacks `perm`.
   - Includes admin-nav.js (sidebar) automatically. */
(function () {
  var css = [
    ':root{--bg:#0B0E14;--surface:#171B24;--surface-2:#1E2330;--border:#2A3040;--text:#F5F6F8;--muted:#9AA3B2;--gold:#C6A15B;--green:#7BD88F;--red:#F0A0A0;--amber:#F0C674;}',
    '*{box-sizing:border-box;margin:0;padding:0}',
    'body{background:var(--bg);color:var(--text);font-family:Inter,-apple-system,sans-serif;font-size:14px}',
    'a{color:inherit;text-decoration:none}',
    '.ax-wrap{padding:28px 32px 60px;max-width:1400px}',
    '.ax-head{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;margin-bottom:18px}',
    '.ax-wrap h1{font-size:26px;font-weight:800;margin-bottom:6px}',
    '.ax-sub{color:var(--muted);font-size:14px;line-height:1.55;max-width:760px}',
    '.ax-card{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:18px 20px;margin-bottom:16px}',
    '.ax-card h3{font-size:15px;font-weight:700;margin-bottom:10px}',
    '.ax-grid{display:grid;gap:14px;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));margin-bottom:16px}',
    '.ax-stat{background:var(--surface);border:1px solid var(--border);border-radius:14px;padding:16px 18px}',
    '.ax-stat .l{color:var(--muted);font-size:12px;font-weight:700;letter-spacing:.4px;text-transform:uppercase}',
    '.ax-stat .v{font-size:26px;font-weight:800;margin-top:6px}',
    '.ax-stat .n{color:var(--muted);font-size:12px;margin-top:4px}',
    '.ax-btn{display:inline-flex;align-items:center;justify-content:center;padding:10px 18px;border-radius:999px;font-weight:700;font-size:13px;cursor:pointer;border:1px solid var(--gold);background:var(--gold);color:#181103;font-family:inherit}',
    '.ax-btn.ghost{background:transparent;color:var(--text);border-color:var(--border)}',
    '.ax-btn.ghost:hover{border-color:var(--gold)}',
    '.ax-btn.sm{padding:6px 12px;font-size:12px}',
    '.ax-btn.danger{background:transparent;border-color:#B23B3B;color:var(--red)}',
    '.ax-btn:disabled{opacity:.55;cursor:default}',
    '.ax-in,.ax-sel,.ax-ta{width:100%;padding:10px 12px;border-radius:10px;border:1px solid var(--border);background:var(--surface-2);color:var(--text);font:inherit}',
    '.ax-ta{min-height:90px;resize:vertical}',
    '.ax-f{margin-bottom:12px}.ax-f label{display:block;font-size:12px;font-weight:700;color:var(--muted);margin-bottom:5px}',
    '.ax-row{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(180px,1fr))}',
    '.ax-tbl{width:100%;border-collapse:collapse}',
    '.ax-tbl th{text-align:left;color:var(--muted);font-size:11.5px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;padding:8px 10px;border-bottom:1px solid var(--border);white-space:nowrap}',
    '.ax-tbl td{padding:10px;border-bottom:1px solid var(--border);vertical-align:top}',
    '.ax-tbl tr:last-child td{border-bottom:none}',
    '.ax-scroll{overflow-x:auto}',
    '.ax-pill{display:inline-block;font-size:11px;font-weight:800;border-radius:99px;padding:2px 9px;background:var(--surface-2);color:var(--muted)}',
    '.ax-pill.g{background:rgba(123,216,143,.15);color:var(--green)}.ax-pill.r{background:rgba(240,160,160,.15);color:var(--red)}.ax-pill.a{background:rgba(240,198,116,.15);color:var(--amber)}.ax-pill.y{background:rgba(198,161,91,.18);color:var(--gold)}',
    '.ax-tabs{display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid var(--border);margin-bottom:16px}',
    '.ax-tab{background:none;border:none;color:var(--muted);font:inherit;font-weight:700;font-size:13.5px;padding:10px 14px;cursor:pointer;border-bottom:2px solid transparent;margin-bottom:-1px}',
    '.ax-tab.on{color:var(--gold);border-bottom-color:var(--gold)}',
    '.ax-msg{font-size:13px;margin:10px 0;display:none}.ax-msg.ok{color:var(--green)}.ax-msg.err{color:var(--red)}',
    '.ax-empty{color:var(--muted);padding:22px;text-align:center}',
    '.ax-modal{position:fixed;inset:0;background:rgba(0,0,0,.6);display:none;align-items:center;justify-content:center;z-index:200;padding:20px}',
    '.ax-modal.open{display:flex}.ax-modal>div{background:var(--surface);border:1px solid var(--border);border-radius:16px;padding:24px;max-width:560px;width:100%;max-height:90vh;overflow:auto}',
    '.ax-muted{color:var(--muted)}.ax-right{text-align:right}.ax-flex{display:flex;gap:10px;align-items:center;flex-wrap:wrap}',
    '.ax-bar{height:10px;border-radius:99px;background:var(--surface-2);overflow:hidden}.ax-bar>i{display:block;height:100%;background:var(--gold)}',
    '@media(max-width:900px){.ax-wrap{padding:70px 16px 40px}.ax-wrap h1{font-size:22px}}'
  ].join('\n');

  var AX = window.AdminUI = {};
  AX.esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
  AX.money = function (c) { return (c < 0 ? '-' : '') + '$' + (Math.abs(c || 0) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); };
  AX.date = function (ms, opts) { return ms ? new Date(ms).toLocaleString('en-US', opts || { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : ''; };
  AX.api = function (url, body, method) {
    var o = { method: method || (body ? 'POST' : 'GET'), headers: {} };
    if (body) { o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(url, o).then(function (r) {
      return r.text().then(function (t) {
        var d = {}; try { d = t ? JSON.parse(t) : {}; } catch (e) { d = { error: t.slice(0, 200) }; }
        if (!r.ok) { var e = new Error(d.error || ('Request failed (' + r.status + ')')); e.status = r.status; e.data = d; throw e; }
        return d;
      });
    });
  };
  AX.msg = function (el, text, kind) { el = typeof el === 'string' ? document.getElementById(el) : el; if (!el) return; el.className = 'ax-msg ' + (kind || 'ok'); el.textContent = text; el.style.display = text ? 'block' : 'none'; };
  AX.csv = function (rows, filename) {
    var out = rows.map(function (r) { return r.map(function (v) { v = v == null ? '' : String(v); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(','); }).join('\n');
    var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([out], { type: 'text/csv' })); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
  };
  AX.modal = function (id) { var m = document.getElementById(id); return { open: function () { m.classList.add('open'); }, close: function () { m.classList.remove('open'); } }; };

  AX.boot = function (opts) {
    opts = opts || {};
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    document.title = (opts.title || 'Admin') + ' — Apollo Admin';
    var app = document.getElementById('app');
    if (app && !app.classList.contains('ax-wrap')) app.classList.add('ax-wrap');
    return fetch('/api/team/me').then(function (r) {
      if (r.status === 401) { location.href = (document.referrer && /staff/.test(document.referrer)) ? 'staff-login.html' : 'admin-login.html'; return new Promise(function () {}); }
      return r.json();
    }).then(function (me) {
      AX.me = me;
      if (opts.perm && me.permissions.indexOf(opts.perm) === -1) {
        app.innerHTML = '<h1>No access</h1><p class="ax-sub">Your role (' + AX.esc(me.role.replace('_', ' ')) + ') does not include this area. Ask the owner if you need it.</p>';
        return new Promise(function () {});
      }
      var s = document.createElement('script'); s.src = 'admin-nav.js'; document.body.appendChild(s);
      return me;
    });
  };
})();
