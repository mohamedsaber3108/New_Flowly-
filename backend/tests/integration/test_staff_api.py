"""FLW-ADM-01: the read-only staff API for the web admin (/api/v1/admin/leads, kpis, team, audit, security, settings,
engines). Permission rows for every route are also in test_permission_matrix.py."""

import logging
from datetime import timedelta

import pytest
from django.utils import timezone
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.audit import service as audit
from apps.leads import pipeline
from apps.leads.models import BlockedDay, Request, SiteSettings
from apps.security.models import MfaDevice
from tests.factories import OwnerFactory, RequestFactory, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

BASE = "/api/v1/admin/"
LISTS = ["leads", "kpis", "team", "audit", "security", "settings", "engines"]
OWNER_ONLY = {"audit", "security"}


def as_user(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    return client


def viewer_client():
    return as_user(UserFactory(role="viewer"))


def owner_client():
    return as_user(OwnerFactory())


def data(response):
    assert response.status_code == 200, response.content[:300]
    return response.json()["data"]


def backdate(req, *, created=None, replied=None, updated=None):
    """Set times that auto_now fields would overwrite (a queryset update skips them)."""
    fields = {}
    if created is not None:
        fields["created_at"] = created
    if replied is not None:
        fields["first_reply_at"] = replied
    if updated is not None:
        fields["updated_at"] = updated
    Request.objects.filter(pk=req.pk).update(**fields)


# --- who may call -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("name", LISTS)
def test_anonymous_is_refused_and_viewer_staff_owner_may_read(name):
    assert APIClient().get(f"{BASE}{name}/").status_code == 401
    assert as_user(UserFactory()).get(f"{BASE}{name}/").status_code == 403  # a customer
    users = [OwnerFactory()] if name in OWNER_ONLY else [UserFactory(role="viewer"), StaffFactory(), OwnerFactory()]
    for user in users:
        assert as_user(user).get(f"{BASE}{name}/").status_code == 200, (name, user.role)
    if name in OWNER_ONLY:  # audit and security rules: owner only
        for user in (UserFactory(role="viewer"), StaffFactory()):
            assert as_user(user).get(f"{BASE}{name}/").status_code == 403, (name, user.role)


@pytest.mark.parametrize("name", LISTS)
def test_no_write_method_exists_viewer_403_staff_405(name):
    assert viewer_client().post(f"{BASE}{name}/", {}, format="json").status_code == 403
    staff_status = 403 if name in OWNER_ONLY else 405
    assert as_user(StaffFactory()).post(f"{BASE}{name}/", {}, format="json").status_code == staff_status
    assert as_user(OwnerFactory()).post(f"{BASE}{name}/", {}, format="json").status_code == 405


@pytest.mark.parametrize("name", LISTS)
def test_the_shared_admin_key_is_refused_even_when_switched_on(name, settings):
    settings.ALLOW_SHARED_ADMIN_TOKEN = True
    settings.REQUIRE_STAFF_MFA = False
    settings.ADMIN_TOKEN = "k" * 40
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {settings.ADMIN_TOKEN}")
    assert client.get(f"{BASE}{name}/").status_code == 401


@pytest.mark.parametrize("name", LISTS)
def test_every_staff_api_answer_is_no_store(name):
    assert as_user(OwnerFactory()).get(f"{BASE}{name}/")["Cache-Control"] == "no-store"
    assert APIClient().get(f"{BASE}{name}/")["Cache-Control"] == "no-store"  # a 401 too
    assert viewer_client().post(f"{BASE}{name}/", {}, format="json")["Cache-Control"] == "no-store"  # and a 403
    assert as_user(OwnerFactory()).get(f"{BASE}leads/FLW-NOPE/")["Cache-Control"] == "no-store"  # and a 404


def test_a_view_without_a_named_permission_is_refused_for_everyone():
    from apps.core.permissions import StaffReadPermission

    class Bare:
        required_permission = ""

    class FakeRequest:
        method = "GET"
        user = OwnerFactory()
        path = "/x"

    assert StaffReadPermission().has_permission(FakeRequest(), Bare()) is False


# --- leads --------------------------------------------------------------------------------------------------------


def make_leads():
    now = timezone.now()
    a = RequestFactory(name="Alpha", utm_source="Google", quote_status="accepted", status="confirmed")
    b = RequestFactory(name="Bravo", utm_source="google", quote_status="lost", status="declined")
    c = RequestFactory(name="Charlie", utm_source="", quote_status="none", status="pending_review")
    d = RequestFactory(name="Delta", utm_source="newsletter", quote_status="accepted", status="pending_review")
    backdate(a, created=now - timedelta(days=2), replied=now - timedelta(days=2) + timedelta(hours=4))
    backdate(
        b,
        created=now - timedelta(days=3),
        replied=now - timedelta(days=3) + timedelta(hours=10),
        updated=now - timedelta(days=20),
    )
    backdate(c, created=now - timedelta(days=1))
    backdate(
        d,
        created=now - timedelta(days=40),
        replied=now - timedelta(days=40) + timedelta(hours=2),
        updated=now - timedelta(days=20),
    )
    Request.objects.filter(pk=c.pk).update(next_follow_up=timezone.localdate() - timedelta(days=1))
    return a, b, c, d


def test_leads_list_has_pipeline_fields_and_pagination():
    make_leads()
    body = data(viewer_client().get(f"{BASE}leads/?page_size=3&ordering=created_at"))
    assert body["count"] == 4 and body["total_pages"] == 2 and len(body["results"]) == 3
    row = body["results"][0]
    for field in (
        "reference",
        "name",
        "status",
        "source",
        "quote_status",
        "value_range",
        "next_follow_up",
        "first_reply_at",
    ):
        assert field in row
    assert "internal_note" not in row and "details" not in row  # a list stays light
    assert [r["name"] for r in data(viewer_client().get(f"{BASE}leads/?ordering=-created_at"))["results"]] == [
        "Charlie",
        "Alpha",
        "Bravo",
        "Delta",
    ]


@pytest.mark.parametrize(
    "query,names",
    [
        ("status=pending_review", {"Charlie", "Delta"}),
        ("quote_status=accepted", {"Alpha", "Delta"}),
        ("source=google", {"Alpha", "Bravo"}),
        ("source=direct", {"Charlie"}),
        ("follow_up_due=true", {"Charlie"}),
        # Shared stale rule (FLW-ADM-12): Delta is old but won, Bravo is old but declined. Positive cases for this
        # filter are in test_stale_leads.py (the filter, the KPI card and the stale list give the same count).
        ("stale=true", set()),
        ("stale=false", {"Alpha", "Bravo", "Charlie", "Delta"}),
        ("replied=false", {"Charlie"}),
        ("search=Brav", {"Bravo"}),
    ],
)
def test_leads_filters(query, names):
    make_leads()
    got = data(viewer_client().get(f"{BASE}leads/?{query}"))
    assert {r["name"] for r in got["results"]} == names


def test_lead_detail_has_note_events_and_pipeline_fields():
    req = RequestFactory(utm_source="Google", internal_note="Call on Sunday.")
    body = data(viewer_client().get(f"{BASE}leads/{req.reference}/"))
    assert body["internal_note"] == "Call on Sunday." and body["source"] == "google" and "events" in body
    assert viewer_client().get(f"{BASE}leads/FLW-NOPE/").status_code == 404


# --- KPI numbers on fixed fake data -----------------------------------------------------------------------------


def test_kpi_numbers_on_fixed_data():
    make_leads()
    body = data(viewer_client().get(f"{BASE}kpis/"))
    assert body["error"] is False
    stages = {s["value"]: s["count"] for s in body["requests_per_stage"]["stages"]}
    assert stages["pending_review"] == 2 and stages["confirmed"] == 1 and stages["declined"] == 1
    assert stages["completed"] == 0 and body["requests_per_stage"]["total"] == 4
    quotes = {s["value"]: s["count"] for s in body["requests_per_stage"]["quote_stages"]}
    assert quotes == {"none": 1, "sent": 0, "accepted": 2, "lost": 1}
    reply = body["time_to_first_reply"]  # the 40-day-old request is outside the 30-day window
    assert (reply["median_hours"], reply["replied"], reply["waiting"]) == (7.0, 2, 1)
    rates = {r["source"]: r for r in body["win_rate_by_source"]["sources"]}
    assert (rates["google"]["total"], rates["google"]["won"], rates["google"]["lost"], rates["google"]["rate"]) == (
        2,
        1,
        1,
        50,
    )
    assert rates["newsletter"]["rate"] == 100 and rates["direct"]["rate"] is None  # undecided is None, not 0
    # FLW-ADM-12 shared stale rule: Delta is idle 20 days but won (quote accepted), Bravo is declined: none is stale.
    assert body["stale"]["count"] == 0 and body["stale"]["days"] == 7
    for key in ("requests_per_stage", "time_to_first_reply", "win_rate_by_source", "stale"):
        assert body[key]["definition"] and body[key]["period"] and body[key]["as_of"]


def test_kpi_with_no_data_says_none_not_zero_for_the_reply_time():
    body = data(viewer_client().get(f"{BASE}kpis/"))
    assert body["time_to_first_reply"]["median_hours"] is None
    assert body["win_rate_by_source"]["sources"] == []


def test_a_failed_kpi_query_sets_an_error_flag_and_never_returns_zero(monkeypatch, caplog):
    make_leads()

    def boom(*args, **kwargs):
        raise RuntimeError("leak.check@example.test")

    monkeypatch.setattr(pipeline, "first_reply_summary", boom)
    with caplog.at_level(logging.WARNING):
        body = data(viewer_client().get(f"{BASE}kpis/"))
    assert body["error"] is True
    reply = body["time_to_first_reply"]
    assert reply["error"] is True and "median_hours" not in reply and "replied" not in reply and "waiting" not in reply
    assert body["stale"]["error"] is False and body["stale"]["count"] == 0  # the others still answer
    assert "leak.check@example.test" not in caplog.text and "RuntimeError" in caplog.text  # class name only


# --- team and roles ---------------------------------------------------------------------------------------------


def test_team_list_roles_filters_and_mfa_flag():
    owner = OwnerFactory(email="own@example.test")
    staff = StaffFactory(email="stf@example.test", first_name="Sara", last_name="Ali")
    viewer = UserFactory(role="viewer", email="vwr@example.test")
    UserFactory(email="cust@example.test")  # a customer is not team
    gone = StaffFactory(email="gone@example.test")
    gone.soft_delete()
    MfaDevice.objects.create(user=staff, secret="x", confirmed_at=timezone.now())
    MfaDevice.objects.create(user=owner, secret="x")  # pending, not confirmed
    client = as_user(viewer)
    rows = data(client.get(f"{BASE}team/"))["results"]
    assert [r["email"] for r in rows] == ["own@example.test", "stf@example.test", "vwr@example.test"]
    by_email = {r["email"]: r for r in rows}
    assert by_email["stf@example.test"]["mfa_enabled"] is True and by_email["own@example.test"]["mfa_enabled"] is False
    assert by_email["stf@example.test"]["full_name"] == "Sara Ali" and by_email["vwr@example.test"]["role"] == "viewer"
    assert not any("password" in key or "token" in key for key in rows[0])
    assert [r["email"] for r in data(client.get(f"{BASE}team/?role=staff"))["results"]] == ["stf@example.test"]
    assert [r["email"] for r in data(client.get(f"{BASE}team/?mfa_enabled=true"))["results"]] == ["stf@example.test"]
    assert len(data(client.get(f"{BASE}team/?mfa_enabled=false"))["results"]) == 2
    assert [r["email"] for r in data(client.get(f"{BASE}team/?search=sara"))["results"]] == ["stf@example.test"]
    page = data(client.get(f"{BASE}team/?page_size=2&ordering=-email"))
    assert page["count"] == 3 and page["total_pages"] == 2 and page["results"][0]["email"] == "vwr@example.test"
    assert client.get(f"{BASE}team/?role=customer").status_code == 400  # not a team role: refused, not an empty list


# --- audit --------------------------------------------------------------------------------------------------------


def make_audit():
    owner = OwnerFactory(email="boss@example.test")
    staff = StaffFactory(email="work@example.test")
    req = RequestFactory()
    audit.record(
        audit.A.REQUEST_STATUS,
        actor=staff,
        target=req,
        target_id=req.reference,
        before={"status": "a"},
        after={"status": "b"},
    )
    audit.record(audit.A.REQUEST_NOTE, actor=staff, target=req, target_id=req.reference, reason="follow up")
    audit.record(audit.A.LOGIN_FAILED, actor=None, target_type="user", target_id="9", result=audit.R.FAILED)
    audit.record(audit.A.USER_ROLE, actor=owner, target=staff, reason="promoted")
    return owner, staff, req


def test_audit_search_by_lead_actor_action_result_and_time():
    owner, staff, req = make_audit()
    client = as_user(owner)
    everything = data(client.get(f"{BASE}audit/"))
    assert everything["count"] == 4
    row = everything["results"][0]
    for field in (
        "time",
        "actor_label",
        "actor_role",
        "action",
        "action_label",
        "target_type",
        "target_id",
        "result",
        "reason",
    ):
        assert field in row
    assert not {"ip", "user_agent", "before", "after"} & set(row)  # no network or change details in the list
    assert data(client.get(f"{BASE}audit/?request={req.reference}"))["count"] == 2
    assert data(client.get(f"{BASE}audit/?actor=work@"))["count"] == 2
    assert data(client.get(f"{BASE}audit/?action=user.role_change"))["count"] == 1
    assert data(client.get(f"{BASE}audit/?result=failed"))["count"] == 1
    assert data(client.get(f"{BASE}audit/?search=promoted"))["count"] == 1
    today = timezone.localdate().isoformat()
    assert data(client.get(f"{BASE}audit/?time_from={today}&time_to={today}"))["count"] == 4
    assert data(client.get(f"{BASE}audit/?time_to=2000-01-01"))["count"] == 0
    assert data(client.get(f"{BASE}audit/?actor_id={owner.pk}"))["count"] == 1
    assert client.get(f"{BASE}audit/?action=nonsense").status_code == 400


def test_audit_date_range_is_whole_cairo_days_on_a_dst_change_day():
    """The web admin sends plain dates. Egypt moves the clock 00:00 -> 01:00 on Friday 24 April 2026 (UTC+2 -> +3)."""
    from datetime import datetime
    from datetime import timezone as dt_tz

    from apps.audit.models import AuditEntry

    owner = OwnerFactory()
    times = {
        "before": datetime(2026, 4, 23, 21, 59, tzinfo=dt_tz.utc),  # Cairo 23 Apr 23:59 (+2)
        "first": datetime(2026, 4, 23, 22, 0, tzinfo=dt_tz.utc),  # Cairo 24 Apr 01:00 (+3), the first minute
        "last": datetime(2026, 4, 24, 20, 59, tzinfo=dt_tz.utc),  # Cairo 24 Apr 23:59 (+3)
        "after": datetime(2026, 4, 24, 21, 0, tzinfo=dt_tz.utc),  # Cairo 25 Apr 00:00 (+3)
    }
    for label, when in times.items():
        # entries are append-only (no update), so the test creates each one with its time
        AuditEntry.objects.create(
            time=when, action=audit.A.LOGIN_FAILED, result=audit.R.FAILED, target_type="user", target_id=label
        )
    body = data(as_user(owner).get(f"{BASE}audit/?time_from=2026-04-24&time_to=2026-04-24&page_size=100"))
    assert sorted(r["target_id"] for r in body["results"]) == ["first", "last"]
    # a full time with an offset is not what the filter takes: refused, never silently widened
    assert as_user(owner).get(f"{BASE}audit/?time_from=2026-04-24T00:00:00%2B03:00").status_code == 400


def test_audit_pagination_and_order():
    make_audit()
    client = owner_client()
    page = data(client.get(f"{BASE}audit/?page_size=3"))
    assert page["count"] == 4 and page["total_pages"] == 2 and len(page["results"]) == 3
    times = [r["time"] for r in page["results"]]
    assert times == sorted(times, reverse=True)  # newest first
    oldest = data(client.get(f"{BASE}audit/?ordering=time&page_size=1"))["results"][0]
    assert oldest["action"] == "request.status_change"


# --- security -----------------------------------------------------------------------------------------------------


def test_security_overview_counts_and_rules(settings):
    settings.REQUIRE_STAFF_MFA = False
    owner = OwnerFactory()
    staff = StaffFactory()
    MfaDevice.objects.create(user=staff, secret="x", confirmed_at=timezone.now())
    audit.record(audit.A.LOGIN_FAILED, actor=None, result=audit.R.FAILED)
    audit.record(audit.A.LOGIN_FAILED, actor=None, result=audit.R.FAILED)
    audit.record(audit.A.SIGNIN_LOCKED, actor=None)
    body = data(as_user(owner).get(f"{BASE}security/"))
    assert body["error"] is False
    assert body["mfa"] == {**body["mfa"], "team_total": 2, "enrolled": 1, "not_enrolled": 1}
    assert body["last_24_hours"]["failed_sign_ins"] == 2 and body["last_24_hours"]["sign_in_locks"] == 1
    assert (
        body["rules"]["require_staff_mfa"] is False
        and body["rules"]["lockout_attempts"] == settings.LOGIN_LOCKOUT_ATTEMPTS
    )
    assert not any("secret" in str(v).lower() for v in body["mfa"].values())


def test_security_error_flag_when_a_query_fails(monkeypatch):
    import apps.core.staff_api as api

    class Broken:
        @staticmethod
        def filter(*args, **kwargs):
            raise RuntimeError("db down")

    monkeypatch.setattr(api, "AuditEntry", Broken)
    body = data(owner_client().get(f"{BASE}security/"))
    assert (
        body["error"] is True
        and body["last_24_hours"]["error"] is True
        and "failed_sign_ins" not in body["last_24_hours"]
    )
    assert body["mfa"]["error"] is False


# --- settings and engines -----------------------------------------------------------------------------------------


def test_settings_defaults_without_a_row_and_nothing_is_written():
    assert SiteSettings.objects.count() == 0
    body = data(viewer_client().get(f"{BASE}settings/"))["settings"]
    assert body["assistant_enabled"] is True and body["intake_enabled"] is True
    assert body["slot_times"] == ["10:00", "11:00", "12:00", "14:00", "15:00"] and body["booking_horizon_days"] == 90
    assert body["booking_weekdays"] == [0, 1, 2, 3, 6] and body["blocked_days"] == []
    assert SiteSettings.objects.count() == 0  # a read does not create the row


def test_settings_show_stored_values_and_upcoming_blocked_days():
    row = SiteSettings.load()
    row.intake_enabled = False
    row.updated_by = OwnerFactory(email="setter@example.test")
    row.save()
    BlockedDay.objects.create(date=timezone.localdate() + timedelta(days=5), reason="Holiday")
    BlockedDay.objects.create(date=timezone.localdate() - timedelta(days=5), reason="Past")
    body = data(viewer_client().get(f"{BASE}settings/"))["settings"]
    assert body["intake_enabled"] is False and body["updated_by"] == "setter@example.test"
    assert [d["reason"] for d in body["blocked_days"]] == ["Holiday"]


def test_settings_admin_link_is_for_the_owner_only_and_follows_admin_url():
    from django.conf import settings as dj

    link = data(owner_client().get(f"{BASE}settings/"))["settings"]["admin_link"]
    assert link == f"/{dj.ADMIN_URL}leads/sitesettings/"
    for user in (UserFactory(role="viewer"), StaffFactory()):
        assert data(as_user(user).get(f"{BASE}settings/"))["settings"]["admin_link"] is None, user.role


def test_engines_follow_the_contract_shape():
    body = data(viewer_client().get(f"{BASE}engines/"))
    assert body["error"] is False and body["generated_at"]
    assert {e["name"] for e in body["engines"]} >= {"leads", "audit", "analytics"}  # the engine registry (apps/engines)
    for engine in body["engines"]:
        assert set(engine) == {"name", "description", "version", "enabled", "health", "subscribed_events"}
        assert set(engine["health"]) == {"last_ok_at", "last_error"}
        assert engine["health"]["last_ok_at"] and engine["health"]["last_error"] is None


def test_engines_report_a_broken_probe_as_unhealthy_not_ok(monkeypatch):
    from apps.engines import builtin

    def boom(self):
        raise RuntimeError("db down")

    monkeypatch.setattr(builtin.LeadsEngine, "check", boom)
    body = data(viewer_client().get(f"{BASE}engines/"))
    rows = {e["name"]: e for e in body["engines"]}
    assert rows["leads"]["health"]["last_error"] == "RuntimeError"  # class name only; last_ok_at may hold an earlier ok
    assert rows["audit"]["health"]["last_error"] is None


# --- Reviewer round 1 (PR 27) -------------------------------------------------------------------------------------


def test_an_unknown_source_is_refused_not_mapped_to_direct():
    make_leads()
    client = viewer_client()
    assert client.get(f"{BASE}leads/?source=bad%20value!").status_code == 400
    assert client.get(f"{BASE}leads/?source=direct").status_code == 200
    assert client.get(f"{BASE}leads/?source=GOOGLE").status_code == 200


def test_page_size_is_capped_and_ordering_is_a_whitelist():
    for _ in range(3):
        RequestFactory()
    client = viewer_client()
    assert data(client.get(f"{BASE}leads/?page_size=100000"))["count"] == 3  # accepted, but capped at 100 below
    from apps.core.pagination import StandardPagination

    assert StandardPagination.max_page_size == 100
    from apps.core import staff_api

    for view in (staff_api.LeadListView, staff_api.TeamMemberListView, staff_api.AuditListView):
        assert "password" not in view.ordering_fields and "internal_note" not in view.ordering_fields
    default = [r["reference"] for r in data(client.get(f"{BASE}leads/"))["results"]]
    bogus = [r["reference"] for r in data(client.get(f"{BASE}leads/?ordering=internal_note"))["results"]]
    assert bogus == default  # an unknown order field is ignored, not applied
    assert client.get(f"{BASE}leads/?ordering=;drop").status_code == 200


def test_page_size_never_returns_more_than_the_max(settings):
    from apps.core.pagination import StandardPagination

    StandardPagination.max_page_size = 2
    try:
        for _ in range(4):
            RequestFactory()
        body = data(viewer_client().get(f"{BASE}leads/?page_size=50"))
        assert len(body["results"]) == 2 and body["count"] == 4
    finally:
        StandardPagination.max_page_size = 100


def test_list_views_do_not_query_per_row(django_assert_max_num_queries):
    make_leads()
    for i in range(10):
        StaffFactory(email=f"s{i}@example.test")
    owner = OwnerFactory()
    make_audit()
    client = as_user(owner)
    with django_assert_max_num_queries(12):
        assert len(data(client.get(f"{BASE}leads/"))["results"]) >= 4
    with django_assert_max_num_queries(8):
        data(client.get(f"{BASE}team/"))
    with django_assert_max_num_queries(8):
        data(client.get(f"{BASE}audit/"))


def test_query_count_stays_flat_when_rows_grow(django_assert_max_num_queries):
    client = owner_client()
    RequestFactory()
    from django.db import connection
    from django.test.utils import CaptureQueriesContext

    with CaptureQueriesContext(connection) as small:
        client.get(f"{BASE}leads/")
    for _ in range(15):
        RequestFactory()
    with CaptureQueriesContext(connection) as big:
        client.get(f"{BASE}leads/")
    assert len(big) == len(small)  # no query per row


def test_mfa_count_is_one_per_user_and_a_second_device_cannot_exist(settings):
    from django.db import IntegrityError, transaction

    settings.REQUIRE_STAFF_MFA = False
    staff = StaffFactory()
    OwnerFactory()
    MfaDevice.objects.create(user=staff, secret="x", confirmed_at=timezone.now())
    with pytest.raises(IntegrityError), transaction.atomic():
        MfaDevice.objects.create(user=staff, secret="y", confirmed_at=timezone.now())  # one device per user
    body = data(owner_client().get(f"{BASE}security/"))
    assert body["mfa"]["enrolled"] == 1 and body["mfa"]["team_total"] == 3 and body["mfa"]["not_enrolled"] == 2


def test_win_rate_unit_is_documented_and_zero_leads_do_not_divide_by_zero():
    body = data(viewer_client().get(f"{BASE}kpis/"))["win_rate_by_source"]
    assert body["unit"] == "percent" and "0 to 100" in body["definition"] and body["sources"] == []
    RequestFactory(utm_source="google", quote_status="none")  # a lead, but none decided
    rows = data(viewer_client().get(f"{BASE}kpis/"))["win_rate_by_source"]["sources"]
    assert rows[0]["rate"] is None and rows[0]["total"] == 1
    RequestFactory(utm_source="google", quote_status="accepted")
    rows = data(viewer_client().get(f"{BASE}kpis/"))["win_rate_by_source"]["sources"]
    assert rows[0]["rate"] == 100  # a whole percent, not 1.0
