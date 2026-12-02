/* Registers the service worker and powers the "Add to home screen" button. */
(function () {
  if ('serviceWorker' in navigator) window.addEventListener('load', function () { navigator.serviceWorker.register('/sw.js').catch(function () {}); });
  var deferred = null;
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault(); deferred = e;
    var b = document.getElementById('install'); if (!b) return;
    b.style.display = 'inline-flex';
    b.onclick = function () { deferred.prompt(); deferred.userChoice.then(function () { b.style.display = 'none'; deferred = null; }); };
  });
  // iOS has no install event: show a one-line hint instead.
  var ios = /iphone|ipad/i.test(navigator.userAgent) && !window.navigator.standalone;
  window.addEventListener('DOMContentLoaded', function () {
    var b = document.getElementById('install');
    if (ios && b) { b.style.display = 'inline-flex'; b.textContent = 'Add to home screen'; b.onclick = function () { alert('Tap the Share button in Safari, then "Add to Home Screen".'); }; }
  });
})();
