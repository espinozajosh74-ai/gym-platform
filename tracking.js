/* Apollo Gym — ad attribution + Meta Pixel (client side).
 * Include on public pages: <script src="tracking.js" defer></script>
 * - Saves where a visitor came from (utm_* tags, fbclid, referrer) so every
 *   lead in the Google Sheet shows which ad/campaign it came from.
 * - Loads the Meta Pixel once META_PIXEL_ID is set in Netlify (via
 *   /api/public/tracking-config). Until then it only does attribution.
 * - Adds { _attr } to form/checkout POSTs and fires matching Pixel events
 *   (Lead, InitiateCheckout, Purchase) with the same event_id the server
 *   sends through the Conversions API, so Meta de-duplicates them.
 * - Pages can fire a purchase themselves: window.apolloTrack('Purchase', {value: 35}, 'purchase_pi_...')
 */
(function () {
  var KEY = 'apollo_attr';
  var UTM = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term'];
  var EVENTS = {
    '/api/contact-submit': { name: 'Lead' },
    '/api/book-request': { name: 'Lead' },
    '/api/public/trainer-trial/apply': { name: 'Lead', data: { content_name: 'Trainer free trial week' } },
    '/api/public/signup': { name: 'Lead' },
    '/api/reset-claim-submit': { name: 'Lead', data: { content_name: '6-Week Longevity Reset' } },
    '/api/public/pt-intro/intent': { name: 'InitiateCheckout', data: { value: 199, currency: 'USD', content_name: 'PT Intro (3 sessions)' } },
    '/api/public/assessment/book': { name: 'Lead', data: { content_name: 'Free Longevity Assessment' } },
    '/api/public/cold-plunge/onetime-intent': { name: 'InitiateCheckout', data: { currency: 'USD', content_name: 'Cold Plunge pass' } },
    '/api/public/gift-cards/intent': { name: 'InitiateCheckout', data: { currency: 'USD', content_name: 'Gift card' } },
    '/api/public/pt-intro/confirm': { name: 'Purchase', data: { value: 199, currency: 'USD', content_name: 'PT Intro (3 sessions)' }, purchase: true },
    '/api/public/reset/intent': { name: 'InitiateCheckout', data: { value: 497, currency: 'USD', content_name: '6-Week Longevity Reset' } },
    '/api/public/reset/confirm': { name: 'Purchase', data: { value: 497, currency: 'USD', content_name: '6-Week Longevity Reset' }, purchase: true }
  };

  function store(get, val) {
    try {
      if (get) return JSON.parse(localStorage.getItem(KEY) || 'null');
      localStorage.setItem(KEY, JSON.stringify(val));
    } catch (e) { return null; }
  }
  function cookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
    return m ? decodeURIComponent(m[1]) : '';
  }
  function uid(prefix) {
    return prefix + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 10);
  }

  // ---- 1. Capture attribution on landing ----
  var params = new URLSearchParams(location.search);
  var touch = {};
  UTM.forEach(function (k) { var v = params.get(k); if (v) touch[k] = v.slice(0, 150); });
  var fbclid = params.get('fbclid');
  if (fbclid) {
    touch.fbclid = '1';
    if (!cookie('_fbc')) {
      document.cookie = '_fbc=' + encodeURIComponent('fb.1.' + Date.now() + '.' + fbclid) + '; path=/; max-age=7776000; SameSite=Lax';
    }
  }
  var saved = store(true) || {};
  var ref = document.referrer && document.referrer.indexOf(location.host) === -1 ? document.referrer : '';
  if (Object.keys(touch).length || ref) {
    touch.landing = location.pathname;
    touch.referrer = ref.slice(0, 200);
    touch.at = Date.now();
    if (!saved.first) saved.first = touch;
    saved.last = touch;
    store(false, saved);
  }

  function attrPayload(eventId) {
    var a = (store(true) || {}).last || {};
    var out = { eventId: eventId, url: location.href.slice(0, 300), fbp: cookie('_fbp'), fbc: cookie('_fbc') };
    UTM.concat(['fbclid', 'landing', 'referrer']).forEach(function (k) { if (a[k]) out[k] = a[k]; });
    return out;
  }

  // ---- 2. Meta Pixel (only when configured) ----
  var pixelReady = false;
  var queue = [];
  window.apolloTrack = function (name, data, eventId) {
    if (!pixelReady) { queue.push([name, data, eventId]); return; }
    try { window.fbq('track', name, data || {}, eventId ? { eventID: eventId } : undefined); } catch (e) {}
  };
  fetch('/api/public/tracking-config', { cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (cfg) {
      if (!cfg || !cfg.pixelId) return;
      /* Meta Pixel base code */
      !function (f, b, e, v, n, t, s) {
        if (f.fbq) return; n = f.fbq = function () { n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments); };
        if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0'; n.queue = [];
        t = b.createElement(e); t.async = !0; t.src = v; s = b.getElementsByTagName(e)[0]; s.parentNode.insertBefore(t, s);
      }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
      window.fbq('init', cfg.pixelId);
      window.fbq('track', 'PageView');
      pixelReady = true;
      queue.splice(0).forEach(function (q) { window.apolloTrack(q[0], q[1], q[2]); });
    })
    .catch(function () {});

  // ---- 3. Tag form/checkout POSTs and fire the matching event on success ----
  var prevFetch = window.fetch.bind(window);
  window.fetch = function (input, init) {
    try {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0];
      var ev = EVENTS[path];
      if (ev && init && (init.method || '').toUpperCase() === 'POST' && typeof init.body === 'string') {
        var body = JSON.parse(init.body);
        var eventId = ev.purchase && body.paymentIntentId ? 'purchase_' + body.paymentIntentId : uid(ev.name.toLowerCase());
        body._attr = attrPayload(eventId);
        init = Object.assign({}, init, { body: JSON.stringify(body) });
        return prevFetch(input, init).then(function (res) {
          if (res.ok) {
            res.clone().json().then(function (d) {
              if (d && !d.error) window.apolloTrack(ev.name, ev.data, eventId);
            }).catch(function () {});
          }
          return res;
        });
      }
    } catch (e) {}
    return prevFetch(input, init);
  };
})();

// Site-wide nav: add the public Corporate Wellness link next to Pricing (header, mobile menu) and Memberships (footer).
(function(){try{var H='/corporate-wellness';function put(box,sel){if(!box||box.querySelector('a[href^="/corporate-wellness"],a[href^="corporate-wellness"]'))return;var ref=box.querySelector(sel);if(!ref)return;var a=document.createElement('a');a.href=H;a.textContent='Corporate Wellness';ref.parentNode.insertBefore(a,ref.nextSibling);ref.parentNode.insertBefore(document.createTextNode('\n'),a);}document.querySelectorAll('.nav-links, .mobile-menu').forEach(function(b){put(b,'a[href="/pricing"]');});document.querySelectorAll('footer').forEach(function(b){put(b,'a[href="/memberships"]');});}catch(e){}})();

// Unified login: the top-right "Log In" button goes to the single /login page.
(function () {
  try {
    document.querySelectorAll('.nav-cta a, .site-nav a').forEach(function (a) {
      var t = (a.textContent || '').trim();
      var h = a.getAttribute('href') || '';
      if (t === 'Log In' && /client-portal/.test(h)) a.setAttribute('href', '/login');
    });
  } catch (e) {}
})();

// SMS consent (required for carrier texting registration): shown under the
// submit button of every public form that asks for a phone number.
(function () {
  try {
    if (/admin|client-intake|client-dashboard|trainer-portal/.test(location.pathname)) return;
    document.querySelectorAll('form').forEach(function (f) {
      if (!f.querySelector('input[type="tel"], input[id*="hone"], input[name*="hone"]') || f.querySelector('.sms-consent')) return;
      var p = document.createElement('p');
      p.className = 'sms-consent';
      p.style.cssText = 'font-size:11.5px;line-height:1.5;color:#9AA3B2;margin-top:10px;';
      p.innerHTML = 'By submitting, you agree to receive calls and text messages from Apollo Gym at the number provided, including automated texts, about your inquiry and our programs. Consent is not a condition of purchase. Msg frequency varies. Msg &amp; data rates may apply. Reply STOP to opt out or HELP for help. See our <a href="/privacy" style="text-decoration:underline;">Privacy Policy</a> and <a href="/terms" style="text-decoration:underline;">Terms</a>.';
      var btn = f.querySelector('button[type="submit"], input[type="submit"], button:not([type])');
      if (btn && btn.parentNode) btn.parentNode.insertBefore(p, btn.nextSibling); else f.appendChild(p);
    });
  } catch (e) {}
})();
