(function(){
  try {
    var saved = localStorage.getItem('cirqle.theme');
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = saved === 'light' || saved === 'dark' ? saved : (prefersDark ? 'dark' : 'light');
    var root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    // "only light", not "light": a phone set to dark (and MIUI's own forced
    // dark mode) repaints a page that merely prefers light, so Light mode came
    // out dark grey in the Android app. "only" tells the WebView to leave the
    // page's colours alone. Keep in step with applyDom in theme-context.tsx.
    root.style.colorScheme = theme === 'dark' ? 'dark' : 'only light';
    // The browser / status-bar tint follows the theme the user picked, not the OS.
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', theme === 'dark' ? '#0b0f1a' : '#fafbfc');
  } catch (e) { /* localStorage blocked — fall back to CSS default */ }

  // Inside the phone app, say which one (android / ios) before first paint, so
  // the stylesheet can leave out effects that platform's WebView is slow at.
  try {
    var cap = window.Capacitor;
    if (cap && cap.isNativePlatform && cap.isNativePlatform()) {
      var platform = (cap.getPlatform && cap.getPlatform()) || 'native';
      document.documentElement.setAttribute('data-native', platform);

      // Android app, before Android 15: the typing box jumped to the top of
      // the screen with a blank strip above the keyboard. Android had already
      // shortened the window for the keyboard, and Capacitor then padded the
      // WebView by the keyboard's height a second time. Capacitor only does
      // that padding for a page that asks to draw edge to edge
      // (viewport-fit=cover), and it reads the tag once, when the page has
      // loaded. Before Android 15 the app is never edge to edge, so the tag
      // buys nothing there: without it Android's own resize is the only one.
      // Android 15+ and the iPhone keep the tag (they need it for the notch).
      var android = /Android (\d+)/.exec(navigator.userAgent || '');
      if (platform === 'android' && android && Number(android[1]) < 15) {
        var plainViewport = function () {
          var tags = document.querySelectorAll('meta[name="viewport"]');
          for (var j = 0; j < tags.length; j++) {
            var content = tags[j].getAttribute('content') || '';
            if (content.indexOf('viewport-fit') === -1) continue;
            tags[j].setAttribute('content', content.replace(/,?\s*viewport-fit=[a-z-]+/i, '').replace(/^\s*,\s*/, ''));
          }
        };
        plainViewport();
        // A tag written after this script (or put back by the page) is fixed
        // too, until the page has finished loading.
        if (window.MutationObserver) {
          var watch = new MutationObserver(plainViewport);
          watch.observe(document.head || document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['content'] });
          window.addEventListener('load', function () { setTimeout(function () { watch.disconnect(); }, 3000); });
        }
      }
    }
  } catch (e) { /* not the phone app */ }
})();
