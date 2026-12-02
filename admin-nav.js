/* Apollo Admin: shared sidebar navigation.
   Added to every admin page with <script src="admin-nav.js"></script>.
   - Desktop: fixed left sidebar, page content shifts right.
   - Mobile: sidebar slides in from a floating menu button.
   - Inside an iframe (hub pages): no sidebar, and the page's own top bar is hidden. */
(function () {
  if (window.__apolloAdminNav) return;
  window.__apolloAdminNav = true;

  var embedded = false;
  try { embedded = window.top !== window.self; } catch (e) { embedded = true; }

  var css = [];
  if (embedded) {
    css.push('.topbar, a.back, .back { display:none !important; }');
    css.push('.main { padding:18px 20px !important; max-width:none !important; }');
    css.push('body { background:transparent !important; }');
  } else {
    css.push('body.adm-has-nav { padding-left:236px; }');
    css.push('.adm-side { position:fixed; top:0; left:0; bottom:0; width:236px; background:#12161F; border-right:1px solid #2A3040; padding:20px 14px; overflow-y:auto; z-index:80; font-family:Inter,-apple-system,sans-serif; display:flex; flex-direction:column; }');
    css.push('.adm-side .adm-logo { font-weight:800; letter-spacing:3px; font-size:14px; color:#F5F6F8; padding:4px 10px 18px; display:block; }');
    css.push('.adm-side .adm-group { margin-top:14px; }');
    css.push('.adm-side .adm-gh { font-size:10.5px; font-weight:800; letter-spacing:1.2px; text-transform:uppercase; color:#6F7889; padding:0 10px 6px; }');
    css.push('.adm-side a.adm-link { display:flex; align-items:center; gap:8px; padding:8px 10px; border-radius:8px; font-size:13.5px; font-weight:600; color:#9AA3B2; text-decoration:none; }');
    css.push('.adm-side a.adm-link:hover { background:#1E2330; color:#F5F6F8; }');
    css.push('.adm-side a.adm-link.on { background:#1E2330; color:#C6A15B; }');
    css.push('.adm-side .adm-badge { margin-left:auto; min-width:20px; text-align:center; font-size:11px; font-weight:800; color:#111; background:#C6A15B; border-radius:99px; padding:1px 7px; }');
    css.push('.adm-side .adm-badge.red { background:#F0A0A0; }');
    css.push('.adm-side .adm-foot { margin-top:auto; padding:18px 10px 0; font-size:12.5px; color:#9AA3B2; border-top:1px solid #2A3040; }');
    css.push('.adm-side .adm-foot a { color:#C6A15B; font-weight:700; }');
    css.push('.adm-burger { display:none; position:fixed; top:12px; left:12px; z-index:90; width:42px; height:42px; border-radius:10px; border:1px solid #2A3040; background:#171B24; color:#F5F6F8; font-size:20px; cursor:pointer; }');
    css.push('.adm-scrim { display:none; position:fixed; inset:0; background:rgba(0,0,0,.55); z-index:70; }');
    css.push('@media (max-width:900px){');
    css.push('  body.adm-has-nav { padding-left:0; }');
    css.push('  .adm-side { transform:translateX(-100%); transition:transform .2s; box-shadow:0 0 40px rgba(0,0,0,.5); }');
    css.push('  body.adm-open .adm-side { transform:none; }');
    css.push('  body.adm-open .adm-scrim { display:block; }');
    css.push('  .adm-burger { display:block; }');
    css.push('  body.adm-has-nav .topbar { padding-left:66px !important; padding-right:16px !important; }');
    css.push('}');
  }
  /* Money and destructive actions look the same everywhere. */
  css.push('button.adm-danger, a.adm-danger { border-color:#B23B3B !important; color:#F0A0A0 !important; }');

  var st = document.createElement('style');
  st.textContent = css.join('\n');
  document.head.appendChild(st);

  /* Mark charge / waive / delete style buttons as destructive, now and when pages re-render them. */
  var DANGER = /^(charge|waive|delete|remove|cancel \(bills\)|confirm & bill now|add session & bill)/i;
  function markDanger(root) {
    var els = (root || document).querySelectorAll('button, a.btn');
    for (var i = 0; i < els.length; i++) {
      var t = (els[i].textContent || '').trim();
      if (DANGER.test(t)) els[i].classList.add('adm-danger');
    }
  }
  if (document.body) markDanger();
  document.addEventListener('DOMContentLoaded', function () {
    markDanger();
    try { new MutationObserver(function () { markDanger(); }).observe(document.body, { childList: true, subtree: true }); } catch (e) {}
  });

  if (embedded) return;

  var path = location.pathname.replace(/^\//, '').replace(/\.html$/, '') || 'admin-dashboard';
  var qs = location.search || '';

  // [label, href, badgeKey|null, permission]. "owner" = only the owner (existing admin login) sees it.
  var GROUPS = [
    { h: '', items: [['Dashboard', 'admin-dashboard', null, 'owner']] },
    { h: 'Front desk', items: [
      ['Check-in', 'admin-checkin', null, 'checkin'],
      ['Point of sale', 'admin-pos', null, 'pos'],
      ['Online booking', 'admin-booking', null, 'schedule']
    ] },
    { h: 'People', items: [
      ['Trainers', 'admin-people?tab=trainers', null, 'owner'],
      ['Clients', 'admin-people?tab=clients', null, 'owner'],
      ['Trainer Pages', 'admin-trainer-pages', null, 'owner'],
      ['Team & roles', 'admin-team', null, 'team']
    ] },
    { h: 'Schedule', items: [
      ['Sessions Calendar', 'admin-calendar', null, 'owner'],
    ] },
    { h: 'Money', items: [
      ['Overview', 'admin-money?tab=overview', null, 'owner'],
      ['Failed to bill', 'admin-money?tab=failed', 'failed', 'owner'],
      ['Payment recovery', 'admin-recovery', null, 'billing'],
      ['Credits & vouchers', 'admin-money?tab=credits', null, 'owner'],
      ['Gift cards', 'admin-money?tab=gifts', null, 'owner'],
      ['Promo codes', 'admin-promos', null, 'promos'],
      ['Payroll', 'admin-payroll', null, 'payroll'],
      ['Accounting export', 'admin-accounting', null, 'accounting']
    ] },
    { h: 'Growth', items: [
      ['Lead pipeline', 'admin-pipeline', null, 'leads'],
      ['Automations', 'admin-automations', null, 'automations'],
      ['Reports', 'admin-reports', null, 'reports'],
      ['Lead Texts', 'admin-lead-texts', null, 'owner'],
      ['Client Intakes', 'admin-intakes', null, 'owner'],
      ['Longevity Scores', 'admin-scores', null, 'owner']
    ] },
    { h: 'Content & system', items: [
      ['Settings & setup', 'admin-settings', null, 'settings'],
      ['Client app & shop', 'admin-app', null, 'settings'],
      ['Branding', 'admin-brand', null, 'settings'],
      ['Your domain', 'admin-domain', null, 'settings'],
      ['Email address', 'admin-email', null, 'settings'],
      ['Embed on my site', 'admin-embed', null, 'settings'],
      ['Import clients', 'admin-import', null, 'import'],
      ['System health', 'admin-platform', null, 'settings'],
      ['Client Resources', 'admin-resources', null, 'owner'],
      ['Backup / Export', 'admin-export', null, 'owner']
    ] }
  ];

  // Pages that live inside a hub, so the sidebar highlights the hub entry.
  var INSIDE = {
    'admin-billing': 'admin-money?tab=overview',
    'admin-session-billing': 'admin-money?tab=failed',
    'admin-trainer-credit': 'admin-money?tab=credits',
    'admin-gift-cards': 'admin-money?tab=gifts',
    'admin-trainers': 'admin-people?tab=trainers',
    'admin-clients': 'admin-people?tab=clients',
    'admin-invite-trainer': 'admin-people?tab=trainers',
    'admin-invite-client': 'admin-people?tab=clients'
  };

  function isOn(href) {
    var p = href.split('?')[0];
    if (INSIDE[path] === href) return true;
    if (p !== path) return false;
    if (href.indexOf('?') === -1) return true;
    var want = href.split('?')[1];
    var tab = (qs.match(/[?&]tab=([a-z]+)/) || [])[1];
    var defTab = path === 'admin-money' ? 'overview' : 'trainers';
    return want === 'tab=' + (tab || defTab);
  }

  function build(me) {
    var isOwner = !me || me.role === 'owner';
    var perms = (me && me.permissions) || [];
    function allowed(p) { return isOwner || (p !== 'owner' && perms.indexOf(p) > -1); }
    var side = document.createElement('nav');
    side.className = 'adm-side';
    var html = '<a class="adm-logo" href="admin-dashboard">APOLLO ADMIN</a>';
    GROUPS.forEach(function (g) {
      var visible = g.items.filter(function (it) { return allowed(it[3]); });
      if (!visible.length) return;
      html += '<div class="adm-group">' + (g.h ? '<div class="adm-gh">' + g.h + '</div>' : '');
      visible.forEach(function (it) {
        html += '<a class="adm-link' + (isOn(it[1]) ? ' on' : '') + '" href="' + it[1] + '">' + it[0] +
          (it[2] ? '<span class="adm-badge red" data-badge="' + it[2] + '" style="display:none"></span>' : '') + '</a>';
      });
      html += '</div>';
    });
    html += '<div class="adm-foot"><div id="admWho">Signed in</div><a href="#" id="admOut">Log out</a></div>';
    side.innerHTML = html;

    var burger = document.createElement('button');
    burger.className = 'adm-burger';
    burger.type = 'button';
    burger.setAttribute('aria-label', 'Menu');
    burger.innerHTML = '&#9776;';
    var scrim = document.createElement('div');
    scrim.className = 'adm-scrim';

    document.body.classList.add('adm-has-nav');
    document.body.appendChild(side);
    document.body.appendChild(burger);
    document.body.appendChild(scrim);

    burger.addEventListener('click', function () { document.body.classList.toggle('adm-open'); });
    scrim.addEventListener('click', function () { document.body.classList.remove('adm-open'); });
    document.getElementById('admOut').addEventListener('click', function (e) {
      e.preventDefault();
      var staff = me && me.via === 'staff';
      fetch(staff ? '/api/team/logout' : '/api/admin/logout', { method: 'POST' }).then(function () { location.href = staff ? 'staff-login.html' : 'admin-login.html'; });
    });

    if (me && me.email) document.getElementById('admWho').textContent = me.email + (me.role && me.role !== 'owner' ? ' (' + me.role.replace('_', ' ') + ')' : '');

    // Failed-to-bill count on the sidebar link.
    if (isOwner) fetch('/api/admin/session-billing').then(function (r) { return r.ok ? r.json() : null; }).then(function (d) {
      if (!d || !d.failed || !d.failed.length) return;
      var b = side.querySelector('[data-badge="failed"]');
      if (b) { b.textContent = d.failed.length; b.style.display = 'inline-block'; }
    }).catch(function () {});
  }

  function boot() {
    fetch('/api/team/me').then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }).then(function (me) { build(me); });
  }
  if (document.body) boot(); else document.addEventListener('DOMContentLoaded', boot);
})();
