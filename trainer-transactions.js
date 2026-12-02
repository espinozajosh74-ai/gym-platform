/* Apollo Gym trainer dashboard: "Recent Transactions" built from the signed-in
   trainer's own sessions only (their clients, billed between them and Apollo).
   Replaces the old hard-coded sample rows. */
(function () {
  var h3 = Array.prototype.slice.call(document.querySelectorAll('.card h3')).filter(function (e) {
    return /recent transactions/i.test(e.textContent);
  })[0];
  if (!h3) return;
  var table = h3.parentElement.querySelector('table');
  if (!table) return;

  function esc(s) {
    var d = document.createElement('div');
    d.textContent = s == null ? '' : String(s);
    return d.innerHTML;
  }
  function money(c) { return '$' + ((c || 0) / 100).toFixed(2); }
  function fmtDate(ms) {
    return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  table.innerHTML =
    '<thead><tr><th>Date</th><th>Description</th><th>Amount</th></tr></thead>' +
    '<tbody id="txRows"><tr><td colspan="3" class="empty-row">Loading…</td></tr></tbody>';
  var body = document.getElementById('txRows');

  // Returns { desc, amount } for sessions that actually involved billing, or null to skip.
  function toTransaction(s) {
    var who = s.clientName || 'client';
    var cents = s.billedAmountCents || 0;
    if (s.status === 'payment_failed') {
      return { desc: 'Session with ' + who + ' — payment failed', amount: cents ? money(cents) : '—' };
    }
    if (s.status === 'canceled') {
      if (!s.lateCancel) return null;
      if (s.lateCancelPending) return { desc: 'Late cancel with ' + who + ' — charged after session end time', amount: 'Pending' };
      return { desc: 'Late cancel with ' + who + ' — billed', amount: cents ? money(cents) : '−1 session' };
    }
    if (s.status !== 'completed') return null;
    if (s.billingType === 'membership') return { desc: 'Session with ' + who + ' — Unlimited Membership', amount: 'Included' };
    if (s.billingType === 'voucher') return { desc: 'Session with ' + who + ' — voucher deducted', amount: '−1 session' };
    if (s.billingType === 'auto_repurchase') return { desc: 'Session with ' + who + ' — new package auto-purchased', amount: money(cents) };
    if (s.billingType === 'overage') return { desc: 'Session with ' + who + ' — pay as you go', amount: money(cents) };
    return { desc: 'Session with ' + who, amount: cents ? money(cents) : 'No charge' };
  }

  var now = Date.now();
  var from = now - 90 * 24 * 60 * 60 * 1000;
  fetch('/api/sessions/list?from=' + from + '&to=' + now)
    .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
    .then(function (res) {
      var sessions = (res.ok && res.d && res.d.sessions) || [];
      var rows = sessions
        .map(function (s) { return { s: s, t: toTransaction(s) }; })
        .filter(function (x) { return x.t; })
        .sort(function (a, b) { return b.s.startTime - a.s.startTime; })
        .slice(0, 25)
        .map(function (x) {
          return '<tr><td>' + esc(fmtDate(x.s.startTime)) + '</td><td>' + esc(x.t.desc) + '</td><td>' + esc(x.t.amount) + '</td></tr>';
        });
      body.innerHTML = rows.length
        ? rows.join('')
        : '<tr><td colspan="3" class="empty-row">No billed sessions in the last 90 days.</td></tr>';
    })
    .catch(function () {
      body.innerHTML = '<tr><td colspan="3" class="empty-row">Could not load your transactions.</td></tr>';
    });
})();
