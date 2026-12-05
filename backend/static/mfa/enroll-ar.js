/* Server messages are English. In Arabic mode the known ones are swapped for their Arabic text; any other stays as
   it is. Loaded at the end of the body. Was inline; a file now for script-src 'self' (SR-06). */
(function () {
  var el = document.getElementById('err');
  if (!el || document.documentElement.lang !== 'ar') return;
  var AR = {
    'Invalid email or password.': 'البريد أو كلمة المرور غير صحيحة.',
    'Two-step verification is only for owner and staff accounts.': 'التحقق بخطوتين لحسابات المالك والفريق فقط.',
    'Two-step verification is already set up. Ask the owner to reset it.': 'التحقق بخطوتين مفعّل بالفعل. اطلب من المالك إعادة تعيينه.',
    'Two-step verification is not configured on this server yet.': 'التحقق بخطوتين غير مُعدّ على هذا الخادم بعد.',
    'The setup took too long. Start again.': 'استغرق الإعداد وقتًا طويلًا. ابدأ من جديد.',
    'Start the setup again.': 'ابدأ الإعداد من جديد.',
    'That verification code is not valid. Try the next one.': 'رمز التحقق غير صحيح. جرّب الرمز التالي.',
    'That verification code is not valid.': 'رمز التحقق غير صحيح.',
    'Too many failed sign-in attempts. Try again in 15 minutes.': 'محاولات دخول فاشلة كثيرة. حاول بعد ١٥ دقيقة.'
  };
  var text = el.textContent.trim();
  if (AR[text]) el.textContent = AR[text];
})();
