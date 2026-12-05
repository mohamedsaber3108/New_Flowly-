"""Content-Security-Policy for the pages Django serves (SECURITY_REVIEW.md SR-06).

nginx already sends a CSP for the React shell (`location /`) and for `/media/`; those paths never reach this code
with a policy of ours. Here, one policy per path family, set only when the response has none yet, so a response
never carries two CSP headers:

* `/account/` and `/accounts/` (account portal, two-step setup, password reset pages): strict, no inline code. The
  inline scripts and styles of those templates were moved to static files.
* the Django admin at the secret `ADMIN_URL`: as tight as Unfold allows, two exceptions (see ADMIN below).
* `/api/` JSON: nothing may load; the API docs pages are left out (see API_DOCS).
"""

from django.conf import settings

STRICT = (
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; "
    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
)
# Unfold (unfold/templates/unfold/layouts/skeleton.html, unfold 0.70):
# * script-src 'unsafe-eval': Unfold runs Alpine.js (unfold/js/alpine/alpine.js). Its x-data, x-bind and x-init
#   attributes are JavaScript expressions that the standard Alpine build turns into functions at run time, which CSP
#   counts as eval. There is no inline <script> in Unfold's layout, and our login template's one moved to a file,
#   so 'unsafe-inline' is NOT allowed for scripts.
# * style-src 'unsafe-inline': the layout writes the theme colours in a <style id="unfold-theme-colors"> block, the
#   Unfold widgets and our admin/index.html and admin/login.html use inline style attributes and small <style> blocks.
# * img-src data:, font-src data:: Unfold's icons and fonts load from /static (self); data: covers inline SVG images.
ADMIN = (
    "default-src 'self'; script-src 'self' 'unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; "
    "font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; "
    "form-action 'self'"
)
API = "default-src 'none'; frame-ancestors 'none'"
# The schema and docs pages (drf-spectacular Swagger UI and ReDoc) load their scripts from a CDN and use inline code;
# a strict policy would break them, so they get none here (SR-10 already suggests hiding them from the public).
API_DOCS = ("/api/schema/", "/api/docs/", "/api/redoc/")


def policy_for(path):
    """The CSP for this request path, or None when Django should not set one."""
    admin_prefix = "/" + settings.ADMIN_URL.strip("/") + "/"
    if path.startswith(admin_prefix):
        return ADMIN
    if path.startswith(("/account/", "/accounts/")):
        return STRICT
    if path.startswith(API_DOCS):
        return None
    if path.startswith("/api/"):
        return API
    return None


class ContentSecurityPolicyMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        policy = policy_for(request.path)
        if policy and "Content-Security-Policy" not in response:  # never a second header
            response["Content-Security-Policy"] = policy
        return response
