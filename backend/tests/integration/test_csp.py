"""SR-06 (SECURITY_REVIEW.md): a Content-Security-Policy on the pages Django serves.

One policy per path family (apps/core/csp.py), never two CSP headers on a response, none on the API docs pages, and
the pages still render: the account portal, the two-step setup page, the password reset page and the Django admin
sign-in. The templates of the strict family must hold no inline <script> or <style> (they were moved to static).
"""

import re

import pytest
from django.conf import settings
from django.http import HttpResponse
from django.test import Client, RequestFactory

from apps.core import csp

pytestmark = pytest.mark.django_db
CSP = "Content-Security-Policy"


def admin_path(rest=""):
    return "/" + settings.ADMIN_URL.strip("/") + "/" + rest


def test_policy_for_each_path_family():
    assert csp.policy_for("/account/") == csp.STRICT
    assert csp.policy_for("/account/mfa/enroll/") == csp.STRICT
    assert csp.policy_for("/accounts/reset/x/y/") == csp.STRICT
    assert csp.policy_for(admin_path("login/")) == csp.ADMIN
    assert csp.policy_for("/api/v1/requests/") == csp.API
    assert csp.policy_for("/api/health") == csp.API
    for docs in ("/api/schema/", "/api/docs/", "/api/redoc/"):
        assert csp.policy_for(docs) is None, docs
    for nginx_owned in ("/", "/services", "/admin", "/media/a.png", "/health/"):
        assert csp.policy_for(nginx_owned) is None, nginx_owned


def test_the_strict_policy_has_no_inline_or_eval_exception():
    for word in ("unsafe-inline", "unsafe-eval", "*"):
        assert word not in csp.STRICT
    assert "frame-ancestors 'none'" in csp.STRICT and "object-src 'none'" in csp.STRICT
    assert "unsafe-inline" not in csp.ADMIN.split("style-src")[0]  # no inline scripts in the admin either


def test_the_portal_renders_with_the_strict_policy():
    r = Client().get("/account/")
    assert r.status_code == 200
    assert r[CSP] == csp.STRICT


def test_the_two_step_setup_page_renders_with_the_strict_policy():
    r = Client().get("/account/mfa/enroll/")
    assert r.status_code == 200
    assert r[CSP] == csp.STRICT


def test_the_password_reset_page_renders_with_the_strict_policy():
    r = Client().get("/accounts/reset/MQ/not-a-token/")  # an invalid link still renders the page
    assert r.status_code == 200
    assert r[CSP] == csp.STRICT
    assert "This reset link is invalid" in r.content.decode()


def test_the_django_admin_sign_in_renders_with_the_admin_policy():
    r = Client().get(admin_path("login/"))
    assert r.status_code == 200
    assert r[CSP] == csp.ADMIN
    assert "flowly/admin-lang.js" in r.content.decode()  # the moved script is loaded from static


def test_api_json_gets_the_none_policy():
    r = Client().get("/api/health")
    assert r[CSP] == csp.API


def test_api_docs_and_the_frontend_paths_get_no_policy_from_django():
    assert CSP not in Client().get("/api/schema/")
    assert CSP not in Client().get("/health/")


def test_a_response_never_gets_a_second_csp_header():
    def view(request):
        response = HttpResponse("ok")
        response[CSP] = "default-src 'self'"
        return response

    middleware = csp.ContentSecurityPolicyMiddleware(view)
    response = middleware(RequestFactory().get("/account/"))
    assert response[CSP] == "default-src 'self'"  # kept as it was, not replaced or doubled


@pytest.mark.parametrize(
    "template",
    [
        "account/portal.html",
        "account/password_reset_confirm.html",
        "account/password_reset_complete.html",
        "mfa/enroll.html",
    ],
)
def test_strict_templates_hold_no_inline_script_or_style(template):
    text = (settings.BASE_DIR / "templates" / template).read_text(encoding="utf-8")
    assert not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", text), "inline <script> in " + template
    assert "<style" not in text, "inline <style> in " + template
    assert not re.search(r"\sstyle=", text), "style attribute in " + template
