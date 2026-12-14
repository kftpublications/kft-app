// Applies the saved light/dark choice before the page draws (no flash). Without a saved choice the CSS follows prefers-color-scheme.
(function () { try { var t = localStorage.getItem('kft.theme'); if (t === 'dark' || t === 'light') document.documentElement.dataset.theme = t; } catch (e) {} })();
