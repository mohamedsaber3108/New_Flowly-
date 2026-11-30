"""FLW-ADM-10 (matrix ADM-19): bulk actions on requests in the Django admin show a confirm page first (count, scope,
preview of up to 20 rows without email or phone), Cancel changes nothing, Confirm writes one bulk audit entry, there
is no permanent delete, and a viewer gets no bulk action at all."""

import re

import pytest
from django.conf import settings as django_settings
from django.contrib.auth.models import Group, Permission
from django.test import Client

from apps.audit.models import AuditEntry
from apps.leads.admin import PREVIEW_ROWS, RequestAdmin
from apps.leads.models import Request, RequestEvent
from tests.factories import RequestFactory, UserFactory

pytestmark = pytest.mark.django_db

ADMIN = f"/{django_settings.ADMIN_URL}"
LIST = f"{ADMIN}leads/request/"
HTML_TAG = re.compile(r'<html lang="([^"]+)" dir="([^"]+)"')


def root_client():
    client = Client()
    client.force_login(UserFactory(is_staff=True, is_superuser=True))
    return client


def post_action(client, action, leads, url=LIST, **extra):
    return client.post(url, {"action": action, "_selected_action": [str(r.pk) for r in leads], **extra})


def snapshot():
    return (
        list(Request.objects.order_by("pk").values()),
        RequestEvent.objects.count(),
        AuditEntry.objects.count(),
    )


def bulk_entries():
    return AuditEntry.objects.filter(target_id="bulk")


@pytest.mark.parametrize("action", ["mark_in_review", "mark_confirmed", "mark_declined", "export_csv"])
def test_the_first_post_shows_a_preview_and_changes_nothing(action):
    leads = [RequestFactory(name="Sara Ali", email="sara.private@example.test") for _ in range(3)]
    client = root_client()  # signing in writes its own audit entry: take the snapshot after it
    before = snapshot()
    response = post_action(client, action, leads)
    assert response.status_code == 200
    assert response["Content-Type"].startswith("text/html")  # the confirm page, not a CSV
    page = response.content.decode()
    assert 'id="flowly-bulk-confirm"' in page and 'id="flowly-bulk-count">3<' in page
    assert "selected rows" in page
    for lead in leads:
        assert lead.reference in page
    assert "sara.private@example.test" not in page and "Sara Ali" not in page  # no email, phone or name in preview
    assert 'name="flowly_confirm" value="yes"' in page and 'id="flowly-bulk-cancel"' in page
    assert snapshot() == before  # nothing changed, no audit entry


def test_cancel_is_a_plain_link_back_and_changes_nothing():
    lead = RequestFactory()
    client = root_client()
    before = snapshot()
    page = post_action(client, "mark_declined", [lead], url=f"{LIST}?status__exact=pending_review").content.decode()
    cancel = re.search(r'<a href="([^"]+)" id="flowly-bulk-cancel"', page).group(1)
    assert cancel.startswith(LIST) and "status__exact=pending_review" in cancel  # back to the same filtered list
    assert client.get(cancel.replace("&amp;", "&")).status_code == 200
    assert snapshot() == before
    assert Request.objects.get(pk=lead.pk).status == "pending_review"


def test_confirm_applies_and_writes_exactly_one_bulk_audit_entry():
    leads = [RequestFactory() for _ in range(2)]
    root = UserFactory(is_staff=True, is_superuser=True)
    client = Client()
    client.force_login(root)
    # The search text (a name here) is part of the address; only "[set]" may reach the audit entry.
    response = post_action(client, "mark_confirmed", leads, url=f"{LIST}?q=Visitor", flowly_confirm="yes")
    assert response.status_code == 302  # back to the list
    assert set(Request.objects.values_list("status", flat=True)) == {"confirmed"}
    assert bulk_entries().count() == 1
    entry = bulk_entries().get()
    assert entry.actor_id == root.pk
    assert entry.after["bulk_action"] == "mark_confirmed" and entry.after["count"] == 2
    assert entry.after["scope"] == {"selection": "selected rows", "filters": {"search": "[set]"}}
    assert "Visitor" not in str(entry.after) + entry.reason  # no personal data
    for lead in leads:
        assert lead.email not in str(entry.after)
    # The per-request status entries that services.update_request always writes are kept (one per request).
    assert AuditEntry.objects.filter(action="request.status_change").exclude(target_id="bulk").count() == 2


def test_confirm_on_all_matching_the_filters_uses_the_filters():
    RequestFactory(status="pending_review")
    RequestFactory(status="pending_review")
    kept = RequestFactory(status="in_review")
    client = root_client()
    url = f"{LIST}?status__exact=pending_review"
    page = client.post(url, {"action": "mark_declined", "select_across": "1", "_selected_action": ["x"]}).content
    assert b'id="flowly-bulk-count">2<' in page and b"all matching the filters" in page
    posted = re.findall(rb'name="_selected_action" value="([^"]+)"', page)
    assert len(posted) == 1  # one id is enough when the action covers all matching rows
    done = client.post(
        url,
        {
            "action": "mark_declined",
            "select_across": "1",
            "index": "0",
            "flowly_confirm": "yes",
            "_selected_action": [p.decode() for p in posted],
        },
    )
    assert done.status_code == 302
    assert Request.objects.filter(status="declined").count() == 2
    assert Request.objects.get(pk=kept.pk).status == "in_review"
    entry = bulk_entries().get()
    assert entry.after["scope"] == {
        "selection": "all matching the filters",
        "filters": {"status__exact": "pending_review"},
    }


def test_the_confirm_form_posts_back_the_same_rows():
    leads = [RequestFactory() for _ in range(2)]
    page = post_action(root_client(), "mark_in_review", leads).content.decode()
    posted = re.findall(r'name="_selected_action" value="([^"]+)"', page)
    assert sorted(posted) == sorted(str(r.pk) for r in leads)


def test_the_preview_shows_at_most_20_rows():
    leads = [RequestFactory() for _ in range(PREVIEW_ROWS + 5)]
    page = post_action(root_client(), "mark_in_review", leads).content.decode()
    assert page.count('<bdi dir="ltr">FLW-') == PREVIEW_ROWS
    assert f'id="flowly-bulk-count">{PREVIEW_ROWS + 5}<' in page and "Showing the first 20." in page


def test_export_on_confirm_sends_the_csv_and_one_audit_entry():
    lead = RequestFactory()
    response = post_action(root_client(), "export_csv", [lead], flowly_confirm="yes")
    assert response["Content-Type"].startswith("text/csv") and lead.reference in response.content.decode("utf-8-sig")
    assert bulk_entries().filter(action="export.requests_csv").count() == 1


def make_admin_request(user):
    import django.test  # its RequestFactory, not the lead factory of the same name

    request = django.test.RequestFactory().get(LIST)
    request.user = user
    return request


def test_delete_selected_is_never_offered_and_delete_is_refused():
    from django.contrib import admin

    model_admin = admin.site._registry[Request]
    assert isinstance(model_admin, RequestAdmin)
    root = UserFactory(is_staff=True, is_superuser=True)
    assert "delete_selected" not in model_admin.get_actions(make_admin_request(root))
    lead = RequestFactory()
    client = Client()
    client.force_login(root)
    assert b"delete_selected" not in client.get(LIST).content
    response = client.post(LIST, {"action": "delete_selected", "_selected_action": [str(lead.pk)], "post": "yes"})
    assert response.status_code in (200, 302)
    assert client.post(f"{LIST}{lead.pk}/delete/", {"post": "yes"}).status_code == 403
    assert Request.objects.filter(pk=lead.pk).exists()


def viewer_client():
    viewer = UserFactory(role="viewer", is_staff=True)
    group = Group.objects.create(name="Everything on leads")
    group.permissions.set(Permission.objects.filter(content_type__app_label="leads"))
    viewer.groups.add(group)
    client = Client()
    client.force_login(viewer)
    return client, viewer


def test_a_viewer_gets_no_bulk_actions_and_cannot_post_one():
    from django.contrib import admin

    client, viewer = viewer_client()
    lead = RequestFactory()
    assert admin.site._registry[Request].get_actions(make_admin_request(viewer)) == {}
    page = client.get(LIST).content.decode()
    assert 'name="action"' not in page
    before = snapshot()
    for action in ("mark_confirmed", "export_csv"):
        response = post_action(client, action, [lead], flowly_confirm="yes")
        assert not response.get("Content-Type", "").startswith("text/csv")
    assert snapshot() == before


def test_the_confirm_page_is_right_to_left_in_arabic():
    lead = RequestFactory()
    response = root_client().post(
        LIST, {"action": "mark_in_review", "_selected_action": [str(lead.pk)]}, HTTP_ACCEPT_LANGUAGE="ar"
    )
    found = HTML_TAG.search(response.content.decode())
    assert found and (found.group(1), found.group(2)) == ("ar", "rtl")
    english = post_action(root_client(), "mark_in_review", [lead])
    assert HTML_TAG.search(english.content.decode()).group(2) == "ltr"
