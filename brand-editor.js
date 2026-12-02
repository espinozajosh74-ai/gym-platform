/* Shared branding editor used by the setup wizard and the Branding page.
   BrandEditor.mount(el, config, {onSaved, saveLabel}) renders the form + live app-icon preview. */
(function () {
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function api(u, b) { return fetch(u, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'Something went wrong. Please try again.'); return d; }); }); }
  function hex(v, d) { return /^#[0-9a-fA-F]{6}$/.test(v || '') ? v : d; }

  // Draw a square app icon: dark background, logo centered (or the first letter if no logo).
  function drawIcon(size, o) {
    var c = document.createElement('canvas'); c.width = c.height = size; var g = c.getContext('2d');
    g.fillStyle = o.bg; g.fillRect(0, 0, size, size);
    if (o.img) {
      var pad = size * 0.16, box = size - pad * 2, r = Math.min(box / o.img.width, box / o.img.height), w = o.img.width * r, h = o.img.height * r;
      g.drawImage(o.img, (size - w) / 2, (size - h) / 2, w, h);
    } else {
      var letter = (o.letter || 'A').trim().charAt(0).toUpperCase() || 'A';
      g.fillStyle = o.color; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.font = '800 ' + Math.round(size * 0.58) + 'px Inter, -apple-system, Helvetica, Arial, sans-serif';
      g.fillText(letter, size / 2, size / 2 + size * 0.03);
    }
    return c;
  }

  function mount(el, cfg, opts) {
    opts = opts || {};
    var b = cfg.business || {}, img = null, logoChanged = false, hasSavedLogo = !!(b.logoUrl && b.logoUrl.indexOf('/api/brand/icon/') === 0);
    el.innerHTML =
      '<div style="display:flex;gap:18px;flex-wrap:wrap;align-items:flex-start">' +
      '<div style="flex:1;min-width:240px">' +
      '<label>Gym name</label><input id="be_name" value="' + esc(b.name) + '" maxlength="60">' +
      '<label>App name (shown under the icon, 12 characters max)</label><input id="be_short" value="' + esc(b.shortName) + '" maxlength="12">' +
      '<label>Logo (square or wide PNG, JPG or SVG)</label><input id="be_logo" type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp">' +
      '<div class="hint" id="be_logohint">' + (hasSavedLogo ? 'Your saved logo is in use. Choose a file to replace it.' : 'No logo? Skip this and we\'ll make an icon from your first letter.') + '</div>' +
      '<div style="display:flex;gap:12px"><div style="flex:1"><label>Brand color</label><input id="be_col" type="color" value="' + hex(b.brandColor, '#C6A15B') + '" style="height:44px;padding:4px"></div>' +
      '<div style="flex:1"><label>Background color</label><input id="be_bg" type="color" value="' + hex(b.accentColor, '#0B0E14') + '" style="height:44px;padding:4px"></div></div>' +
      '<div style="display:flex;gap:12px"><div style="flex:1"><label>Look</label><select id="be_theme"><option value="dark">Dark</option><option value="light">Light</option></select></div>' +
      '<div style="flex:1"><label>Font</label><select id="be_font"><option value="inter">Modern (Inter)</option><option value="serif">Classic (serif)</option><option value="rounded">Friendly (rounded)</option></select></div></div>' +
      '<label>Home page headline</label><input id="be_hh" maxlength="120" placeholder="Leave blank to use your gym name" value="' + esc(b.homeHeadline) + '">' +
      '<label>Home page subtitle</label><input id="be_hs" maxlength="240" placeholder="Book sessions, buy packages and manage your membership online." value="' + esc(b.homeSub) + '">' +
      (cfg.poweredByAvailable ? '<label style="text-transform:none;display:flex;gap:8px;align-items:center"><input type="checkbox" id="be_pw" style="width:auto"' + (b.showPoweredBy ? ' checked' : '') + '> Show a small "powered by" credit in the footer</label>' : '') +
      '<label>Support email</label><input id="be_em" type="email" value="' + esc(b.supportEmail) + '">' +
      '<label>Phone (optional)</label><input id="be_ph" value="' + esc(b.phone) + '">' +
      '</div>' +
      '<div style="text-align:center;min-width:170px"><div class="hint" style="margin:14px 0 8px">How it looks on a phone</div>' +
      '<canvas id="be_prev" width="120" height="120" style="width:96px;height:96px;border-radius:22px;box-shadow:0 6px 20px rgba(0,0,0,.45)"></canvas>' +
      '<div id="be_pname" style="font-size:12px;margin-top:6px;color:#F5F6F8"></div></div></div>' +
      '<button class="btn" id="be_save">' + esc(opts.saveLabel || 'Save branding') + '</button><div class="msg" id="be_m"></div>';
    var $ = function (i) { return el.querySelector('#' + i); };
    function msg(t, k) { var m = $('be_m'); m.className = 'msg ' + (k || 'err'); m.textContent = t; m.style.display = t ? 'block' : 'none'; }
    function state() { return { bg: hex($('be_bg').value, '#0B0E14'), color: hex($('be_col').value, '#C6A15B'), letter: $('be_short').value || $('be_name').value, img: img }; }
    function preview() {
      var p = $('be_prev'), g = p.getContext('2d'); g.clearRect(0, 0, 120, 120);
      if (!img && hasSavedLogo && !logoChanged) { var im = new Image(); im.onload = function () { g.drawImage(im, 0, 0, 120, 120); }; im.src = b.logoUrl; }
      else g.drawImage(drawIcon(120, state()), 0, 0);
      $('be_pname').textContent = ($('be_short').value || $('be_name').value || '').slice(0, 12);
    }
    ['be_name', 'be_short', 'be_col', 'be_bg'].forEach(function (i) { $(i).addEventListener('input', function () { if (i !== 'be_col' && i !== 'be_bg' && hasSavedLogo && !logoChanged) { /* keep saved logo */ } else if (!img) { logoChanged = logoChanged || false; } preview(); }); });
    $('be_name').addEventListener('input', function () { var s = $('be_short'); if (!s.dataset.touched) s.value = $('be_name').value.slice(0, 12); preview(); });
    $('be_short').addEventListener('input', function () { this.dataset.touched = '1'; });
    $('be_logo').addEventListener('change', function () {
      var f = this.files && this.files[0]; if (!f) return;
      if (f.size > 4 * 1024 * 1024) { msg('That file is too large. Use one under 4 MB.'); return; }
      var rd = new FileReader();
      rd.onload = function () { var im = new Image(); im.onload = function () { img = im; logoChanged = true; msg(''); $('be_logohint').textContent = 'Logo loaded.'; preview(); }; im.onerror = function () { msg('We couldn\'t read that image. Try a PNG or JPG.'); }; im.src = rd.result; };
      rd.readAsDataURL(f);
    });
    $('be_theme').value = b.theme || 'dark'; $('be_font').value = b.font || 'inter';
    preview();
    $('be_save').onclick = function () {
      var btn = this, name = $('be_name').value.trim(); if (!name) { msg('Enter your gym name.'); return; }
      btn.disabled = true; msg('Saving...', 'ok');
      var chain = Promise.resolve();
      if (logoChanged || !hasSavedLogo) {
        var st = state(), icons = {};
        [180, 192, 512].forEach(function (s) { icons[s] = drawIcon(s, st).toDataURL('image/png'); });
        chain = api('/api/brand/upload', { icons: icons });
      }
      chain.then(function () {
        return api('/api/admin/config', { action: 'save', patch: { business: { name: name, shortName: $('be_short').value.trim() || name.slice(0, 12), brandColor: $('be_col').value, accentColor: $('be_bg').value, theme: $('be_theme').value, font: $('be_font').value, homeHeadline: $('be_hh').value.trim(), homeSub: $('be_hs').value.trim(), ...($('be_pw') ? { showPoweredBy: $('be_pw').checked } : {}), supportEmail: $('be_em').value.trim(), phone: $('be_ph').value.trim() } } });
      }).then(function (d) {
        if (window.__brandRefresh) window.__brandRefresh();
        msg('Saved.', 'ok'); if (opts.onSaved) opts.onSaved(d.config);
      }).catch(function (e) { msg(e.message); }).then(function () { btn.disabled = false; });
    };
  }
  window.BrandEditor = { mount: mount };
})();
