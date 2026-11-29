"""Pick the language of the Django admin pages only (FLW-DJA-01).

Django's LocaleMiddleware reads the `django_language` cookie, then the browser's Accept-Language, and falls back to
LANGUAGE_CODE (English). Unfold then writes lang="ar" dir="rtl" itself when the active language is Arabic.
The public API and the site pages are left alone: only paths under ADMIN_URL are switched, so API messages never change.
"""

from django.conf import settings
from django.middleware.locale import LocaleMiddleware
from django.utils import translation


class AdminLocaleMiddleware(LocaleMiddleware):
    """LocaleMiddleware that does nothing outside the admin address."""

    def _is_admin(self, request):
        return request.path_info.startswith(f"/{settings.ADMIN_URL}")

    def process_request(self, request):
        if self._is_admin(request):
            super().process_request(request)

    def process_response(self, request, response):
        if self._is_admin(request):
            response = super().process_response(request, response)
            translation.deactivate()  # the page is already rendered; the next request on this thread starts clean
        return response
