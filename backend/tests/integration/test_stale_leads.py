"""FLW-ADM-12: stale leads with draft follow-up texts (read only, nothing sent)."""

import unicodedata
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
        "last_activity",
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


# --- Reviewer round 1 (PR #34) ----------------------------------------------------------------------------------


def kpi_stale_count():
    return client_for(StaffFactory()).get("/api/v1/admin/kpis/").json()["data"]["stale"]["count"]


def leads_filter_count():
    return client_for(StaffFactory()).get("/api/v1/admin/leads/?stale=true").json()["data"]["count"]


def test_the_kpi_card_the_leads_filter_and_the_stale_list_give_the_same_count():
    idle(10)
    idle(20, language="ar")
    idle(30, status="declined")
    idle(30, quote_status="accepted")
    idle(30, consent=False)
    idle(30, next_follow_up=timezone.localdate() + timedelta(days=3))
    idle(3)
    RequestFactory()
    listed = get().json()["data"]["count"]
    assert listed == 2
    assert kpi_stale_count() == listed
    assert leads_filter_count() == listed


def add_event(lead, days_ago):
    from apps.leads.models import RequestEvent

    event = RequestEvent.objects.create(request=lead, event_type="note")
    RequestEvent.objects.filter(pk=event.pk).update(created_at=timezone.now() - timedelta(days=days_ago))


def add_appointment(lead, *, on, changed_days_ago=0, status="confirmed"):
    from apps.leads.models import Appointment

    appt = Appointment.objects.create(
        request=lead, slot=f"{on.isoformat()}T10:00", date=on, time="10:00", status=status
    )
    Appointment.objects.filter(pk=appt.pk).update(updated_at=timezone.now() - timedelta(days=changed_days_ago))


def test_a_recent_event_makes_the_lead_active_again():
    lead = idle(20)
    add_event(lead, days_ago=2)
    assert references(get()) == []
    row = get("?days=1").json()["data"]["results"][0]
    assert row["reference"] == lead.reference and row["idle_days"] == 2


def test_an_old_event_does_not_help():
    lead = idle(20)
    add_event(lead, days_ago=15)
    row = get().json()["data"]["results"][0]
    assert row["reference"] == lead.reference and row["idle_days"] == 15


def test_a_recent_appointment_change_makes_the_lead_active_again():
    lead = idle(20)
    add_appointment(lead, on=timezone.localdate() - timedelta(days=5), changed_days_ago=1)
    assert references(get()) == []


def test_a_future_appointment_means_not_stale_even_if_idle():
    lead = idle(20)
    add_appointment(lead, on=timezone.localdate() + timedelta(days=4), changed_days_ago=20)
    assert lead.reference not in references(get())


def test_a_canceled_future_appointment_does_not_count():
    lead = idle(20)
    add_appointment(lead, on=timezone.localdate() + timedelta(days=4), changed_days_ago=20, status="canceled")
    assert references(get()) == [lead.reference]


def test_a_future_follow_up_means_not_stale_and_a_past_one_does_not_help():
    planned = idle(20, next_follow_up=timezone.localdate() + timedelta(days=2))
    overdue = idle(21, next_follow_up=timezone.localdate() - timedelta(days=2))
    today = idle(22, next_follow_up=timezone.localdate())
    refs = references(get())
    assert planned.reference not in refs
    assert overdue.reference in refs and today.reference in refs


# Saved in the database, so no NUL byte here: PostgreSQL text fields can never hold NUL (0x00). The NUL case is tested
# on the cleaner directly below.
HOSTILE_NAMES = [
    "\u202eSara",  # right-to-left override
    "Sa\u200bra",  # zero-width space
    "\u2066Sara\u2069",  # isolate marks
    "Sara\u200f",  # right-to-left mark
    "\x07Sara\x1b",  # control characters (bell, escape)
    "\ufeffSara",  # byte order mark
]


@pytest.mark.parametrize("hostile", ["\x07Sara\x00", "\x00Sara", "Sa\x00ra", "\x00\u202e\x07"])
def test_the_first_name_cleaner_removes_nul_and_control_characters(hostile):
    from apps.core.stale_leads import first_name

    name = first_name(hostile)
    assert "\x00" not in name and "\x07" not in name and "\u202e" not in name
    assert name in ("Sara", "Sa", "")


@pytest.mark.parametrize("hostile", HOSTILE_NAMES)
def test_bidi_and_control_characters_never_reach_the_draft(hostile):
    from apps.core.stale_leads import first_name

    name = first_name(hostile)
    assert all(unicodedata.category(ch)[0] not in ("C", "Z") for ch in name)
    assert name in ("Sara", "Sa")
    idle(10, name=hostile)
    draft = get().json()["data"]["results"][0]["draft_follow_up"]
    for bad in ("\u202e", "\u200b", "\u2066", "\u2069", "\u200f", "\x07", "\x1b", "\ufeff"):
        assert bad not in draft


def test_a_very_long_first_name_is_capped():
    from apps.core.stale_leads import MAX_FIRST_NAME, first_name

    assert first_name("A" * 500 + " Ali") == "A" * MAX_FIRST_NAME
    idle(10, name="B" * 140)
    draft = get().json()["data"]["results"][0]["draft_follow_up"]
    assert "B" * MAX_FIRST_NAME in draft and "B" * (MAX_FIRST_NAME + 1) not in draft


def test_the_list_uses_a_fixed_number_of_queries(django_assert_max_num_queries):
    for n in range(15):
        lead = idle(10 + n)
        add_event(lead, days_ago=9 + n)
    client = client_for(StaffFactory())
    with django_assert_max_num_queries(6):  # sign-in user, count, page: not one query per lead
        response = client.get(URL)
    assert response.status_code == 200 and len(response.json()["data"]["results"]) == 15
