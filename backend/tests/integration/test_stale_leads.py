"""FLW-ADM-12: stale leads with draft follow-up texts (read only, nothing sent)."""

from datetime import timedelta

import pytest
from django.core import mail
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.leads.models import Request
from tests.factories import OwnerFactory, RequestFactory, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

URL = "/api/v1/admin/leads/stale/"


def client_for(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    return client


def idle(days, **fields):
    """A request whose last change was `days` days ago (updated_at is automatic, so it is set afterwards)."""
    lead = RequestFactory(**fields)
    Request.objects.filter(pk=lead.pk).update(updated_at=timezone.now() - timedelta(days=days, hours=1))
    return lead


def get(params="", user=None):
    return client_for(user or StaffFactory()).get(URL + params)


def references(response):
    return [row["reference"] for row in response.json()["data"]["results"]]


def test_idle_threshold_default_is_seven_days():
    old = idle(8)
    idle(6)
    fresh = RequestFactory()
    response = get()
    assert response.status_code == 200
    assert references(response) == [old.reference]
    assert fresh.reference not in references(response)


def test_days_parameter_changes_the_threshold():
    a, b, c = idle(31), idle(15), idle(3)
    assert references(get("?days=2")) == [a.reference, b.reference, c.reference]
    assert references(get("?days=30")) == [a.reference]
    assert references(get("?days=90")) == []


def test_sorted_oldest_first():
    newer, oldest, middle = idle(10), idle(40), idle(20)
    assert references(get()) == [oldest.reference, middle.reference, newer.reference]


@pytest.mark.parametrize("status", ["completed", "declined", "canceled"])
def test_closed_requests_are_left_out(status):
    idle(20, status=status)
    assert references(get()) == []


@pytest.mark.parametrize("quote_status", ["accepted", "lost"])
def test_won_and_lost_requests_are_left_out(quote_status):
    idle(20, quote_status=quote_status)
    assert references(get()) == []


def test_requests_without_consent_to_be_contacted_are_left_out():
    idle(20, consent=False)
    assert references(get()) == []


def test_open_statuses_and_open_quotes_stay_in():
    kept = [idle(20, status=s).reference for s in ("pending_review", "in_review", "needs_information", "confirmed")]
    kept += [idle(20, quote_status=q).reference for q in ("none", "sent")]
    assert sorted(references(get())) == sorted(kept)


def test_the_draft_is_english_for_english_and_arabic_for_arabic():
    en = idle(10, name="Sara Ali", language="en")
    ar = idle(11, name="سارة علي", language="ar")
    rows = {row["reference"]: row for row in get().json()["data"]["results"]}
    assert rows[en.reference]["draft_follow_up"] == (
        f"Hello, Sara, we are following up on your request {en.reference} with Flowly. "
        "Is there anything you need from us to move forward? Reply here and we will be glad to help."
    )
    arabic = rows[ar.reference]["draft_follow_up"]
    assert arabic.startswith("مرحبًا، سارة، نتابع معك بخصوص طلبك " + ar.reference)
    assert "Sara" not in arabic and "Hello" not in arabic


def test_the_draft_has_only_the_first_name_and_rows_have_no_personal_columns():
    lead = idle(10, name="Sara Mostafa Ali", email="sara.private@example.test", organization="Private Co")
    row = get().json()["data"]["results"][0]
    assert row["reference"] == lead.reference
    text = str(row)
    for private in ("Mostafa", "Ali", "sara.private@example.test", "Private Co", "Connect inventory"):
        assert private not in text
    assert set(row) == {
        "reference",
        "status",
        "kind",
        "language",
        "created_at",
        "updated_at",
        "idle_days",
        "next_follow_up",
        "draft_follow_up",
    }
    assert row["idle_days"] == 10


def test_a_lead_with_no_name_gets_a_greeting_without_a_name():
    idle(10, name="")
    assert get().json()["data"]["results"][0]["draft_follow_up"].startswith("Hello, we are following up")


def test_nothing_is_sent():
    idle(10)
    idle(12, language="ar")
    assert get().status_code == 200
    assert get("?days=1").status_code == 200
    assert mail.outbox == []


def test_the_request_does_not_change_the_data():
    lead = idle(10)
    before = Request.objects.values().get(pk=lead.pk)
    get()
    assert Request.objects.values().get(pk=lead.pk) == before


def test_an_empty_days_value_means_the_default():
    old = idle(8)
    assert references(get("?days=")) == [old.reference]


@pytest.mark.parametrize("bad", ["0", "-1", "91", "abc", "7.5", "1e1", "9999999999"])
def test_a_bad_days_value_is_refused(bad):
    response = get(f"?days={bad}")
    assert response.status_code == 400
    assert response["Cache-Control"] == "no-store"


def test_pagination_is_capped_like_the_leads_list():
    for n in range(25):
        idle(10 + n)
    first = get("?page_size=500").json()["data"]
    assert len(first["results"]) == 25  # under the cap of 100
    default = get().json()["data"]
    assert len(default["results"]) == 20 and default["count"] == 25
    assert default["next"] is not None
    page2 = get("?page=2").json()["data"]
    assert len(page2["results"]) == 5
    capped = get("?page_size=100000").json()["data"]
    assert len(capped["results"]) <= 100


def test_the_page_size_cap_is_100():
    from apps.core.pagination import StandardPagination

    assert StandardPagination.max_page_size == 100


@pytest.mark.parametrize("factory", [OwnerFactory, StaffFactory, lambda: UserFactory(role="viewer", is_staff=True)])
def test_owner_staff_and_viewer_can_read_with_no_store(factory):
    response = client_for(factory()).get(URL)
    assert response.status_code == 200
    assert response["Cache-Control"] == "no-store"


def test_anonymous_customer_and_shared_key_are_refused(settings):
    assert APIClient().get(URL).status_code == 401
    assert client_for(UserFactory()).get(URL).status_code == 403
    settings.ALLOW_SHARED_ADMIN_TOKEN = True
    settings.ADMIN_TOKEN = "k" * 40
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {settings.ADMIN_TOKEN}")
    assert client.get(URL).status_code == 401


def test_a_write_is_not_allowed():
    assert client_for(OwnerFactory()).post(URL, {}, format="json").status_code == 405


def test_the_lead_detail_route_still_works():
    lead = RequestFactory()
    assert client_for(OwnerFactory()).get(f"/api/v1/admin/leads/{lead.reference}/").status_code == 200
