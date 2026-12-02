/* "Send emails from your own address" step. EmailDomainEditor.mount(el, {onVerified, onSkip}) */
(function () {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function api(b) { return fetch('/api/email/domain', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'Something went wrong.'); return d; }); }); }
  function mount(el, opts) {
    opts = opts || {};
    var box = 'background:var(--surface-2,#1E2330);border:1px solid var(--border,#2A3040);border-radius:10px;padding:12px 14px;margin-top:10px;font-size:14px';
    el.innerHTML = '<p class="hint">Until you do this, email can only reach <b>you</b>. Your clients will not receive receipts, reminders or password resets. It is free and takes about 10 minutes.</p>' +
      '<div style="' + box + '"><b>Step 1.</b> Enter the domain you own (the part after the @ in your email).' +
      '<label>Your domain</label><input id="ed_dom" placeholder="yourgym.com" autocomplete="off"><label>Send from</label><input id="ed_loc" value="hello" style="max-width:160px"> <span class="hint">@ your domain</span><br>' +
      '<button class="btn" id="ed_go">Get my DNS records</button></div>' +
      '<div id="ed_rec"></div><div class="msg" id="ed_m"></div>' +
      (opts.onSkip ? '<button class="btn ghost" id="ed_skip">Skip for now</button>' : '');
    var $ = function (i) { return el.querySelector('#' + i); };
    function msg(t, k) { var m = $('ed_m'); m.className = 'msg ' + (k || 'err'); m.textContent = t; m.style.display = t ? 'block' : 'none'; }
    function records(d) {
      var rows = d.records.map(function (r) { return '<tr><td>' + esc(r.type) + '</td><td style="word-break:break-all">' + esc(r.name) + '</td><td style="word-break:break-all">' + esc(r.value) + (r.priority != null ? ' <span class="hint">(priority ' + esc(r.priority) + ')</span>' : '') + '</td><td>' + esc(r.status || '') + '</td></tr>'; }).join('');
      $('ed_rec').innerHTML = '<div style="' + box + '"><b>Step 2.</b> Add these records where you manage your domain (Squarespace, GoDaddy, Namecheap, Cloudflare...). In your DNS settings, choose Add record and copy each row exactly.' +
        '<table style="width:100%;border-collapse:collapse;font-size:12.5px;margin-top:8px"><tr style="text-align:left;color:var(--muted,#9AA3B2)"><th>Type</th><th>Name</th><th>Value</th><th>Status</th></tr>' + rows + '</table>' +
        '<p class="hint" style="margin-top:8px"><b>Step 3.</b> Wait a few minutes, then press Check. When all rows say verified, you are done.</p><button class="btn" id="ed_chk">Check</button></div>';
      $('ed_chk').onclick = function () { var b = this; b.disabled = true; msg('Checking...', 'ok'); api({ action: 'check' }).then(function (r) { if (r.domain) records(r.domain); msg(r.message || '', r.verified ? 'ok' : 'err'); if (r.verified && opts.onVerified) opts.onVerified(r); }).catch(function (e) { msg(e.message); }).then(function () { b.disabled = false; }); };
    }
    $('ed_go').onclick = function () { var b = this; b.disabled = true; msg('Setting up...', 'ok'); api({ action: 'start', domain: $('ed_dom').value, localPart: $('ed_loc').value }).then(function (r) { if (!r.ok) { msg(r.message); return; } msg('Now add the records below.', 'ok'); records(r.domain); }).catch(function (e) { msg(e.message); }).then(function () { b.disabled = false; }); };
    if ($('ed_skip')) $('ed_skip').onclick = opts.onSkip;
    api({ action: 'status' }).then(function (r) { if (r && r.domain) { records(r.domain); if (r.verified) msg(r.message, 'ok'); } }).catch(function () {});
  }
  window.EmailDomainEditor = { mount: mount };
})();
