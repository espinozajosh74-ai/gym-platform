/* White-label runtime. Applies the gym's name, colors and icon to any page.
   For the original Apollo install (name "Apollo Gym") this does nothing. */
(function () {
  var KEY = 'brand_v1', TTL = 10 * 60 * 1000;
  function apply(b) {
    if (!b) return;
    var root = document.documentElement;
    if (b.brandColor) root.style.setProperty('--gold', b.brandColor);
    if (!/^\/(admin|setup|trainer|staff)/.test(location.pathname)) {
      if (b.theme === 'light') {
        var L = { '--bg': '#F6F7F9', '--bg-alt': '#EEF0F4', '--surface': '#FFFFFF', '--surface-2': '#F0F2F6', '--border': '#D9DDE5', '--text': '#14171F', '--text-muted': '#5B6474', '--muted': '#5B6474' };
        for (var k in L) root.style.setProperty(k, L[k]);
        root.style.colorScheme = 'light';
      }
      var F = { serif: ["Georgia, 'Times New Roman', serif", ''], rounded: ["Nunito, 'Segoe UI', sans-serif", 'Nunito:wght@400;600;700;800'] }[b.font];
      if (F) {
        if (F[1] && !document.getElementById('brandFont')) { var l = document.createElement('link'); l.id = 'brandFont'; l.rel = 'stylesheet'; l.href = 'https://fonts.googleapis.com/css2?family=' + F[1] + '&display=swap'; document.head.appendChild(l); }
        var st = document.createElement('style'); st.textContent = 'body,button,input,select,textarea{font-family:' + F[0] + ' !important}'; document.head.appendChild(st);
      }
    }
    var tc = document.querySelector('meta[name=theme-color]');
    if (tc && b.accentColor) tc.setAttribute('content', b.accentColor);
    if (b.logoUrl && b.logoUrl.indexOf('/api/brand/icon/') === 0) {
      var ic = document.querySelector('link[rel=apple-touch-icon]');
      if (!ic) { ic = document.createElement('link'); ic.rel = 'apple-touch-icon'; document.head.appendChild(ic); }
      ic.href = b.logoUrl.replace('/512.png', '/180.png');
      [].forEach.call(document.querySelectorAll('img[data-brand-logo]'), function (i) { i.src = b.logoUrl; i.style.display = ''; });
    }
    [].forEach.call(document.querySelectorAll('[data-brand-name]'), function (e) { e.textContent = b.name; });
    if (!b.name || b.name === 'Apollo Gym') return;
    var full = b.name, short = b.shortName || b.name;
    function swap(s) { return s.replace(/support@gym\.invalid/g, b.supportEmail || '').replace(/gym\.invalid/g, location.host).replace(/Apollo Gym/g, full).replace(/\bApollo\b/g, short).replace(/\bAPOLLO\b/g, short.toUpperCase()); }
    function walk(n) {
      if (n.nodeType === 3) { if (/Apollo|APOLLO|gym\.invalid/.test(n.nodeValue)) n.nodeValue = swap(n.nodeValue); return; }
      if (n.nodeType !== 1 || /^(SCRIPT|STYLE|TEXTAREA|CODE)$/.test(n.tagName)) return;
      ['placeholder', 'alt', 'title', 'aria-label', 'href'].forEach(function (a) { var v = n.getAttribute && n.getAttribute(a); if (v && /Apollo|APOLLO|gym\.invalid/.test(v)) n.setAttribute(a, swap(v)); });
      for (var c = n.firstChild; c; c = c.nextSibling) walk(c);
    }
    function run() { document.title = swap(document.title); if (document.body) walk(document.body); }
    run(); setTimeout(run, 1200);
  }
  function load() {
    var cached = null;
    try { cached = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (e) {}
    if (cached && Date.now() - cached.t < TTL) { apply(cached.b); return; }
    if (cached) apply(cached.b);
    fetch('/api/book/config').then(function (r) { return r.json(); }).then(function (d) {
      if (!d || !d.business) return;
      try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), b: d.business })); } catch (e) {}
      if (!cached || JSON.stringify(cached.b) !== JSON.stringify(d.business)) apply(d.business);
    }).catch(function () {});
  }
  window.__brandApply = apply;
  window.__brandRefresh = function () { try { localStorage.removeItem(KEY); } catch (e) {} load(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
})();
