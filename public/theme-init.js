(function(){
  try {
    var saved = localStorage.getItem('cirqle.theme');
    var prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    var theme = saved === 'light' || saved === 'dark' ? saved : (prefersDark ? 'dark' : 'light');
    var root = document.documentElement;
    if (theme === 'dark') root.classList.add('dark');
    else root.classList.remove('dark');
    root.style.colorScheme = theme;
    // The browser / status-bar tint follows the theme the user picked, not the OS.
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', theme === 'dark' ? '#0b0f1a' : '#fafbfc');
  } catch (e) { /* localStorage blocked — fall back to CSS default */ }

  // Inside the phone app, say which one (android / ios) before first paint, so
  // the stylesheet can leave out effects that platform's WebView is slow at.
  try {
    var cap = window.Capacitor;
    if (cap && cap.isNativePlatform && cap.isNativePlatform()) {
      document.documentElement.setAttribute('data-native', (cap.getPlatform && cap.getPlatform()) || 'native');
    }
  } catch (e) { /* not the phone app */ }
})();
