// Applies the saved color theme before the app renders, to avoid a light flash in dark mode.
(function () {
  var pref = 'system';
  try {
    pref = localStorage.getItem('msghub-theme') || 'system';
  } catch {
    // localStorage unavailable; follow the system setting.
  }
  var dark =
    pref === 'dark' ||
    (pref !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
})();
