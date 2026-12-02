/* Apollo Gym trainer Schedule page: drag-to-reschedule.
   - Month view: drag a session chip onto another day (keeps its time).
   - Week view: time grid, drag a session up/down to change the time (15-min steps)
     or across to another day.
   - "Reschedule" button / tap a session: pick an exact date and time.
   Only still-scheduled sessions that start 30+ minutes from now can be moved
   (same cutoff as the late-cancel rule). Included on trainer-schedule.html. */
(function () {
  var grid = document.getElementById('calGrid');
  var card = grid && grid.closest('.card');
  if (!card) return;

  var LOCK_MS = 30 * 60 * 1000;
  var SNAP_MIN = 15;
  var HOUR_PX = 48;
  var mode = 'month';
  var wkStart = startOfWeek(new Date());
  var wkSessions = [];
  var wkBusy = [];
  var justDragged = false;

  // ---------- helpers ----------
  function p2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate()); }
  function hm(d) { return p2(d.getHours()) + ':' + p2(d.getMinutes()); }
  function tLabel(ms) { return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  function dLabel(ms) { return new Date(ms).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); }
  function startOfWeek(d) { var x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() - x.getDay()); return x; }
  function addDays(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function movable(s) { return !!s && s.status === 'scheduled' && s.startTime - Date.now() >= LOCK_MS; }
  function parseYmd(str) { var p = str.split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }

  function refreshAll() {
    try { capCache = {}; } catch (e) {}
    try { loadSessions(); } catch (e) {}
    try { loadCalendarMonth(); } catch (e) {}
    if (mode === 'week') loadWeek();
  }

  function doMove(s, newStart, skipConfirm) {
    if (newStart === s.startTime) return Promise.resolve(false);
    if (!skipConfirm && !confirm('Move ' + s.clientName + ' from ' + dLabel(s.startTime) + ' ' + tLabel(s.startTime) + ' to ' + dLabel(newStart) + ' ' + tLabel(newStart) + '?')) {
      return Promise.resolve(false);
    }
    return fetch('/api/sessions/reschedule', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sessionId: s.id, startTime: newStart })
    })
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        if (!res.ok) { alert(res.d.error || 'Could not move that session.'); return false; }
        // keep Google Calendar in step (no-op if the trainer hasn't connected it)
        fetch('/api/trainers/google/sync', { method: 'POST' }).catch(function () {});
        refreshAll();
        return true;
      })
      .catch(function () { alert('Something went wrong. Please try again.'); return false; });
  }

  // ---------- styles ----------
  var css = [
    '.rs-bar{display:flex; gap:8px; align-items:center; flex-wrap:wrap; margin:0 0 12px;}',
    '.rs-bar .rs-tab{padding:7px 16px; border-radius:999px; border:1px solid var(--border); background:transparent; color:var(--text-muted); font-weight:700; font-size:12.5px; cursor:pointer; font-family:inherit;}',
    '.rs-bar .rs-tab.on{background:var(--gold); color:#181103; border-color:var(--gold);}',
    '.rs-hint{font-size:12px; color:var(--text-muted); margin-left:4px;}',
    '.rs-drag{cursor:grab; touch-action:manipulation; -webkit-user-select:none; user-select:none;}',
    '.rs-src{opacity:.35;}',
    '.rs-ghost{position:fixed; z-index:3000; pointer-events:none; box-shadow:0 8px 24px rgba(0,0,0,.5); opacity:.95; margin:0 !important;}',
    '.cal-day.rs-over{outline:2px solid var(--gold); outline-offset:-2px; background:rgba(198,161,91,.10);}',
    'body.rs-dragging{cursor:grabbing; -webkit-user-select:none; user-select:none;}',
    '.rs-wk{display:none;}',
    '.rs-wk-nav{display:flex; align-items:center; gap:8px; margin-bottom:10px; flex-wrap:wrap;}',
    '.rs-wk-title{font-weight:700; font-size:14px; margin:0 6px;}',
    '.rs-wk-scroll{max-height:560px; overflow-y:auto; border:1px solid var(--border); border-radius:12px; position:relative; background:var(--surface-2);}',
    '.rs-wk-head{display:grid; grid-template-columns:52px repeat(7,1fr); position:sticky; top:0; z-index:5; background:var(--surface); border-bottom:1px solid var(--border);}',
    '.rs-wk-head div{padding:8px 4px; text-align:center; font-size:12px; font-weight:700; color:var(--text-muted);}',
    '.rs-wk-head div.today{color:var(--gold);}',
    '.rs-wk-body{display:grid; grid-template-columns:52px repeat(7,1fr); position:relative;}',
    '.rs-wk-gutter{position:relative;}',
    '.rs-wk-gutter span{position:absolute; right:6px; font-size:10.5px; color:var(--text-muted); transform:translateY(-50%);}',
    '.rs-wk-col{position:relative; border-left:1px solid var(--border);}',
    '.rs-wk-col.today{background:rgba(198,161,91,.05);}',
    '.rs-wk-col.rs-over{background:rgba(198,161,91,.12);}',
    '.rs-wk-line{position:absolute; left:0; right:0; border-top:1px solid var(--border); pointer-events:none;}',
    '.rs-wk-now{position:absolute; left:0; right:0; border-top:2px solid #E5484D; z-index:2; pointer-events:none;}',
    '.rs-blk{position:absolute; border-radius:8px; padding:4px 6px; font-size:11.5px; line-height:1.25; overflow:hidden; background:rgba(198,161,91,.22); border:1px solid var(--gold); color:var(--text); z-index:3; box-sizing:border-box;}',
    '.rs-blk b{display:block; font-size:11.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;}',
    '.rs-blk .rs-time{color:var(--text-muted); font-size:10.5px;}',
    '.rs-blk.completed{background:rgba(46,125,91,.22); border-color:#2E7D5B;}',
    '.rs-blk.payment_failed{background:rgba(178,59,59,.22); border-color:var(--danger);}',
    '.rs-blk.no_show{background:rgba(154,163,178,.15); border-color:var(--text-muted);}',
    '.rs-blk.locked{cursor:default;}',
    '.rs-busy{position:absolute; left:2%; width:96%; border-radius:6px; padding:2px 5px; font-size:10.5px; line-height:1.2; overflow:hidden; color:var(--text-muted); background:repeating-linear-gradient(45deg, rgba(154,163,178,.16), rgba(154,163,178,.16) 6px, rgba(154,163,178,.08) 6px, rgba(154,163,178,.08) 12px); border:1px dashed rgba(154,163,178,.45); z-index:1; pointer-events:none; box-sizing:border-box;}',
    '.cal-chip.rs-gchip{background:rgba(154,163,178,.15); color:var(--text-muted); border:1px dashed rgba(154,163,178,.45);}',
    '.rs-ov{position:fixed; top:0; right:0; bottom:0; left:0; background:rgba(0,0,0,.6); z-index:2500; display:none; align-items:center; justify-content:center; padding:20px;}',
    '.rs-ov.open{display:flex;}',
    '.rs-box{background:var(--surface); border:1px solid var(--border); border-radius:16px; padding:24px; width:100%; max-width:380px; color:var(--text);}',
    '.rs-box h3{font-size:17px; font-weight:800; margin-bottom:4px; text-transform:none; letter-spacing:0; color:var(--text);}',
    '.rs-box p{color:var(--text-muted); font-size:13px; margin-bottom:12px;}',
    '.rs-box label{display:block; font-size:12px; font-weight:700; color:var(--text-muted); margin:10px 0 6px;}',
    '.rs-box input{width:100%; padding:11px 12px; border-radius:8px; border:1px solid var(--border); background:var(--surface-2); color:var(--text); font-size:14px; font-family:inherit;}',
    '.rs-row{display:flex; gap:10px; margin-top:16px;}',
    '.rs-row button{flex:1; padding:11px 14px; border-radius:999px; font-weight:700; font-size:13px; cursor:pointer; border:1px solid var(--border); background:transparent; color:var(--text); font-family:inherit;}',
    '.rs-row button.rs-save{background:var(--gold); border-color:var(--gold); color:#181103;}'
  ].join('\n');
  var st = document.createElement('style');
  st.textContent = css;
  document.head.appendChild(st);

  // ---------- generic pointer drag ----------
  function attach(el, hooks) {
    el.classList.add('rs-drag');
    el.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      var d = {
        sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY,
        touch: e.pointerType === 'touch', dragging: false, ghost: null, timer: null,
        rect: el.getBoundingClientRect()
      };

      function begin() {
        d.dragging = true;
        document.body.classList.add('rs-dragging');
        d.ghost = el.cloneNode(true);
        d.ghost.classList.add('rs-ghost');
        d.ghost.style.width = d.rect.width + 'px';
        d.ghost.style.height = d.rect.height + 'px';
        document.body.appendChild(d.ghost);
        el.classList.add('rs-src');
        update();
      }
      function update() {
        d.ghost.style.left = (d.x - (d.sx - d.rect.left)) + 'px';
        d.ghost.style.top = (d.y - (d.sy - d.rect.top)) + 'px';
        if (hooks.move) hooks.move(d);
      }
      function onMove(ev) {
        d.x = ev.clientX; d.y = ev.clientY;
        if (!d.dragging) {
          var dist = Math.sqrt((d.x - d.sx) * (d.x - d.sx) + (d.y - d.sy) * (d.y - d.sy));
          if (d.touch) { if (dist > 8) cleanup(false); return; } // finger moved first: it's a scroll
          if (dist > 6) begin(); else return;
        }
        update();
      }
      function onTouchMove(ev) { if (d.dragging) ev.preventDefault(); }
      function onUp() { var was = d.dragging; cleanup(true); if (was) { justDragged = true; setTimeout(function () { justDragged = false; }, 80); } }
      function onCancel() { cleanup(false); }
      function cleanup(drop) {
        clearTimeout(d.timer);
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onCancel);
        document.removeEventListener('touchmove', onTouchMove);
        var was = d.dragging;
        if (was) {
          if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
          el.classList.remove('rs-src');
          document.body.classList.remove('rs-dragging');
          if (drop && hooks.drop) hooks.drop(d);
          if (hooks.end) hooks.end(d);
        }
        d.dragging = false;
      }

      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onCancel);
      document.addEventListener('touchmove', onTouchMove, { passive: false });
      if (d.touch) d.timer = setTimeout(begin, 300); // long-press to pick up on phones
    });
  }

  // ---------- month view ----------
  function monthHooks(s) {
    var over = null;
    function clearOver() { if (over) { over.classList.remove('rs-over'); over = null; } }
    return {
      move: function (d) {
        var t = document.elementFromPoint(d.x, d.y);
        var cell = t && t.closest ? t.closest('.cal-day[data-date]') : null;
        if (cell !== over) { clearOver(); if (cell) { over = cell; cell.classList.add('rs-over'); } }
      },
      drop: function (d) {
        var t = document.elementFromPoint(d.x, d.y);
        var cell = t && t.closest ? t.closest('.cal-day[data-date]') : null;
        if (!cell) return;
        var day = parseYmd(cell.getAttribute('data-date'));
        var orig = new Date(s.startTime);
        var ns = new Date(day.getFullYear(), day.getMonth(), day.getDate(), orig.getHours(), orig.getMinutes(), 0, 0).getTime();
        doMove(s, ns, false);
      },
      end: clearOver
    };
  }

  function decorateMonth() {
    if (typeof calGridBounds !== 'function') return;
    var b = calGridBounds(calViewDate);
    var byDay = {};
    calSessions.forEach(function (s) {
      var k = new Date(s.startTime).toDateString();
      (byDay[k] = byDay[k] || []).push(s);
    });
    var cells = grid.querySelectorAll('.cal-day');
    var d = new Date(b.start);
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      cell.setAttribute('data-date', ymd(d));
      var list = (byDay[d.toDateString()] || []).slice().sort(function (a, c) { return a.startTime - c.startTime; });
      var chips = cell.querySelectorAll('.cal-chip');
      for (var j = 0; j < chips.length; j++) {
        (function (chip, s) {
          if (!movable(s)) return;
          chip.title = (chip.title ? chip.title + ' - ' : '') + 'drag to another day, or tap to pick a new time';
          attach(chip, monthHooks(s));
          chip.addEventListener('click', function () { if (!justDragged) openModal(s); });
        })(chips[j], list[j]);
      }
      d.setDate(d.getDate() + 1);
    }
    addGoogleChips(b.start);
  }

  // Month view: grey chips for the trainer's own Google Calendar events.
  function addGoogleChips(gridStart) {
    var from = new Date(gridStart).getTime();
    var to = addDays(new Date(gridStart), 42).getTime();
    fetchBusy(from, to).then(function (events) {
      events.forEach(function (e) {
        var day = new Date(e.start);
        var cell = grid.querySelector('.cal-day[data-date="' + ymd(day) + '"]');
        if (!cell) return;
        var chip = document.createElement('div');
        chip.className = 'cal-chip rs-gchip';
        chip.title = 'Google Calendar: ' + e.title;
        chip.textContent = (e.allDay ? '' : tLabel(e.start) + ' ') + e.title;
        cell.appendChild(chip);
      });
    });
  }

  var origRender = window.renderCalendar;
  if (typeof origRender === 'function') {
    window.renderCalendar = function () {
      origRender.apply(this, arguments);
      try { decorateMonth(); } catch (e) {}
    };
  }

  // ---------- sessions table: Reschedule button ----------
  function decorateTable() {
    var rows = document.getElementById('rows');
    if (!rows || typeof currentSessions === 'undefined') return;
    var trs = rows.querySelectorAll('tr');
    if (trs.length !== currentSessions.length) return;
    for (var i = 0; i < trs.length; i++) {
      (function (tr, s) {
        if (!movable(s)) return;
        var row = tr.querySelector('.btn-row');
        if (!row) return;
        var b = document.createElement('button');
        b.className = 'btn btn-outline';
        b.type = 'button';
        b.textContent = 'Reschedule';
        b.addEventListener('click', function () { openModal(s); });
        row.insertBefore(b, row.firstChild);
      })(trs[i], currentSessions[i]);
    }
  }
  var origTable = window.renderSessionsTable;
  if (typeof origTable === 'function') {
    window.renderSessionsTable = function () {
      origTable.apply(this, arguments);
      try { decorateTable(); } catch (e) {}
    };
  }

  // ---------- reschedule dialog ----------
  var ov = document.createElement('div');
  ov.className = 'rs-ov';
  ov.innerHTML =
    '<form class="rs-box">' +
    '<h3>Reschedule session</h3>' +
    '<p class="rs-who"></p>' +
    '<label>New date</label><input type="date" class="rs-date" required>' +
    '<label>New start time</label><input type="time" class="rs-time" step="300" required>' +
    '<p class="rs-err" style="color:#F0A0A0; display:none; margin:10px 0 0;"></p>' +
    '<div class="rs-row"><button type="button" class="rs-cancel">Cancel</button><button type="submit" class="rs-save">Move session</button></div>' +
    '</form>';
  document.body.appendChild(ov);
  var curS = null;
  var form = ov.querySelector('form');
  function closeModal() { ov.classList.remove('open'); curS = null; }
  function openModal(s) {
    curS = s;
    ov.querySelector('.rs-who').textContent = s.clientName + ' · currently ' + dLabel(s.startTime) + ' ' + tLabel(s.startTime) + ' to ' + tLabel(s.endTime);
    var d = new Date(s.startTime);
    ov.querySelector('.rs-date').value = ymd(d);
    ov.querySelector('.rs-time').value = hm(d);
    ov.querySelector('.rs-err').style.display = 'none';
    ov.classList.add('open');
  }
  ov.querySelector('.rs-cancel').addEventListener('click', closeModal);
  ov.addEventListener('click', function (e) { if (e.target === ov) closeModal(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeModal(); });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    if (!curS) return;
    var day = parseYmd(ov.querySelector('.rs-date').value);
    var t = ov.querySelector('.rs-time').value.split(':');
    var ns = new Date(day.getFullYear(), day.getMonth(), day.getDate(), Number(t[0]), Number(t[1]), 0, 0).getTime();
    var err = ov.querySelector('.rs-err');
    if (isNaN(ns)) { err.textContent = 'Pick a date and time.'; err.style.display = 'block'; return; }
    if (ns < Date.now() + LOCK_MS) { err.textContent = 'Pick a time at least 30 minutes from now.'; err.style.display = 'block'; return; }
    var s = curS;
    var btn = ov.querySelector('.rs-save');
    btn.disabled = true;
    doMove(s, ns, true).then(function (ok) { btn.disabled = false; if (ok) closeModal(); });
  });

  // ---------- week view ----------
  var wk = document.createElement('div');
  wk.className = 'rs-wk';
  wk.innerHTML =
    '<div class="rs-wk-nav">' +
    '<button type="button" class="btn btn-outline" data-w="-1">&larr;</button>' +
    '<span class="rs-wk-title"></span>' +
    '<button type="button" class="btn btn-outline" data-w="1">&rarr;</button>' +
    '<button type="button" class="btn btn-outline" data-w="0">This week</button>' +
    '</div>' +
    '<div class="rs-wk-scroll"></div>';
  card.appendChild(wk);
  var wkScroll = wk.querySelector('.rs-wk-scroll');
  wk.querySelectorAll('[data-w]').forEach(function (b) {
    b.addEventListener('click', function () {
      var w = Number(b.getAttribute('data-w'));
      wkStart = w === 0 ? startOfWeek(new Date()) : addDays(wkStart, w * 7);
      loadWeek(true);
    });
  });

  function loadWeek(resetScroll) {
    var from = wkStart.getTime();
    var to = addDays(wkStart, 7).getTime();
    var busyP = fetchBusy(from, to);
    fetch('/api/sessions/list?from=' + from + '&to=' + to)
      .then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); })
      .then(function (res) {
        wkSessions = res.ok ? (res.d.sessions || []).filter(function (s) { return s.startTime >= from && s.startTime < to && s.status !== 'canceled'; }) : [];
        return busyP;
      })
      .then(function (b) { wkBusy = b; renderWeek(resetScroll); })
      .catch(function () { wkSessions = []; wkBusy = []; renderWeek(resetScroll); });
  }

  // Trainer's other Google Calendar events (empty if Google isn't connected).
  function fetchBusy(from, to) {
    return fetch('/api/trainers/google/busy?from=' + from + '&to=' + to)
      .then(function (r) { return r.ok ? r.json() : { events: [] }; })
      .then(function (d) { return d.events || []; })
      .catch(function () { return []; });
  }

  function hourBounds() {
    var lo = 5, hi = 22;
    wkSessions.forEach(function (s) {
      lo = Math.min(lo, new Date(s.startTime).getHours());
      var e = new Date(s.endTime);
      hi = Math.max(hi, e.getHours() + (e.getMinutes() ? 1 : 0));
    });
    return { lo: lo, hi: Math.min(hi, 24) };
  }

  function layoutDay(list) {
    // side-by-side lanes for overlapping sessions
    list.sort(function (a, b) { return a.startTime - b.startTime; });
    var out = [], cluster = [], clusterEnd = 0, lanes = [];
    function flush() {
      var n = lanes.length || 1;
      cluster.forEach(function (c) { c.lanes = n; out.push(c); });
      cluster = []; lanes = []; clusterEnd = 0;
    }
    list.forEach(function (s) {
      if (cluster.length && s.startTime >= clusterEnd) flush();
      var lane = 0;
      while (lanes[lane] !== undefined && lanes[lane] > s.startTime) lane++;
      lanes[lane] = s.endTime;
      clusterEnd = Math.max(clusterEnd, s.endTime);
      cluster.push({ s: s, lane: lane });
    });
    flush();
    return out;
  }

  function renderWeek(resetScroll) {
    var keep = wkScroll.scrollTop;
    var hb = hourBounds();
    var bodyH = (hb.hi - hb.lo) * HOUR_PX;
    var days = [];
    for (var i = 0; i < 7; i++) days.push(addDays(wkStart, i));
    var todayKey = new Date().toDateString();
    var last = addDays(wkStart, 6);
    wk.querySelector('.rs-wk-title').textContent =
      wkStart.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' – ' +
      last.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    wkScroll.innerHTML = '';
    var head = document.createElement('div');
    head.className = 'rs-wk-head';
    head.appendChild(document.createElement('div'));
    days.forEach(function (d) {
      var h = document.createElement('div');
      if (d.toDateString() === todayKey) h.className = 'today';
      h.textContent = d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + d.getDate();
      head.appendChild(h);
    });
    wkScroll.appendChild(head);

    var body = document.createElement('div');
    body.className = 'rs-wk-body';
    var gut = document.createElement('div');
    gut.className = 'rs-wk-gutter';
    gut.style.height = bodyH + 'px';
    for (var h = hb.lo; h < hb.hi; h++) {
      var lab = document.createElement('span');
      lab.style.top = ((h - hb.lo) * HOUR_PX) + 'px';
      lab.textContent = h === 0 ? '12 AM' : h < 12 ? h + ' AM' : h === 12 ? '12 PM' : (h - 12) + ' PM';
      if (h > hb.lo) gut.appendChild(lab);
    }
    body.appendChild(gut);

    var byDay = {};
    wkSessions.forEach(function (s) { var k = new Date(s.startTime).toDateString(); (byDay[k] = byDay[k] || []).push(s); });

    days.forEach(function (d) {
      var col = document.createElement('div');
      col.className = 'rs-wk-col' + (d.toDateString() === todayKey ? ' today' : '');
      col.style.height = bodyH + 'px';
      col.setAttribute('data-day', ymd(d));
      for (var hh = 1; hh < hb.hi - hb.lo; hh++) {
        var ln = document.createElement('div');
        ln.className = 'rs-wk-line';
        ln.style.top = (hh * HOUR_PX) + 'px';
        col.appendChild(ln);
      }
      if (d.toDateString() === todayKey) {
        var now = new Date();
        var nm = now.getHours() * 60 + now.getMinutes() - hb.lo * 60;
        if (nm >= 0 && nm <= (hb.hi - hb.lo) * 60) {
          var nl = document.createElement('div');
          nl.className = 'rs-wk-now';
          nl.style.top = (nm / 60 * HOUR_PX) + 'px';
          col.appendChild(nl);
        }
      }
      // grey blocks for the trainer's own Google Calendar events
      var dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
      var dayEnd = addDays(d, 1).getTime();
      wkBusy.forEach(function (e) {
        if (e.end <= dayStart || e.start >= dayEnd) return;
        var bl = document.createElement('div');
        bl.className = 'rs-busy';
        bl.title = 'Google Calendar: ' + e.title;
        if (e.allDay) {
          bl.style.top = '0px';
          bl.style.height = '16px';
        } else {
          var s0 = Math.max(e.start, dayStart), e0 = Math.min(e.end, dayEnd);
          var sm = (s0 - dayStart) / 60000 - hb.lo * 60;
          var em = (e0 - dayStart) / 60000 - hb.lo * 60;
          sm = Math.max(sm, 0); em = Math.min(em, (hb.hi - hb.lo) * 60);
          if (em <= sm) return;
          bl.style.top = (sm / 60 * HOUR_PX) + 'px';
          bl.style.height = Math.max((em - sm) / 60 * HOUR_PX - 2, 14) + 'px';
        }
        bl.textContent = e.title;
        col.appendChild(bl);
      });
      layoutDay(byDay[d.toDateString()] || []).forEach(function (item) {
        var s = item.s;
        var sd = new Date(s.startTime), ed = new Date(s.endTime);
        var topMin = sd.getHours() * 60 + sd.getMinutes() - hb.lo * 60;
        var durMin = Math.max((s.endTime - s.startTime) / 60000, 15);
        var blk = document.createElement('div');
        var can = movable(s);
        blk.className = 'rs-blk ' + s.status + (can ? '' : ' locked');
        blk.style.top = (topMin / 60 * HOUR_PX) + 'px';
        blk.style.height = Math.max(durMin / 60 * HOUR_PX - 2, 18) + 'px';
        blk.style.left = (item.lane * 100 / item.lanes + 1) + '%';
        blk.style.width = (100 / item.lanes - 2) + '%';
        var nm2 = document.createElement('b');
        nm2.textContent = (s.sessionType === 'fitness_assessment' ? 'Assessment: ' : '') + s.clientName;
        var tm = document.createElement('span');
        tm.className = 'rs-time';
        tm.textContent = tLabel(s.startTime) + ' – ' + tLabel(s.endTime);
        blk.appendChild(nm2);
        blk.appendChild(tm);
        blk.dataset.id = s.id;
        if (can) {
          blk.title = 'Drag to move, or tap to pick an exact time';
          attach(blk, weekHooks(s, hb));
          blk.addEventListener('click', function () { if (!justDragged) openModal(s); });
        } else if (s.status === 'scheduled') {
          blk.title = 'Starts in under 30 minutes, so it can\'t be moved';
        }
        col.appendChild(blk);
      });
      body.appendChild(col);
    });
    wkScroll.appendChild(body);

    if (resetScroll || !keep) {
      var first = wkSessions.length ? Math.min.apply(null, wkSessions.map(function (s) { return new Date(s.startTime).getHours(); })) : 7;
      wkScroll.scrollTop = Math.max(0, (first - hb.lo) * HOUR_PX - 8);
    } else {
      wkScroll.scrollTop = keep;
    }
  }

  function weekTarget(d, s, hb) {
    var t = document.elementFromPoint(d.x, d.y);
    var col = t && t.closest ? t.closest('.rs-wk-col') : null;
    if (!col) return null;
    var cr = col.getBoundingClientRect();
    var blockTop = d.y - (d.sy - d.rect.top) - cr.top; // px from top of column
    var minutes = hb.lo * 60 + blockTop / HOUR_PX * 60;
    minutes = Math.round(minutes / SNAP_MIN) * SNAP_MIN;
    var dur = (s.endTime - s.startTime) / 60000;
    minutes = Math.max(0, Math.min(minutes, 24 * 60 - dur));
    var day = parseYmd(col.getAttribute('data-day'));
    var ns = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, minutes, 0, 0).getTime();
    return { col: col, start: ns };
  }

  function weekHooks(s, hb) {
    var over = null;
    function clearOver() { if (over) { over.classList.remove('rs-over'); over = null; } }
    return {
      move: function (d) {
        var tg = weekTarget(d, s, hb);
        var col = tg ? tg.col : null;
        if (col !== over) { clearOver(); if (col) { over = col; col.classList.add('rs-over'); } }
        var lab = d.ghost && d.ghost.querySelector('.rs-time');
        if (lab) lab.textContent = tg ? dLabel(tg.start) + ' ' + tLabel(tg.start) : '';
      },
      drop: function (d) {
        var tg = weekTarget(d, s, hb);
        if (tg) doMove(s, tg.start, false);
      },
      end: clearOver
    };
  }

  // ---------- Month / Week toggle ----------
  var bar = document.createElement('div');
  bar.className = 'rs-bar';
  bar.innerHTML =
    '<button type="button" class="rs-tab on" data-m="month">Month</button>' +
    '<button type="button" class="rs-tab" data-m="week">Week</button>' +
    '<span class="rs-hint">Drag a session to move it. On a phone, press and hold first. Sessions starting within 30 minutes are locked.</span>';
  var h3 = card.querySelector('h3');
  if (h3 && h3.nextSibling) card.insertBefore(bar, h3.nextSibling); else card.insertBefore(bar, card.firstChild);

  function setMode(m) {
    mode = m;
    bar.querySelectorAll('.rs-tab').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-m') === m); });
    Array.prototype.forEach.call(card.children, function (c) {
      if (c === h3 || c === bar || c === wk) return;
      if (m === 'week') { c.setAttribute('data-rs-disp', c.style.display || ''); c.style.display = 'none'; }
      else if (c.hasAttribute('data-rs-disp')) { c.style.display = c.getAttribute('data-rs-disp'); c.removeAttribute('data-rs-disp'); }
    });
    wk.style.display = m === 'week' ? 'block' : 'none';
    if (m === 'week') loadWeek(true);
  }
  bar.querySelectorAll('.rs-tab').forEach(function (b) {
    b.addEventListener('click', function () { setMode(b.getAttribute('data-m')); });
  });

  // decorate whatever is already on screen
  try { if (grid.children.length && typeof renderCalendar === 'function') window.renderCalendar(); } catch (e) {}
  try { if (typeof renderSessionsTable === 'function' && typeof currentSessions !== 'undefined' && currentSessions.length) window.renderSessionsTable(); } catch (e) {}
})();
