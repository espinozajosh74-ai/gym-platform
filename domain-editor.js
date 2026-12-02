/* Custom-domain step, shared by the setup wizard and the Domain page.
   DomainEditor.mount(el, config, {onConnected, skipLabel, onSkip}) */
(function () {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function api(b) { return fetch('/api/domain/check', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.'); return d; }); }); }

  function mount(el, cfg, opts) {
    opts = opts || {};
    var cur = cfg.appDomain || '', host = location.host, onNetlify = /\.netlify\.app$/.test(host);
    var siteName = onNetlify ? host : 'your-site-name.netlify.app';
    var css = 'background:var(--surface-2,#1E2330);border:1px solid var(--border,#2A3040);border-radius:10px;padding:12px 14px;margin-top:10px;font-size:14px';
    el.innerHTML =
      (cur ? '<div class="msg ok" style="display:block;margin-bottom:6px">Connected: <b>' + esc(cur) + '</b></div>' : '') +
      '<p class="hint">Want your app and booking page at your own address, like <b>book.yourgym.com</b>? Three quick steps. It\'s free, and you can skip this and do it later.</p>' +
      '<div style="' + css + '"><b>Step 1. Add the domain in Netlify</b><ol style="margin:6px 0 0 18px"><li>Open <a href="https://app.netlify.com" target="_blank" rel="noopener">app.netlify.com</a> and click your site.</li><li>Go to <b>Domain management</b>, then <b>Add a domain</b>.</li><li>Type the address you want (for example <b>book.yourgym.com</b>) and confirm. Netlify may say DNS isn\'t set up yet. That\'s expected, step 2 fixes it.</li></ol></div>' +
      '<div style="' + css + '"><b>Step 2. Add one DNS record where you bought your domain</b>' +
      '<p style="margin:6px 0 4px">Log in to your domain provider (Squarespace, GoDaddy, Namecheap, Google, Cloudflare...), open the <b>DNS settings</b> and add:</p>' +
      '<table style="width:100%;border-collapse:collapse;font-size:13.5px"><tr style="color:var(--muted,#9AA3B2);text-align:left"><th>Type</th><th>Host / Name</th><th>Value / Points to</th></tr>' +
      '<tr><td><b>CNAME</b></td><td>book <span style="color:var(--muted,#9AA3B2)">(the part before your domain)</span></td><td><b>' + esc(siteName) + '</b></td></tr></table>' +
      '<p style="margin:8px 0 0;color:var(--muted,#9AA3B2);font-size:13px">Tip: a subdomain like <b>book</b> or <b>app</b> is the easiest and keeps your main website exactly as it is. To use a bare domain like yourgym.com instead, add an <b>A record</b> with Host <b>@</b> pointing to <b>75.2.60.5</b>.</p>' +
      '<p style="margin:6px 0 0;color:var(--muted,#9AA3B2);font-size:13px">On Squarespace Domains: Settings, then Domains, your domain, <b>DNS settings</b>, <b>Add record</b>.</p></div>' +
      '<div style="' + css + '"><b>Step 3. Check the connection</b><p style="margin:6px 0 0;color:var(--muted,#9AA3B2);font-size:13px">DNS can take 5 to 60 minutes. Netlify then sets up the secure padlock automatically. Come back and press Check any time.</p>' +
      '<label>Your domain</label><input id="de_dom" placeholder="book.yourgym.com" value="' + esc(cur) + '" autocomplete="off">' +
      '<button class="btn" id="de_chk">Check connection</button>' + (opts.onSkip ? ' <button class="btn ghost" id="de_skip">' + esc(opts.skipLabel || 'Skip for now') + '</button>' : '') +
      (cur ? ' <button class="btn ghost" id="de_clr">Go back to default address</button>' : '') +
      '<div class="msg" id="de_m"></div></div>';
    var $ = function (i) { return el.querySelector('#' + i); };
    function msg(t, k) { var m = $('de_m'); m.className = 'msg ' + (k || 'err'); m.textContent = t; m.style.display = t ? 'block' : 'none'; }
    $('de_chk').onclick = function () {
      var b = this; b.disabled = true; msg('Checking...', 'ok');
      api({ domain: $('de_dom').value }).then(function (d) {
        msg(d.message || (d.ok ? 'Connected.' : 'Not connected yet.'), d.ok ? 'ok' : 'err');
        if (d.ok && opts.onConnected) opts.onConnected(d);
      }).catch(function (e) { msg(e.message); }).then(function () { b.disabled = false; });
    };
    if ($('de_skip')) $('de_skip').onclick = opts.onSkip;
    if ($('de_clr')) $('de_clr').onclick = function () { api({ clear: true }).then(function () { msg('Back to your default address.', 'ok'); setTimeout(function () { location.reload(); }, 800); }).catch(function (e) { msg(e.message); }); };
  }
  window.DomainEditor = { mount: mount };
})();
