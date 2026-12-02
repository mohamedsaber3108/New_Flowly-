/* Django admin sign-in page: show the English or Arabic notice to match the site language (localStorage
   "flowly-language"). Was an inline script in templates/admin/login.html; a file now so the admin
   Content-Security-Policy needs no inline-script exception (SR-06). */
(function () {
  try {
    if (localStorage.getItem('flowly-language') === 'ar') document.documentElement.setAttribute('data-flowly-lang', 'ar');
  } catch (e) {}
})();
