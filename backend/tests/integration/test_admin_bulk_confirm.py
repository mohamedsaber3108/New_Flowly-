"""FLW-ADM-10 (matrix ADM-19): bulk actions on requests in the Django admin show a confirm page first (count, scope,
preview of up to 20 rows without email or phone). Confirm carries a signed token bound to the user, the action, the
previewed rows and the count; anything else shows the preview again and changes nothing. Cancel changes nothing.
One bulk audit entry per confirmed action, with the rows really changed. No permanent delete; a viewer gets no bulk
action at all."""

import re
from unittest import mock

import pytest
from django.conf import settings as django_settings
from django.contrib.auth.models import Group, Permission
from django.core import signing
from django.test import Client

from apps.audit.models import AuditEntry
from apps.leads import admin as leads_admin
from apps.leads.admin import PREVIEW_ROWS, TOKEN_MAX_AGE, RequestAdmin
from apps.leads.models import Appointment, Request, RequestEvent
from tests.admin_bulk import confirm, form_of, preview
from tests.factories import AppointmentFactory, RequestFactory, UserFactory

pytestmark = pytest.mark.django_db

ADMIN = f"/{django_settings.ADMIN_URL}"
LIST = f"{ADMIN}leads/request/"
HTML_TAG = re.compile(r'<html lang="([^"]+)" dir="([^"]+)"')


def root():
    return UserFactory(is_staff=True, is_superuser=True)


def client_for(user, **kwargs):
    client = Client(**kwargs)
    client.force_login(user)
    return client


def snapshot():
    return (
        list(Request.objects.order_by("pk").values()),
        RequestEvent.objects.count(),
        AuditEntry.objects.count(),
    )


def bulk_entries():
    return AuditEntry.objects.filter(target_id="bulk")


def post_confirm(client, action, token, ids, url=LIST, across=False):
    data = {"action": action, "index": "0", "select_across": "1" if across else "0", "flowly_token": token}
    return client.post(url, {**data, "_selected_action": [str(i) for i in ids]})


# --- the preview ------------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("action", ["mark_in_review", "mark_confirmed", "mark_declined", "export_csv"])
def test_the_first_post_shows_a_preview_and_changes_nothing(action):
    leads = [RequestFactory(name="Sara Ali", email="sara.private@example.test") for _ in range(3)]
    client = client_for(root())  # signing in writes its own audit entry: take the snapshot after it
    before = snapshot()
    response = preview(client, LIST, action, [r.pk for r in leads])
    assert response.status_code == 200 and response["Content-Type"].startswith("text/html")
    page = response.content.decode()
    assert 'id="flowly-bulk-confirm"' in page and 'id="flowly-bulk-count">3<' in page
    assert "selected rows" in page and "Pending review" in page and ">pending_review<" not in page  # label, not code
    for lead in leads:
        assert lead.reference in page
    assert "sara.private@example.test" not in page and "Sara Ali" not in page
    assert form_of(page)[0] and 'id="flowly-bulk-cancel"' in page
    assert snapshot() == before


def test_cancel_is_a_plain_link_back_and_changes_nothing():
    lead = RequestFactory()
    client = client_for(root())
    before = snapshot()
    page = preview(client, f"{LIST}?status__exact=pending_review", "mark_declined", [lead.pk]).content.decode()
    cancel = re.search(r'<a href="([^"]+)" id="flowly-bulk-cancel"', page).group(1)
    assert cancel.startswith(LIST) and "status__exact=pending_review" in cancel
    assert client.get(cancel.replace("&amp;", "&")).status_code == 200
    assert snapshot() == before


def test_the_preview_shows_at_most_20_rows():
    leads = [RequestFactory() for _ in range(PREVIEW_ROWS + 5)]
    page = preview(client_for(root()), LIST, "mark_in_review", [r.pk for r in leads]).content.decode()
    assert page.count('<bdi dir="ltr">FLW-') == PREVIEW_ROWS
    assert f'id="flowly-bulk-count">{PREVIEW_ROWS + 5}<' in page and "Showing the first 20." in page


def test_zero_matching_rows_hides_confirm_and_says_so():
    page = preview(client_for(root()), LIST, "mark_declined", ["00000000-0000-0000-0000-000000000000"])
    text = page.content.decode()
    assert 'id="flowly-bulk-empty"' in text and 'id="flowly-bulk-confirm-button"' not in text
    assert form_of(text)[0] == ""


# --- confirm ----------------------------------------------------------------------------------------------------------


def test_confirm_applies_and_writes_exactly_one_bulk_audit_entry_with_rows_really_changed():
    leads = [RequestFactory() for _ in range(2)]
    already = RequestFactory(status="confirmed")  # selected, but nothing to change
    user = root()
    client = client_for(user)
    response = confirm(client, f"{LIST}?q=Visitor", "mark_confirmed", [r.pk for r in leads] + [already.pk])
    assert response.status_code == 302
    assert set(Request.objects.values_list("status", flat=True)) == {"confirmed"}
    entry = bulk_entries().get()
    assert entry.actor_id == user.pk
    assert entry.after["bulk_action"] == "mark_confirmed" and entry.after["count"] == 2  # really changed, not 3
    assert entry.after["scope"] == {"selection": "selected rows", "filters": {"search": "[set]"}}
    assert "Visitor" not in str(entry.after) + entry.reason
    # The per-request status entries that services.update_request always writes are kept (one per changed request).
    assert AuditEntry.objects.filter(action="request.status_change").exclude(target_id="bulk").count() == 2


def test_audit_filter_values_are_checked_and_unknown_ones_dropped():
    import django.test

    query = (
        "status__exact=pending_review&kind__exact=contact&created_at__gte=2026-01-31&o=-2.3"
        "&q=sara@example.test&language__exact=sara@example.test&utm_source=Sara%20Ali&email=a@b.c"
    )
    request = django.test.RequestFactory().get(f"{LIST}?{query}")
    assert leads_admin.scope_filters(request) == {
        "status__exact": "pending_review",
        "kind__exact": "contact",
        "created_at__gte": "2026-01-31",
        "o": "-2.3",
        "search": "[set]",
    }
    clean = django.test.RequestFactory().get(f"{LIST}?status__exact=Sara%20Ali&utm_source=Sara%20Ali&evil=1")
    assert leads_admin.scope_filters(clean) == {}  # free text never passes


def test_export_on_confirm_sends_the_csv_and_one_audit_entry_with_rows_written():
    leads = [RequestFactory() for _ in range(2)]
    response = confirm(client_for(root()), LIST, "export_csv", [r.pk for r in leads])
    assert response["Content-Type"].startswith("text/csv")
    entry = bulk_entries().get()
    assert entry.action == "export.requests_csv" and entry.after["count"] == 2


def test_select_across_applies_only_to_the_previewed_filtered_rows():
    RequestFactory(status="pending_review")
    RequestFactory(status="pending_review")
    kept = RequestFactory(status="in_review")
    url = f"{LIST}?status__exact=pending_review"
    client = client_for(root())
    page = preview(client, url, "mark_declined", ["x"], select_across="1")
    assert b'id="flowly-bulk-count">2<' in page.content and b"all matching the filters" in page.content
    token, ids = form_of(page)
    assert len(ids) == 1  # one id is enough for Django; the token binds the rows
    assert post_confirm(client, "mark_declined", token, ids, url=url, across=True).status_code == 302
    assert Request.objects.filter(status="declined").count() == 2
    assert Request.objects.get(pk=kept.pk).status == "in_review"
    assert bulk_entries().get().after["scope"] == {
        "selection": "all matching the filters",
        "filters": {"status__exact": "pending_review"},
    }


def test_select_across_refuses_when_a_new_row_matches_after_the_preview():
    RequestFactory(status="pending_review")
    url = f"{LIST}?status__exact=pending_review"
    client = client_for(root())
    token, ids = form_of(preview(client, url, "mark_declined", ["x"], select_across="1"))
    late = RequestFactory(status="pending_review")  # not in the preview
    before = snapshot()
    response = post_confirm(client, "mark_declined", token, ids, url=url, across=True)
    assert response.status_code == 200 and b'id="flowly-bulk-stale"' in response.content
    assert b'id="flowly-bulk-count">2<' in response.content  # the new preview shows the real set
    assert snapshot() == before and Request.objects.get(pk=late.pk).status == "pending_review"


def test_select_across_refuses_a_token_from_another_filter():
    RequestFactory(status="pending_review")
    client = client_for(root())
    token, ids = form_of(
        preview(client, f"{LIST}?status__exact=pending_review", "mark_declined", ["x"], select_across="1")
    )
    before = snapshot()
    response = post_confirm(client, "mark_declined", token, ids, url=f"{LIST}?kind__exact=discovery", across=True)
    assert b'id="flowly-bulk-stale"' in response.content and snapshot() == before


# --- the token: replay, expiry, wrong user, count change, CSRF ------------------------------------------------------


def test_a_replayed_token_with_a_changed_id_set_is_refused():
    a, b, c = RequestFactory(), RequestFactory(), RequestFactory()
    client = client_for(root())
    token, _ = form_of(preview(client, LIST, "mark_declined", [a.pk, b.pk]))
    before = snapshot()
    for ids in ([a.pk, b.pk, c.pk], [a.pk], [c.pk]):
        response = post_confirm(client, "mark_declined", token, ids)
        assert response.status_code == 200 and b'id="flowly-bulk-stale"' in response.content
    assert snapshot() == before


def test_a_double_submit_of_the_same_confirm_applies_once():
    leads = [RequestFactory() for _ in range(2)]
    client = client_for(root())
    token, ids = form_of(preview(client, LIST, "mark_declined", [r.pk for r in leads]))
    first = post_confirm(client, "mark_declined", token, ids)
    assert first.status_code == 302
    after_first = snapshot()
    second = post_confirm(client, "mark_declined", token, ids)  # same token, same ids, sent again
    assert second.status_code == 200 and b'id="flowly-bulk-stale"' in second.content
    assert snapshot() == after_first
    assert bulk_entries().count() == 1
    assert RequestEvent.objects.filter(status="declined").count() == 2


def test_confirm_locks_the_rows_and_applies_to_the_locked_set():
    lead = RequestFactory()
    client = client_for(root())
    token, ids = form_of(preview(client, LIST, "mark_declined", [lead.pk]))
    with mock.patch("django.db.models.query.QuerySet.select_for_update", autospec=True) as lock:
        lock.side_effect = lambda qs, *a, **k: qs
        assert post_confirm(client, "mark_declined", token, ids).status_code == 302
    assert lock.called


def test_a_token_for_another_action_is_refused():
    lead = RequestFactory()
    client = client_for(root())
    token, ids = form_of(preview(client, LIST, "mark_in_review", [lead.pk]))
    before = snapshot()
    assert b'id="flowly-bulk-stale"' in post_confirm(client, "mark_declined", token, ids).content
    assert snapshot() == before


def test_an_expired_token_is_refused():
    lead = RequestFactory()
    client = client_for(root())
    token, ids = form_of(preview(client, LIST, "mark_declined", [lead.pk]))
    before = snapshot()
    with mock.patch.object(leads_admin, "TOKEN_MAX_AGE", -1):  # as if the 10 minutes had passed
        response = post_confirm(client, "mark_declined", token, ids)
    assert b'id="flowly-bulk-stale"' in response.content and snapshot() == before
    assert TOKEN_MAX_AGE == 600
    signed = signing.loads(token, salt="flowly.leads.bulk.mark_declined", max_age=TOKEN_MAX_AGE)
    assert set(signed) == {"user", "action", "across", "filters", "ids", "count"}  # no personal data in it


def test_a_forged_or_empty_token_is_refused():
    lead = RequestFactory()
    client = client_for(root())
    _, ids = form_of(preview(client, LIST, "mark_declined", [lead.pk]))
    before = snapshot()
    for token in ("", "yes", "abc:def:ghi"):
        assert post_confirm(client, "mark_declined", token, ids).status_code == 200
    assert snapshot() == before


def test_a_token_from_another_user_is_refused():
    lead = RequestFactory()
    token, ids = form_of(preview(client_for(root()), LIST, "mark_declined", [lead.pk]))
    other = client_for(root())
    before = snapshot()
    response = post_confirm(other, "mark_declined", token, ids)
    assert b'id="flowly-bulk-stale"' in response.content and snapshot() == before


def test_a_count_change_between_preview_and_confirm_is_refused():
    a, b = RequestFactory(), RequestFactory()
    client = client_for(root())
    token, ids = form_of(preview(client, LIST, "mark_declined", [a.pk, b.pk]))
    Request.objects.filter(pk=b.pk).delete()  # a row disappears from the database after the preview
    before = snapshot()
    response = post_confirm(client, "mark_declined", token, ids)
    assert b'id="flowly-bulk-stale"' in response.content and b'id="flowly-bulk-count">1<' in response.content
    assert snapshot() == before


def test_confirm_needs_the_csrf_token():
    lead = RequestFactory()
    client = client_for(root(), enforce_csrf_checks=True)
    page = client.get(LIST)
    csrf = re.search(r'name="csrfmiddlewaretoken" value="([^"]+)"', page.content.decode()).group(1)
    shown = client.post(
        LIST, {"action": "mark_declined", "_selected_action": [str(lead.pk)], "csrfmiddlewaretoken": csrf}
    )
    token, ids = form_of(shown)
    before = snapshot()
    without = post_confirm(client, "mark_declined", token, ids)  # no csrfmiddlewaretoken
    assert without.status_code == 403 and snapshot() == before
    data = {
        "action": "mark_declined",
        "index": "0",
        "select_across": "0",
        "flowly_token": token,
        "_selected_action": ids,
        "csrfmiddlewaretoken": csrf,
    }
    assert client.post(LIST, data).status_code == 302
    assert Request.objects.get(pk=lead.pk).status == "declined"


# --- no permanent delete ----------------------------------------------------------------------------------------------


def make_admin_request(user):
    import django.test  # its RequestFactory, not the lead factory of the same name

    request = django.test.RequestFactory().get(LIST)
    request.user = user
    return request


def test_delete_selected_is_never_offered_and_a_post_of_it_is_refused_with_403():
    from django.contrib import admin

    model_admin = admin.site._registry[Request]
    assert isinstance(model_admin, RequestAdmin)
    user = root()
    assert "delete_selected" not in model_admin.get_actions(make_admin_request(user))
    lead = RequestFactory()
    client = client_for(user)
    assert b"delete_selected" not in client.get(LIST).content
    response = client.post(LIST, {"action": "delete_selected", "_selected_action": [str(lead.pk)], "post": "yes"})
    assert response.status_code == 403
    assert client.post(f"{LIST}{lead.pk}/delete/", {"post": "yes"}).status_code == 403
    assert Request.objects.filter(pk=lead.pk).exists()


def test_the_no_delete_rule_does_not_block_deletes_elsewhere_in_the_admin():
    """Nothing cascades into a request (users are SET_NULL; appointments and events hang below a request), so other
    admins can still delete their own rows. An appointment delete works and leaves its request in place."""
    lead = RequestFactory()
    appointment = AppointmentFactory(request=lead, status="canceled")
    client = client_for(root())
    page = client.get(f"{ADMIN}leads/appointment/{appointment.pk}/delete/")
    assert page.status_code == 200
    assert client.post(f"{ADMIN}leads/appointment/{appointment.pk}/delete/", {"post": "yes"}).status_code == 302
    assert not Appointment.objects.filter(pk=appointment.pk).exists()
    assert Request.objects.filter(pk=lead.pk).exists()
    relations = [f for f in Request._meta.get_fields() if f.is_relation and f.many_to_one]
    assert all(f.remote_field.on_delete.__name__ == "SET_NULL" for f in relations)  # no parent can cascade


# --- viewer and Arabic ------------------------------------------------------------------------------------------------


def viewer_client():
    viewer = UserFactory(role="viewer", is_staff=True)
    group = Group.objects.create(name="Everything on leads")
    group.permissions.set(Permission.objects.filter(content_type__app_label="leads"))
    viewer.groups.add(group)
    return client_for(viewer), viewer


def test_a_viewer_gets_no_bulk_actions_and_cannot_post_one():
    from django.contrib import admin

    client, viewer = viewer_client()
    lead = RequestFactory()
    assert admin.site._registry[Request].get_actions(make_admin_request(viewer)) == {}
    assert 'name="action"' not in client.get(LIST).content.decode()
    before = snapshot()
    for action in ("mark_confirmed", "export_csv"):
        response = preview(client, LIST, action, [lead.pk])
        assert not response.get("Content-Type", "").startswith("text/csv")
        assert b'id="flowly-bulk-confirm"' not in response.content
    assert snapshot() == before


def test_the_confirm_page_is_arabic_and_right_to_left():
    lead = RequestFactory()
    response = client_for(root()).post(
        LIST, {"action": "mark_in_review", "_selected_action": [str(lead.pk)]}, HTTP_ACCEPT_LANGUAGE="ar"
    )
    page = response.content.decode()
    found = HTML_TAG.search(page)
    assert found and (found.group(1), found.group(2)) == ("ar", "rtl")
    for arabic in ("الصفوف المحددة", "النطاق", "المرحلة", "بانتظار المراجعة", "تعيين كقيد المراجعة", "تأكيد"):
        assert arabic in page, arabic
    english = client_for(root()).post(LIST, {"action": "mark_in_review", "_selected_action": [str(lead.pk)]})
    assert HTML_TAG.search(english.content.decode()).group(2) == "ltr"
    assert "selected rows" in english.content.decode()


def test_the_arabic_catalogue_is_compiled_and_has_every_entry():
    from pathlib import Path

    folder = Path(leads_admin.__file__).parent / "locale" / "ar" / "LC_MESSAGES"
    po = (folder / "django.po").read_text(encoding="utf-8")
    assert (folder / "django.mo").exists()
    for text in ("selected rows", "all matching the filters", "Scope", "Stage", "Showing the first %(shown)s."):
        assert f'msgid "{text}"' in po
    assert 'msgstr ""\n\nmsgid' not in po.split("\n\n", 1)[1]  # no empty translation after the header
