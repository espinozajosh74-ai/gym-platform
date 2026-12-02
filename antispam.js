/* Apollo Gym — form spam protection (client side).
 * Include on any page with a public form: <script src="antispam.js" defer></script>
 * - Fetches a signed one-time form token from /api/public/form-token.
 * - Renders Cloudflare Turnstile (invisible unless a challenge is needed)
 *   once a site key is configured.
 * - Automatically adds { formToken, turnstileToken } to the JSON body of
 *   POSTs to the protected endpoints below, then refreshes both for the
 *   next submission. No changes needed in each page's own submit code.
 */
(function () {
  var PROTECTED = [
    '/api/contact-submit', '/api/book-request', '/api/public/trainer-trial/apply',
    '/api/public/pt-intro/intent', '/api/public/small-group/onetime-intent',
    '/api/public/cold-plunge/onetime-intent', '/api/public/gift-cards/intent', '/api/public/signup', '/api/corporate-wellness-submit',
    '/api/reset-claim-submit', '/api/public/reset/intent', '/api/public/assessment/book', '/api/public/trainer-request'
  ];
  var state = { token: null, siteKey: null, widgetId: null, ready: null };
  var origFetch = window.fetch.bind(window);

  function loadToken() {
    state.ready = origFetch('/api/public/form-token', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        state.token = d.formToken;
        if (d.turnstileSiteKey && !state.siteKey) { state.siteKey = d.turnstileSiteKey; mountTurnstile(); }
      })
      .catch(function () {});
    return state.ready;
  }

  function mountTurnstile() {
    var form = document.querySelector('form');
    if (!form) return;
    var box = document.createElement('div');
    box.id = 'apollo-turnstile';
    box.style.margin = '14px 0 4px';
    var submit = form.querySelector('button[type="submit"], button:not([type])');
    if (submit && submit.parentNode) submit.parentNode.insertBefore(box, submit); else form.appendChild(box);
    window.__apolloTurnstileLoaded = function () {
      try {
        state.widgetId = window.turnstile.render('#apollo-turnstile', {
          sitekey: state.siteKey, appearance: 'interaction-only', theme: 'auto'
        });
      } catch (e) {}
    };
    var s = document.createElement('script');
    s.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?onload=__apolloTurnstileLoaded&render=explicit';
    s.async = true; s.defer = true;
    document.head.appendChild(s);
  }

  function getTurnstileToken() {
    if (!state.siteKey) return Promise.resolve('');
    return new Promise(function (resolve) {
      var tries = 0;
      (function poll() {
        var t = '';
        try { t = window.turnstile && state.widgetId !== null ? window.turnstile.getResponse(state.widgetId) : ''; } catch (e) {}
        if (t || tries++ > 40) return resolve(t || '');
        setTimeout(poll, 250);
      })();
    });
  }

  function isProtected(url) {
    try { var p = new URL(url, location.href).pathname; return PROTECTED.indexOf(p) !== -1; } catch (e) { return false; }
  }

  window.fetch = function (input, init) {
    var url = typeof input === 'string' ? input : (input && input.url) || '';
    init = init || {};
    var method = (init.method || 'GET').toUpperCase();
    if (method !== 'POST' || !isProtected(url) || typeof init.body !== 'string') return origFetch(input, init);
    return (state.ready || loadToken()).then(function () {
      return getTurnstileToken();
    }).then(function (tt) {
      var body;
      try { body = JSON.parse(init.body); } catch (e) { return origFetch(input, init); }
      body.formToken = state.token || '';
      if (tt) body.turnstileToken = tt;
      var next = Object.assign({}, init, { body: JSON.stringify(body) });
      return origFetch(input, next).finally(function () {
        // Tokens are one-time: get fresh ones for any follow-up submission.
        loadToken();
        try { if (window.turnstile && state.widgetId !== null) window.turnstile.reset(state.widgetId); } catch (e) {}
      });
    });
  };

  loadToken();
})();
