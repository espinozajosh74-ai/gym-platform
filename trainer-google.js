/* Apollo Gym trainer Schedule page: "Connect Google Calendar" card.
   Apollo sessions are pushed into the trainer's Google Calendar, and their other
   Google events show up as grey busy blocks on the Apollo calendar. */
(function () {
  var anchor = document.getElementById('calGenerateBtn');
  var anchorCard = anchor && anchor.closest('.card');
  if (!anchorCard) return;

  var card = document.createElement('div');
  card.className = 'card';
  card.innerHTML =
    '<h3>Google Calendar (Two-Way)</h3>' +
    '<p class="sub" style="margin-bottom:14px;">Sign in with Google and your Apollo sessions are added to your Google Calendar automatically, and moves or cancels follow. Your other Google events show up here as grey "busy" blocks so you never double-book. Move or cancel Apollo sessions in this portal so billing stays correct.</p>' +
    '<p class="msg" id="gcStatusMsg" style="display:block; margin:0 0 12px; font-size:13.5px;"></p>' +
    '<div class="btn-row">' +
    '<button class="btn btn-primary" id="gcConnect" type="button" style="display:none;">Connect Google Calendar</button>' +
    '<button class="btn btn-outline" id="gcSync" type="button" style="display:none;">Sync now</button>' +
    '<button class="btn btn-danger-outline" id="gcDisconnect" type="button" style="display:none;">Disconnect</button>' +
    '</div>' +
    '<p class="msg" id="gcFlash" style="font-size:12.5px;"></p>';
  anchorCard.parentNode.insertBefore(card, anchorCard);

  var $ = function (id) { return card.querySelector('#' + id); };
  var statusMsg = $('gcStatusMsg'), flash = $('gcFlash');

  function say(text, kind) {
    flash.className = 'msg ' + (kind || 'ok');
    flash.textContent = text;
    flash.style.display = text ? 'block' : 'none';
  }
  function ago(ms) {
    if (!ms) return 'not synced yet';
    var m = Math.round((Date.now() - ms) / 60000);
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.round(m / 60);
    return h < 24 ? h + ' hr ago' : Math.round(h / 24) + ' days ago';
  }

  function load() {
    return fetch('/api/trainers/google/status')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (s) {
        if (!s) return;
        var c = $('gcConnect'), sy = $('gcSync'), d = $('gcDisconnect');
        c.style.display = sy.style.display = d.style.display = 'none';
        if (!s.configured) {
          statusMsg.style.color = 'var(--text-muted)';
          statusMsg.textContent = 'Google sync is being set up. Check back soon.';
        } else if (s.connected && !s.needsReconnect) {
          statusMsg.style.color = '#5FCF9C';
          statusMsg.textContent = 'Connected' + (s.googleEmail ? ' as ' + s.googleEmail : '') + ' · last sync ' + ago(s.lastSyncAt);
          sy.style.display = d.style.display = 'inline-flex';
        } else if (s.connected && s.needsReconnect) {
          statusMsg.style.color = '#F0A0A0';
          statusMsg.textContent = 'Google access expired or was removed. Please reconnect.';
          c.textContent = 'Reconnect Google Calendar';
          c.style.display = d.style.display = 'inline-flex';
        } else {
          statusMsg.style.color = 'var(--text-muted)';
          statusMsg.textContent = 'Not connected.';
          c.textContent = 'Connect Google Calendar';
          c.style.display = 'inline-flex';
        }
        return s;
      })
      .catch(function () {});
  }

  function sync(quiet) {
    var btn = $('gcSync');
    btn.disabled = true;
    if (!quiet) say('Syncing…', 'ok');
    return fetch('/api/trainers/google/sync', { method: 'POST' })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (d.synced) {
          if (!quiet) say('Synced. ' + (d.created || 0) + ' added, ' + (d.updated || 0) + ' updated, ' + (d.removed || 0) + ' removed.' + (d.more ? ' More will sync shortly.' : ''), 'ok');
        } else if (d.reason === 'needs_reconnect') {
          say('Google access expired. Please reconnect.', 'error');
        } else if (d.reason !== 'not_connected') {
          say('Could not sync right now. Try again in a minute.', 'error');
        }
      })
      .catch(function () { if (!quiet) say('Could not sync right now.', 'error'); })
      .then(function () { btn.disabled = false; return load(); });
  }

  $('gcConnect').addEventListener('click', function () { window.location.href = '/api/trainers/google/connect'; });
  $('gcSync').addEventListener('click', function () { sync(false); });
  $('gcDisconnect').addEventListener('click', function () {
    if (!confirm('Disconnect Google Calendar? Apollo sessions will be removed from your Google Calendar. Your sessions in Apollo are not affected.')) return;
    var b = $('gcDisconnect');
    b.disabled = true;
    fetch('/api/trainers/google/disconnect', { method: 'POST' })
      .then(function () { say('Disconnected.', 'ok'); })
      .catch(function () { say('Could not disconnect. Try again.', 'error'); })
      .then(function () { b.disabled = false; load(); });
  });

  var q = new URLSearchParams(window.location.search).get('google');
  if (q === 'connected') say('Google Calendar connected. Your sessions are syncing.', 'ok');
  else if (q === 'denied') say('Google sign-in was canceled, so nothing was connected.', 'error');
  else if (q === 'notconfigured') say('Google sync is not set up yet.', 'error');
  else if (q === 'error') say('Something went wrong connecting to Google. Please try again.', 'error');
  if (q) {
    try { window.history.replaceState(null, '', window.location.pathname); } catch (e) {}
    card.scrollIntoView({ block: 'center' });
  }

  // On every page load, push any new/changed sessions to Google (quietly).
  load().then(function (s) { if (s && s.connected && !s.needsReconnect) sync(true); });
})();
