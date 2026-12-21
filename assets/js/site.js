// Site-wide UI: theme switch and language preference.
// The initial theme is applied by the inline script in _includes/head.html
// (before the stylesheet, to avoid a flash); this file handles the footer
// controls. Loaded in <head>, so it uses event delegation and DOMContentLoaded.
(function () {
  var root = document.documentElement;

  function currentTheme() {
    return root.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  }

  function syncThemeButtons() {
    var theme = currentTheme();
    var buttons = document.querySelectorAll('[data-set-theme]');
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute('aria-pressed', buttons[i].getAttribute('data-set-theme') === theme ? 'true' : 'false');
    }
  }

  function setTheme(theme, save) {
    root.setAttribute('data-theme', theme);
    if (save) {
      try { localStorage.setItem('vl-theme', theme); } catch (e) {}
    }
    syncThemeButtons();
  }

  document.addEventListener('click', function (e) {
    var target = e.target;
    if (!target || !target.closest) return;

    var themeBtn = target.closest('[data-set-theme]');
    if (themeBtn) {
      setTheme(themeBtn.getAttribute('data-set-theme') === 'dark' ? 'dark' : 'light', true);
      return;
    }

    // Explicit language choice: remembered so the device-language redirect
    // in head.html stops overriding it. Navigation continues normally.
    var langLink = target.closest('a[data-lang]');
    if (langLink) {
      try { localStorage.setItem('vl-lang', langLink.getAttribute('data-lang')); } catch (e) {}
    }
  });

  // Follow the system preference while the visitor has not picked a theme.
  try {
    var mq = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)');
    var onChange = function (ev) {
      var saved = null;
      try { saved = localStorage.getItem('vl-theme'); } catch (e) {}
      if (saved !== 'dark' && saved !== 'light') setTheme(ev.matches ? 'dark' : 'light', false);
    };
    if (mq && mq.addEventListener) mq.addEventListener('change', onChange);
    else if (mq && mq.addListener) mq.addListener(onChange);
  } catch (e) {}

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', syncThemeButtons);
  } else {
    syncThemeButtons();
  }
})();
