"""SR-10: the API schema and docs pages answer only to a signed-in team user; everyone else gets 404."""

import pytest
from django.test import Client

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
def test_the_pages_stay_open_while_debug_is_on(path, settings):
    settings.DEBUG = True
    assert Client().get(path).status_code == 200
