"""FLW-DJA-01: the Django admin (Unfold) in Flowly colours, light and dark, and Arabic right-to-left.

Pages tested in both languages: the sign-in page, the request list (changelist) and a request's change form.
Colours are checked in the settings and the one CSS file; there is no browser runner, so how it looks is not tested.
"""

import re
from pathlib import Path

import pytest
from django.conf import settings as django_settings
from django.contrib.auth.models import Group, Permission
from django.test import Client

from config.unfold import UNFOLD
from tests.factories import RequestFactory, UserFactory

pytestmark = pytest.mark.django_db

ADMIN = f"/{django_settings.ADMIN_URL}"
CSS = Path(django_settings.BASE_DIR) / "static" / "flowly" / "admin-theme.css"
HTML_TAG = re.compile(r'<html lang="([^"]+)" dir="([^"]+)"')
ARABIC = {"HTTP_ACCEPT_LANGUAGE": "ar"}


def root_client():
    client = Client()
    client.force_login(UserFactory(is_staff=True, is_superuser=True))
    return client


def viewer_client():
    """A viewer who is also given every permission on the leads app by hand: the server must still refuse writes."""
    viewer = UserFactory(role="viewer", is_staff=True)
    group = Group.objects.create(name="Everything on leads")
    group.permissions.set(Permission.objects.filter(content_type__app_label="leads"))
    viewer.groups.add(group)
    client = Client()
    client.force_login(viewer)
    return client


def html_tag(response):
    found = HTML_TAG.search(response.content.decode())
    assert found, "no <html lang dir> tag"
    return found.group(1), found.group(2)


# --- language and direction on three nearby inputs: login page, changelist, change form -------------------------------


def test_the_login_page_is_left_to_right_english_by_default():
    lang, direction = html_tag(Client().get(f"{ADMIN}login/"))
    assert lang.startswith("en") and direction == "ltr"


def test_the_login_page_is_right_to_left_arabic_when_the_browser_asks_for_arabic():
    lang, direction = html_tag(Client().get(f"{ADMIN}login/", **ARABIC))
    assert (lang, direction) == ("ar", "rtl")


def test_the_language_cookie_also_selects_arabic():
    client = Client()
    client.cookies[django_settings.LANGUAGE_COOKIE_NAME] = "ar"
    assert html_tag(client.get(f"{ADMIN}login/")) == ("ar", "rtl")


def test_the_changelist_and_change_form_follow_the_language():
    req = RequestFactory()
    client = root_client()
    for url in (f"{ADMIN}leads/request/", f"{ADMIN}leads/request/{req.pk}/change/"):
        english = client.get(url)
        assert english.status_code == 200
        assert html_tag(english)[1] == "ltr" and html_tag(english)[0].startswith("en")
        arabic = client.get(url, **ARABIC)
        assert arabic.status_code == 200
        assert html_tag(arabic) == ("ar", "rtl")


def test_the_admin_index_is_right_to_left_in_arabic():
    assert html_tag(root_client().get(ADMIN, **ARABIC)) == ("ar", "rtl")


def test_arabic_in_the_admin_does_not_leak_into_the_next_request_or_the_api():
    client = Client()
    client.get(f"{ADMIN}login/", **ARABIC)
    assert html_tag(client.get(f"{ADMIN}login/"))[1] == "ltr"  # a plain request after an Arabic one is English again
    response = client.get("/health/", **ARABIC)
    assert "Content-Language" not in response  # outside the admin nothing is switched


# --- colours --------------------------------------------------------------------------------------------------------


def test_the_admin_page_links_the_one_theme_file():
    assert "flowly/admin-theme.css" in Client().get(f"{ADMIN}login/").content.decode()
    assert CSS.is_file()


def test_the_brand_colours_are_in_the_one_css_file():
    css = CSS.read_text().lower()
    for token in ("#ce4816", "#fff", "#f8f6f0", "#e9ede4", "#292a25"):  # action, white label, cream, sage, charcoal
        assert token in css, token
    assert "html.dark" in css  # a dark variant exists


def test_unfold_colour_scales_are_the_brand_ones():
    colors = UNFOLD["COLORS"]
    assert colors["primary"]["600"].startswith("oklch(58.2%")  # #ce4816, the action colour
    assert colors["base"]["50"].startswith("oklch(97.3%")  # cream page
    assert colors["base"]["100"].startswith("oklch(94.1%")  # sage surface
    assert colors["base"]["950"].startswith("oklch(22.5%")  # dark page
    steps = {str(n) for n in (50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950)}
    assert set(colors["primary"]) == set(colors["base"]) == steps


# --- the viewer stays read-only in both languages ---------------------------------------------------------------------


@pytest.mark.parametrize("extra", [{}, ARABIC], ids=["english", "arabic"])
def test_a_viewer_still_cannot_change_add_or_delete(extra):
    req = RequestFactory()
    client = viewer_client()
    detail = client.get(f"{ADMIN}leads/request/{req.pk}/change/", **extra)
    assert detail.status_code == 200 and b'name="_save"' not in detail.content  # looking is allowed, no save button
    assert client.post(f"{ADMIN}leads/request/{req.pk}/change/", {"status": "confirmed"}, **extra).status_code == 403
    assert client.get(f"{ADMIN}leads/request/add/", **extra).status_code == 403
    assert client.post(f"{ADMIN}leads/request/{req.pk}/delete/", {"post": "yes"}, **extra).status_code == 403
    req.refresh_from_db()
    assert req.status == "pending_review"
