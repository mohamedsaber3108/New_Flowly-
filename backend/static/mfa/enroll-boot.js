/* Same language setting as the account portal (localStorage "flowly-language"). Set before the page is drawn:
   loaded as a normal (blocking) script in <head>. Was inline; a file now for script-src 'self' (SR-06). */
(function () {
  var ar = false;
  try { ar = localStorage.getItem('flowly-language') === 'ar'; } catch (e) {}
  var root = document.documentElement;
  root.lang = ar ? 'ar' : 'en';
  root.dir = ar ? 'rtl' : 'ltr';
  if (ar) document.title = 'التحقق بخطوتين | Flowly';
})();
