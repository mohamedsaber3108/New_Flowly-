/* Apply the visitor's language and theme before first paint (same keys as the main site).
   Loaded as a normal (blocking) script in <head> so it runs before the body is drawn. It was an inline script;
   it is a file now so the Content-Security-Policy can be script-src 'self' with no inline exception (SR-06). */
(function () {
  try {
    var ar = localStorage.getItem('flowly-language') === 'ar';
    document.documentElement.lang = ar ? 'ar' : 'en';
    document.documentElement.dir = ar ? 'rtl' : 'ltr';
    document.documentElement.setAttribute('data-theme', localStorage.getItem('flowly-theme') === 'dark' ? 'dark' : 'light');
  } catch (e) {}
})();
