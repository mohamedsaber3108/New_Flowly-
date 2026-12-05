/* Sets the page language and direction before the body is drawn (FLW-TST-01), so an Arabic visitor gets
   dir="rtl" from the first HTML, not only after the app has loaded (no left-to-right flash, and screen readers get
   the right language at once). Same key as the app: localStorage "flowly-language". A plain file, not inline code,
   because the site's Content-Security-Policy is script-src 'self'. */
(function () {
  try {
    if (localStorage.getItem('flowly-language') === 'ar') {
      document.documentElement.setAttribute('lang', 'ar');
      document.documentElement.setAttribute('dir', 'rtl');
    }
  } catch (e) { /* storage blocked: stay on the English default */ }
})();
