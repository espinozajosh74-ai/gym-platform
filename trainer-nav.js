/* Apollo Gym trainer portal: collapses the left navigation behind a hamburger button.
   Included on the trainer pages that use the .app / .sidebar layout. */
(function () {
  var sb = document.querySelector('.sidebar');
  if (!sb) return;

  var css = [
    '.app{grid-template-columns:1fr !important;}',
    '.sidebar{display:flex !important; position:fixed; top:0; left:0; bottom:0; width:260px; max-width:82vw; z-index:1001; transform:translateX(-100%); transition:transform .25s ease; overflow-y:auto; visibility:hidden;}',
    'body.nav-open .sidebar{transform:translateX(0); visibility:visible; box-shadow:8px 0 32px rgba(0,0,0,.5);}',
    '.nav-backdrop{position:fixed; top:0; right:0; bottom:0; left:0; background:rgba(0,0,0,.55); z-index:1000; opacity:0; pointer-events:none; transition:opacity .25s ease;}',
    'body.nav-open .nav-backdrop{opacity:1; pointer-events:auto;}',
    '.nav-toggle{position:fixed; top:14px; left:14px; z-index:1002; width:44px; height:44px; border-radius:12px; border:1px solid #2A3040; background:#171B24; cursor:pointer; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:5px; padding:0;}',
    '.nav-toggle span{display:block; width:20px; height:2px; background:#F5F6F8; border-radius:2px; transition:transform .2s ease, opacity .2s ease;}',
    'body.nav-open .nav-toggle span:nth-child(1){transform:translateY(7px) rotate(45deg);}',
    'body.nav-open .nav-toggle span:nth-child(2){opacity:0;}',
    'body.nav-open .nav-toggle span:nth-child(3){transform:translateY(-7px) rotate(-45deg);}',
    '.main{padding-top:76px !important;}'
  ].join('\n');

  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  var btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'nav-toggle';
  btn.setAttribute('aria-label', 'Open menu');
  btn.setAttribute('aria-expanded', 'false');
  btn.innerHTML = '<span></span><span></span><span></span>';

  var backdrop = document.createElement('div');
  backdrop.className = 'nav-backdrop';

  document.body.appendChild(backdrop);
  document.body.appendChild(btn);

  function setOpen(open) {
    document.body.classList.toggle('nav-open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  }

  btn.addEventListener('click', function () { setOpen(!document.body.classList.contains('nav-open')); });
  backdrop.addEventListener('click', function () { setOpen(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') setOpen(false); });
  sb.addEventListener('click', function (e) {
    if (e.target.closest && e.target.closest('a')) setOpen(false);
  });

  // ---- Change Password (menu item + dialog) ----
  var pwCss = [
    '.pw-overlay{position:fixed; top:0; right:0; bottom:0; left:0; background:rgba(0,0,0,.6); z-index:2000; display:none; align-items:center; justify-content:center; padding:20px;}',
    '.pw-overlay.open{display:flex;}',
    '.pw-box{background:#171B24; border:1px solid #2A3040; border-radius:16px; padding:26px; width:100%; max-width:400px; color:#F5F6F8; font-family:Inter,-apple-system,sans-serif;}',
    '.pw-box h3{font-size:18px; font-weight:800; margin-bottom:6px;}',
    '.pw-box p.pw-sub{color:#9AA3B2; font-size:13px; line-height:1.5; margin-bottom:16px;}',
    '.pw-box label{display:block; font-size:12px; font-weight:700; color:#9AA3B2; margin:12px 0 6px; text-transform:uppercase; letter-spacing:.5px;}',
    '.pw-box input{width:100%; background:#1E2330; border:1px solid #2A3040; border-radius:10px; padding:12px 14px; color:#F5F6F8; font-size:14px;}',
    '.pw-msg{font-size:13px; margin-top:12px; display:none;}',
    '.pw-row{display:flex; gap:10px; margin-top:18px;}',
    '.pw-row button{flex:1; padding:12px 16px; border-radius:999px; font-weight:700; font-size:13.5px; cursor:pointer; border:1px solid #2A3040; background:transparent; color:#F5F6F8;}',
    '.pw-row button.pw-save{background:#C6A15B; color:#181103; border-color:#C6A15B;}',
    '.pw-row button:disabled{opacity:.6; cursor:default;}'
  ].join('\n');
  var pwStyle = document.createElement('style');
  pwStyle.textContent = pwCss;
  document.head.appendChild(pwStyle);

  var overlay = document.createElement('div');
  overlay.className = 'pw-overlay';
  overlay.innerHTML =
    '<form class="pw-box" id="pwForm" autocomplete="off">' +
    '<h3>Change password</h3>' +
    '<p class="pw-sub">Enter your current password, then choose a new one (at least 8 characters).</p>' +
    '<label for="pwCurrent">Current password</label><input type="password" id="pwCurrent" autocomplete="current-password" required>' +
    '<label for="pwNew">New password</label><input type="password" id="pwNew" autocomplete="new-password" required minlength="8">' +
    '<label for="pwConfirm">Confirm new password</label><input type="password" id="pwConfirm" autocomplete="new-password" required minlength="8">' +
    '<p class="pw-msg" id="pwMsg"></p>' +
    '<div class="pw-row"><button type="button" id="pwCancel">Cancel</button><button type="submit" class="pw-save" id="pwSave">Save password</button></div>' +
    '</form>';
  document.body.appendChild(overlay);

  var pwMsg = overlay.querySelector('#pwMsg');
  function pwShow(text, ok) {
    pwMsg.style.color = ok ? '#5FCF9C' : '#F0A0A0';
    pwMsg.textContent = text;
    pwMsg.style.display = 'block';
  }
  function pwOpen(open) {
    overlay.classList.toggle('open', open);
    if (open) {
      overlay.querySelector('#pwForm').reset();
      pwMsg.style.display = 'none';
      setOpen(false);
      setTimeout(function () { overlay.querySelector('#pwCurrent').focus(); }, 50);
    }
  }

  var nav = sb.querySelector('nav');
  // ---- Old placeholder "Profile" link (href="#", went nowhere). My Apollo Page + Change Password replace it. ----
  if (nav) {
    Array.prototype.slice.call(nav.querySelectorAll('a[href="#"]')).forEach(function (a) {
      if (!a.id && /Profile/.test(a.textContent)) a.parentNode.removeChild(a);
    });
  }
  // ---- Availability tab (self-booking hours). ----
  if (nav && !nav.querySelector('a[href^="trainer-availability.html"]')) {
    var av = document.createElement('a');
    av.href = 'trainer-availability.html';
    av.innerHTML = '&#128197; My Availability';
    var lo0 = nav.querySelector('#logoutLink');
    if (lo0) nav.insertBefore(av, lo0); else nav.appendChild(av);
  }
  // ---- Referrals tab (every trainer page). trainer-referrals.html has its own link. ----
  if (nav && !nav.querySelector('a[href^="trainer-referrals.html"]')) {
    var ref = document.createElement('a');
    ref.href = 'trainer-referrals.html';
    ref.innerHTML = '&#129309; Referrals';
    var before = nav.querySelector('#logoutLink');
    if (before) nav.insertBefore(ref, before); else nav.appendChild(ref);
  }
  // ---- My Apollo Page tab (every trainer page). trainer-profile.html has its own link. ----
  if (nav && !nav.querySelector('a[href^="trainer-profile.html"]')) {
    var pg = document.createElement('a');
    pg.href = 'trainer-profile.html';
    pg.innerHTML = '&#127760; My Apollo Page';
    var refLink = nav.querySelector('a[href^="trainer-referrals.html"]');
    var lo = nav.querySelector('#logoutLink');
    if (refLink) nav.insertBefore(pg, refLink); else if (lo) nav.insertBefore(pg, lo); else nav.appendChild(pg);
  }
  if (nav) {
    var link = document.createElement('a');
    link.href = '#';
    link.id = 'changePasswordLink';
    link.innerHTML = '&#128273; Change Password';
    var logout = nav.querySelector('#logoutLink');
    if (logout) nav.insertBefore(link, logout); else nav.appendChild(link);
    link.addEventListener('click', function (e) { e.preventDefault(); pwOpen(true); });
  }

  overlay.querySelector('#pwCancel').addEventListener('click', function () { pwOpen(false); });
  overlay.addEventListener('click', function (e) { if (e.target === overlay) pwOpen(false); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') pwOpen(false); });

  overlay.querySelector('#pwForm').addEventListener('submit', function (e) {
    e.preventDefault();
    var cur = overlay.querySelector('#pwCurrent').value;
    var nw = overlay.querySelector('#pwNew').value;
    var cf = overlay.querySelector('#pwConfirm').value;
    pwMsg.style.display = 'none';
    if (nw.length < 8) { pwShow('Your new password must be at least 8 characters.', false); return; }
    if (nw !== cf) { pwShow('The new passwords do not match.', false); return; }
    var save = overlay.querySelector('#pwSave');
    save.disabled = true;
    save.textContent = 'Saving…';
    fetch('/api/trainers/change-password', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ currentPassword: cur, newPassword: nw })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) { pwShow(res.d.error || 'Could not change your password.', false); }
        else {
          pwShow('Password updated.', true);
          setTimeout(function () { pwOpen(false); }, 1400);
        }
      })
      .catch(function () { pwShow('Something went wrong. Please try again.', false); })
      .then(function () { save.disabled = false; save.textContent = 'Save password'; });
  });
})();
