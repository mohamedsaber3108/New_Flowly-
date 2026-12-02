"""SR-10: the API schema and docs pages answer only to a signed-in team user; everyone else gets 404."""

from datetime import timedelta

import pytest
from django.test import Client
from rest_framework_simplejwt.tokens import AccessToken

from apps.accounts.session_cookie import ACCESS_COOKIE
from tests.factories import StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

DOCS = ["/api/schema/", "/api/docs/", "/api/redoc/"]


def signed_in(user):
    client = Client()
    client.force_login(user)
    return client


@pytest.mark.parametrize("path", DOCS)
def test_anonymous_visitors_get_404(path):
    assert Client().get(path).status_code == 404


@pytest.mark.parametrize("path", DOCS)
def test_customers_get_404(path):
    assert signed_in(UserFactory()).get(path).status_code == 404


@pytest.mark.parametrize("path", DOCS)
def test_signed_in_staff_get_the_page(path):
    assert signed_in(StaffFactory()).get(path).status_code == 200


@pytest.mark.parametrize("path", DOCS)
def test_a_bad_bearer_header_gets_404_not_401(path):
    assert Client().get(path, HTTP_AUTHORIZATION="Bearer not-a-real-token").status_code == 404


@pytest.mark.parametrize("path", DOCS)
def test_a_garbage_staff_cookie_gets_404_not_401(path):
    client = Client()
    client.cookies[ACCESS_COOKIE] = "garbage"
    assert client.get(path).status_code == 404


@pytest.mark.parametrize("path", DOCS)
def test_an_expired_staff_cookie_gets_404_not_401(path):
    token = AccessToken.for_user(StaffFactory())
    token.set_exp(lifetime=-timedelta(minutes=1))
    client = Client()
    client.cookies[ACCESS_COOKIE] = str(token)
    assert client.get(path).status_code == 404


@pytest.mark.parametrize("path", DOCS)
def test_the_pages_stay_open_while_debug_is_on(path, settings):
    settings.DEBUG = True
    assert Client().get(path).status_code == 200
