/* Embeddable booking widget. Paste on any website (Squarespace, Wix, WordPress):
   <div id="apollo-booking"></div>
   <script src="https://YOUR-SITE/widget.js" data-height="780"></script>
   Renders the live booking schedule inline; no accounts or plugins needed. */
(function () {
  var s = document.currentScript; if (!s) return;
  var origin = s.src.replace(/\/widget\.js.*$/, '');
  var target = document.getElementById(s.getAttribute('data-target') || 'apollo-booking');
  if (!target) { target = document.createElement('div'); s.parentNode.insertBefore(target, s); }
  var f = document.createElement('iframe');
  f.src = origin + '/schedule.html?embed=1';
  f.title = 'Book a session';
  f.style.cssText = 'width:100%;border:0;border-radius:12px;min-height:' + (s.getAttribute('data-height') || '780') + 'px;background:#0B0E14';
  f.setAttribute('loading', 'lazy');
  target.appendChild(f);
})();
