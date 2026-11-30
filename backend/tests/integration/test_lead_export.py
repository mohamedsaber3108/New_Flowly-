"""FLW-ADM-09: server CSV export of leads (owner only, reason, audit, formula guard)."""

import csv
import io

import pytest
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.audit.models import AuditEntry
from apps.core import lead_export
from tests.factories import OwnerFactory, RequestFactory, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

URL = "/api/v1/admin/leads/export/"
REASON = "Monthly review of new leads"


def client_for(user):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(user)}")
    return client


def owner_client():
    return client_for(OwnerFactory())


def post(client=None, **body):
    body.setdefault("reason", REASON)
    return (client or owner_client()).post(URL, body, format="json")


def rows(response):
    text = response.content.decode("utf-8")
    assert text.startswith("\ufeff")
    return list(csv.DictReader(io.StringIO(text[1:])))


def test_owner_gets_a_csv_with_a_byte_order_mark_and_no_store():
    RequestFactory(name="Sara Ali", email="sara@example.test")
    response = post()
    assert response.status_code == 200
    assert response["Content-Type"].startswith("text/csv")
    assert response["Cache-Control"] == "no-store"
    assert "attachment" in response["Content-Disposition"]
    data = rows(response)
    assert len(data) == 1 and data[0]["email"] == "sara@example.test"


@pytest.mark.parametrize("role", ["staff", "viewer", "customer"])
def test_only_the_owner_may_export(role):
    user = {"staff": StaffFactory, "viewer": lambda: UserFactory(role="viewer", is_staff=True), "customer": UserFactory}
    RequestFactory()
    response = post(client_for(user[role]()))
    assert response.status_code == 403
    assert response["Cache-Control"] == "no-store"
    assert not AuditEntry.objects.filter(action="export.requests_csv").exists()


def test_anonymous_and_the_shared_key_get_401(settings):
    assert APIClient().post(URL, {"reason": REASON}, format="json").status_code == 401
    settings.ALLOW_SHARED_ADMIN_TOKEN = True
    settings.ADMIN_TOKEN = "k" * 40
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {settings.ADMIN_TOKEN}")
    assert client.post(URL, {"reason": REASON}, format="json").status_code == 401


@pytest.mark.parametrize("reason", [None, "", "    ", "abcd", "x" * 301])
def test_a_reason_of_5_to_300_characters_is_required(reason):
    RequestFactory()
    body = {} if reason is None else {"reason": reason}
    response = owner_client().post(URL, body, format="json")
    assert response.status_code == 400
    assert not AuditEntry.objects.filter(action="export.requests_csv").exists()


def test_the_reason_limits_themselves_are_accepted():
    assert post(reason="abcde").status_code == 200
    assert post(reason="x" * 300).status_code == 200


def test_filters_narrow_the_rows_and_unknown_ones_are_refused():
    RequestFactory(status="confirmed")
    RequestFactory(status="pending_review")
    assert len(rows(post(filters={"status": "confirmed"}))) == 1
    assert post(filters={"nonsense": "1"}).status_code == 400
    assert post(filters={"status": "not-a-status"}).status_code == 400
    assert post(filters={"source": "bad source!"}).status_code == 400


def test_search_filter_works():
    RequestFactory(name="Findable Person")
    RequestFactory(name="Someone Else")
    assert len(rows(post(filters={"search": "findable"}))) == 1


def test_over_the_row_cap_is_a_clear_error_and_nothing_is_written(monkeypatch):
    monkeypatch.setattr(lead_export, "EXPORT_MAX_ROWS", 2)
    for _ in range(3):
        RequestFactory()
    response = post()
    assert response.status_code == 400
    assert "limit is 2" in str(response.json())
    assert not AuditEntry.objects.filter(action="export.requests_csv").exists()
    assert post(filters={"status": "pending_review"}).status_code == 400  # all 3 still match
    monkeypatch.setattr(lead_export, "EXPORT_MAX_ROWS", 3)
    assert post().status_code == 200  # exactly at the cap is fine


def test_one_audit_entry_per_export_without_personal_data():
    RequestFactory(name="Sara Ali", email="sara@example.test", details={"phone": "+201001234567"})
    owner = OwnerFactory()
    response = post(client_for(owner), filters={"status": "pending_review", "search": "sara@example.test"})
    assert response.status_code == 200
    entries = AuditEntry.objects.filter(action="export.requests_csv")
    assert entries.count() == 1
    entry = entries.get()
    assert entry.actor_role == "owner" and entry.actor_id == owner.pk
    assert entry.reason == REASON
    assert entry.after["row_count"] == 1
    assert entry.after["filters"] == {"status": "pending_review", "search": "[set]"}
    text = str(entry.after) + entry.reason
    for private in ("Sara", "sara@example.test", "+201001234567"):
        assert private not in text
    post()
    assert AuditEntry.objects.filter(action="export.requests_csv").count() == 2


def test_if_the_audit_write_fails_no_data_leaves(monkeypatch):
    RequestFactory()

    def boom(*args, **kwargs):
        raise RuntimeError("audit down")

    monkeypatch.setattr(lead_export.audit.AuditEntry.objects, "create", boom)
    response = post()
    assert response.status_code == 500
    assert b"@" not in response.content and "text/csv" not in response["Content-Type"]


@pytest.mark.parametrize("hostile", ["=1+1", "+SUM(A1)", "-2+3", "@cmd", "\tTab", "\rCR"])
def test_formula_guard_on_a_hostile_cell(hostile):
    RequestFactory(name=hostile, organization=hostile, internal_note=hostile, details={"phone": hostile})
    row = rows(post())[0]
    for column in ("name", "organization", "internal_note", "phone"):
        assert row[column] == "'" + hostile


def test_arabic_text_survives():
    RequestFactory(name="سارة علي", organization="شركة النور", internal_note="متابعة غدًا")
    response = post()
    assert "سارة علي".encode("utf-8") in response.content
    row = rows(response)[0]
    assert row["name"] == "سارة علي" and row["internal_note"] == "متابعة غدًا"


def test_a_get_is_not_allowed():
    assert owner_client().get(URL).status_code == 405


# --- review round 1 (PR #33) ----------------------------------------------------------------------------------


def old_csv_safe(value):
    """The guard exactly as it was in apps/leads/admin.py before FLW-ADM-09."""
    text = "" if value is None else str(value)
    return "'" + text if text[:1] in ("=", "+", "-", "@", "\t", "\r") else text


HOSTILE = ["=1+1", "+SUM(A1)", "-2+3", "@cmd", "\tTab", "\rCR", '=HYPERLINK("http://x","y")', "=cmd|' /C calc'!A0"]
HARMLESS = ["", None, "plain", "a=b", "x+y", "user@example.test", "\u0633\u0627\u0631\u0629", 12, "1-2"]


@pytest.mark.parametrize("cell", HOSTILE + HARMLESS)
def test_csv_safe_gives_the_old_answer_for_everything_the_old_guard_handled(cell):
    from apps.core.utils import csv_safe

    assert csv_safe(cell) == old_csv_safe(cell)


@pytest.mark.parametrize("cell", [" =1+1", "  +SUM(A1)", "\u00a0@cmd", "\n=1+1", " \u00a0-2"])
def test_csv_safe_is_stronger_than_the_old_guard(cell):
    from apps.core.utils import csv_safe

    assert old_csv_safe(cell) == cell  # the old guard let these through
    assert csv_safe(cell) == "'" + cell


def test_the_django_admin_export_still_uses_the_same_guard():
    from apps.core.utils import csv_safe
    from apps.leads import admin as leads_admin

    assert leads_admin._csv_safe is csv_safe


def test_the_audit_entry_keeps_only_validated_filter_values():
    from apps.core.lead_export import _audit_filters

    kept = _audit_filters(
        {
            "status": "confirmed",
            "kind": "contact",
            "language": "ar",
            "source": "google",
            "created_from": "2026-01-31",
            "stale": True,
            "search": "sara@example.test",
            "assigned_to": "owner@example.test",
        }
    )
    assert kept == {
        "status": "confirmed",
        "kind": "contact",
        "language": "ar",
        "source": "google",
        "created_from": "2026-01-31",
        "stale": "true",
        "search": "[set]",
        "assigned_to": "[set]",
    }
    dropped = _audit_filters(
        {
            "status": "Sara Ali",
            "language": "sara@example.test",
            "source": "+201001234567",
            "created_to": "call Sara",
            "stale": "maybe",
            "name": "Sara",
            "email": "sara@example.test",
        }
    )
    assert dropped == {}


def test_a_language_filter_that_is_free_text_is_refused():
    RequestFactory()
    assert post(filters={"language": "sara@example.test"}).status_code == 400
    assert not AuditEntry.objects.filter(action="export.requests_csv").exists()


def test_the_audit_row_count_is_the_number_of_rows_in_the_file():
    for _ in range(4):
        RequestFactory()
    response = post()
    assert len(rows(response)) == 4
    assert AuditEntry.objects.get(action="export.requests_csv").after["row_count"] == 4


def _bulk_leads(count):
    from apps.leads.models import Request

    Request.objects.bulk_create(
        Request(
            reference=f"FLW-CAP-{n:05d}",
            kind="contact",
            audience="business",
            name="n",
            email="n@example.test",
            organization="o",
        )
        for n in range(count)
    )


def test_the_real_cap_5000_is_allowed_and_5001_is_refused():
    assert lead_export.EXPORT_MAX_ROWS == 5000
    _bulk_leads(5000)
    response = post()
    assert response.status_code == 200
    assert len(rows(response)) == 5000
    assert AuditEntry.objects.get(action="export.requests_csv").after["row_count"] == 5000
    _bulk_leads_extra()
    refused = post()
    assert refused.status_code == 400
    assert "limit is 5000" in str(refused.json())
    assert AuditEntry.objects.filter(action="export.requests_csv").count() == 1


def _bulk_leads_extra():
    from apps.leads.models import Request

    Request.objects.create(
        reference="FLW-CAP-EXTRA",
        kind="contact",
        audience="business",
        name="n",
        email="n@example.test",
        organization="o",
    )
