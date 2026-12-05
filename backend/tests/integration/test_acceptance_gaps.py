"""FLW-TST-05 (matrix TST-10, B4-061): gap tests for the acceptance map in docs/ACCEPTANCE_MAP.md.

S-04: the public status lookup cannot be tampered with (changed or another visitor's reference, wrong email,
wildcards, timing, rate limit). S-06: the last owner cannot give up the owner role or delete their own account,
and the refusal is audited; with a second owner both are allowed."""

import json
import statistics
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from unittest.mock import patch

import pytest
from django.conf import settings
from django.contrib import admin as django_admin
from django.core.cache import cache
from django.core.exceptions import PermissionDenied
from django.db import connection, transaction
from django.db.models import QuerySet
from django.test import Client
from django.test import RequestFactory as DjangoRequestFactory
from rest_framework.test import APIClient
from rest_framework_simplejwt.tokens import AccessToken

from apps.accounts.admin import LAST_OWNER_ERROR, OwnerSafeChangeForm, UserAdmin
from apps.accounts.models import LastOwnerError, User
from apps.audit.models import AuditEntry
from tests.factories import PASSWORD, OwnerFactory, RequestFactory, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

V1 = "/api/v1/requests/lookup/"
LEGACY = "/api/request-status"
ORIGIN = {"HTTP_ORIGIN": "http://testserver"}
LOOKUP_LIMIT = 20  # THROTTLE_LOOKUP default "20/hour", per client address, shared by both routes


def lookup(reference, email, url=V1):
    body = json.dumps({"reference": reference, "email": email})
    return APIClient().post(url, data=body, content_type="application/json", **ORIGIN)


def other_hex(reference):
    """The same reference with its last character changed (still a valid shape)."""
    last = reference[-1]
    return reference[:-1] + ("A" if last != "A" else "B")


@pytest.fixture
def mine():
    return RequestFactory(email="first.visitor@example.test", name="First Visitor", organization="First Org")


# --- S-04: status lookup tampering ------------------------------------------------------------------------------


@pytest.mark.parametrize("url", [V1, LEGACY])
def test_the_owner_of_the_request_finds_it(mine, url):
    assert lookup(mine.reference, "FIRST.visitor@example.test", url).status_code == 200


@pytest.mark.parametrize("url", [V1, LEGACY])
def test_tampered_lookups_all_get_the_same_404_and_no_data(mine, url):
    other = RequestFactory(email="second.visitor@example.test")
    attempts = [
        (other_hex(mine.reference), mine.email),  # a changed reference
        (other.reference, mine.email),  # another visitor's reference with my email
        (mine.reference, other.email),  # my reference with another visitor's email
        (mine.reference, "first.visitor@example.tes"),  # a wrong email
        (mine.reference, "first.visitor@example.test.evil"),
        (mine.reference, "first_visitor@example.test"),  # "_" is not a wildcard
        (mine.reference, "%@example.test"),  # "%" is not a wildcard
    ]
    bodies = set()
    for reference, email in attempts:
        response = lookup(reference, email, url)
        assert response.status_code == 404, (reference, email, response.status_code)
        text = response.content.decode()
        for private in (mine.name, mine.organization, mine.email, mine.status, other.email):
            assert private not in text, (reference, email, private)
        bodies.add(text)
    assert len(bodies) == 1  # one answer for every miss: nothing tells which part was wrong


@pytest.mark.parametrize("reference", ["FLW-%", "FLW-________-________", "' OR 1=1 --", "FLW-2026"])
def test_a_reference_that_is_not_the_real_shape_is_refused_before_any_lookup(mine, reference):
    assert lookup(reference, mine.email).status_code == 400


def test_a_signed_in_customer_cannot_read_another_visitors_request_by_lookup(mine):
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {AccessToken.for_user(UserFactory())}")
    body = json.dumps({"reference": mine.reference, "email": "someone.else@example.test"})
    assert client.post(V1, data=body, content_type="application/json").status_code == 404


def test_a_miss_takes_about_as_long_as_a_wrong_email_on_a_real_reference(mine):
    """Enumeration by timing: an unknown reference and a real reference with the wrong email run the same single
    query. Medians of 8 calls each must be within 25 ms (loose, so a busy machine does not fail it)."""

    def median(reference, email):
        cache.clear()  # stay under the lookup limit
        times = []
        for _ in range(8):
            started = time.perf_counter()
            assert lookup(reference, email).status_code == 404
            times.append(time.perf_counter() - started)
        return statistics.median(times)

    unknown = median(other_hex(mine.reference), mine.email)
    wrong_email = median(mine.reference, "wrong.person@example.test")
    assert abs(unknown - wrong_email) < 0.025, (unknown, wrong_email)


def test_the_lookup_limit_holds_across_both_routes_and_also_blocks_the_right_answer(mine):
    for n in range(LOOKUP_LIMIT):
        url = V1 if n % 2 else LEGACY
        assert lookup(other_hex(mine.reference), mine.email, url).status_code == 404, n
    blocked = lookup(mine.reference, mine.email)  # even the right pair, once over the limit
    assert blocked.status_code == 429
    assert mine.status not in blocked.content.decode() and mine.reference not in blocked.content.decode()
    assert lookup(mine.reference, mine.email, LEGACY).status_code == 429


# --- S-06: the last owner ----------------------------------------------------------------------------------------


def bearer(user):
    return {"HTTP_AUTHORIZATION": f"Bearer {AccessToken.for_user(user)}"}


def delete_me(user):
    return APIClient().delete("/api/v1/users/me/", {"password": PASSWORD}, format="json", **bearer(user))


def form_data(user, **changes):
    data = {
        "email": user.email,
        "first_name": user.first_name,
        "last_name": user.last_name,
        "role": user.role,
        "status": user.status,
        "is_active": user.is_active,
        "is_staff": user.is_staff,
        "is_superuser": user.is_superuser,
        "is_deleted": user.is_deleted,
    }
    data.update(changes)
    return {k: v for k, v in data.items() if v is not False}  # an unticked box is simply missing from a form post


def admin_owner(email="only.owner@example.test"):
    """An owner who may edit users in the Django admin (create_superuser sets role owner)."""
    return User.objects.create_superuser(email=email, password=PASSWORD)


def admin_form(user, **changes):
    """The change form exactly as the Django admin builds it (fields from the admin fieldsets)."""
    request = DjangoRequestFactory().get("/")
    request.user = user
    form_class = UserAdmin(User, django_admin.site).get_form(request, obj=user, change=True)
    assert issubclass(form_class, OwnerSafeChangeForm)
    return form_class(data=form_data(user, **changes), instance=user)


def denied(action, user):
    return AuditEntry.objects.filter(action=action, target_id=str(user.pk), result=AuditEntry.Result.DENIED)


def test_is_last_owner_counts_only_active_owners():
    first = OwnerFactory()
    assert first.is_last_owner()
    second = OwnerFactory()
    assert not first.is_last_owner() and not second.is_last_owner()
    second.status = User.Status.SUSPENDED
    second.save()
    assert first.is_last_owner()  # a suspended owner cannot act, so it does not count
    assert not StaffFactory().is_last_owner()


def test_the_last_owner_cannot_delete_their_own_account_and_the_refusal_is_audited():
    owner = OwnerFactory()
    response = delete_me(owner)
    assert response.status_code == 409
    assert "last owner" in response.json()["message"]
    owner.refresh_from_db()
    assert not owner.is_deleted and owner.is_active
    assert denied(AuditEntry.Action.USER_DELETE, owner).count() == 1


def test_with_a_second_owner_an_owner_can_delete_their_own_account():
    owner, second = OwnerFactory(), OwnerFactory()
    assert delete_me(owner).status_code == 200
    owner.refresh_from_db()
    assert owner.is_deleted
    assert second.is_last_owner()  # the second owner is now the only one left, and stays active


@pytest.mark.parametrize(
    "change",
    [
        {"role": "staff"},
        {"role": "viewer"},
        {"role": "customer"},
        {"is_active": False},
        {"status": "suspended"},
        {"is_deleted": True},
    ],
    ids=["to-staff", "to-viewer", "to-customer", "inactive", "suspended", "deleted"],
)
def test_the_last_owner_cannot_drop_the_owner_role_in_the_admin_form(change):
    owner = admin_owner()
    form = admin_form(owner, **change)
    assert not form.is_valid()
    assert LAST_OWNER_ERROR in form.non_field_errors()
    owner.refresh_from_db()
    assert owner.role == "owner" and owner.is_active and not owner.is_deleted
    assert denied(AuditEntry.Action.USER_ROLE, owner).count() == 1


def test_with_a_second_owner_the_role_can_change_in_the_admin_form():
    owner, second = admin_owner(), OwnerFactory()
    assert not second.is_last_owner()  # two owners: neither is the last
    form = admin_form(owner, role="staff")
    assert form.is_valid(), form.errors
    assert not denied(AuditEntry.Action.USER_ROLE, owner).exists()


def test_other_edits_of_the_last_owner_still_save():
    owner = admin_owner()
    form = admin_form(owner, first_name="Renamed")
    assert form.is_valid(), form.errors


def test_the_django_admin_page_refuses_the_last_owner_dropping_their_own_role():
    owner = admin_owner()
    client = Client()
    client.force_login(owner)
    response = client.post(f"/admin/accounts/user/{owner.pk}/change/", form_data(owner, role="staff"))
    assert response.status_code == 200 and LAST_OWNER_ERROR in response.content.decode()  # the form again, no save
    owner.refresh_from_db()
    assert owner.role == "owner"


def test_the_django_admin_delete_of_the_last_owner_is_refused():
    """The admin has no hard delete for anyone (has_delete_permission is False): page, confirm post and the bulk
    action are all refused, and the owner row stays."""
    owner = admin_owner()
    client = Client()
    client.force_login(owner)
    url = f"/admin/accounts/user/{owner.pk}/delete/"
    assert client.get(url).status_code == 403
    assert client.post(url, {"post": "yes"}).status_code == 403
    bulk = client.post(
        "/admin/accounts/user/", {"action": "delete_selected", "_selected_action": [owner.pk], "post": "yes"}
    )
    assert bulk.status_code in (200, 302)  # the action is not offered, so nothing runs
    assert User.objects.filter(pk=owner.pk, is_deleted=False).exists()


# --- S-06 round 1: the guard is atomic and sits in the one delete method ------------------------------------------


def test_soft_delete_itself_refuses_the_last_owner_and_writes_nothing():
    owner = OwnerFactory()
    before = AuditEntry.objects.count()
    with pytest.raises(LastOwnerError):
        owner.soft_delete(actor=StaffFactory())  # any caller, any actor
    owner.refresh_from_db()
    assert not owner.is_deleted and owner.is_active
    assert AuditEntry.objects.count() == before
    OwnerFactory()
    owner.soft_delete()  # with a second owner it goes through
    assert owner.is_deleted


def test_a_refused_self_delete_keeps_the_tokens_valid():
    from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken

    owner = OwnerFactory()
    AccessToken.for_user(owner)
    assert delete_me(owner).status_code == 409
    assert not BlacklistedToken.objects.filter(token__user=owner).exists()


def test_the_owner_rows_are_locked_on_every_path_that_can_remove_an_owner():
    """select_for_update is a no-op on sqlite, so this checks the call is made, inside a transaction, on the owner
    queryset. The real two-writer proof is the Postgres test below."""
    original = QuerySet.select_for_update
    calls = []

    def spy(self, *args, **kwargs):
        assert connection.in_atomic_block, "select_for_update outside a transaction"
        calls.append(self.model)
        return original(self, *args, **kwargs)

    first, second = admin_owner("first.owner@example.test"), admin_owner("second.owner@example.test")
    with patch.object(QuerySet, "select_for_update", spy):
        assert admin_form(first, role="staff").is_valid()  # admin form (clean)
        assert len(calls) == 1
        delete_me(second)  # MeView.delete -> soft_delete
        assert len(calls) == 2
    assert set(calls) == {User}


def test_a_second_owner_demotion_with_a_stale_form_is_refused():
    """Two owners open their own edit form, then each demotes the other. Whichever saves second must be refused,
    because the check reads the owners again under the lock and not the page that was loaded earlier."""
    first, second = admin_owner("first.owner@example.test"), admin_owner("second.owner@example.test")
    form_one = admin_form(first, role="staff")  # first demotes themselves (second is still an owner)
    form_two = admin_form(second, role="staff")  # second demotes themselves, built on the same old state
    assert form_one.is_valid(), form_one.errors
    User.objects.filter(pk=first.pk).update(role="staff")  # first's save lands
    assert not form_two.is_valid()
    assert LAST_OWNER_ERROR in form_two.non_field_errors()
    second.refresh_from_db()
    assert second.role == "owner"
    assert denied(AuditEntry.Action.USER_ROLE, second).count() == 1


def test_save_model_refuses_when_the_form_was_skipped():
    owner = admin_owner()
    request = DjangoRequestFactory().post("/")
    request.user = owner
    owner.role = "staff"
    with pytest.raises(PermissionDenied):
        UserAdmin(User, django_admin.site).save_model(request, owner, None, True)
    assert User.objects.get(pk=owner.pk).role == "owner"


# skipif is decided before any database fixture: a transaction=True test flushes every table at the end, which on
# sqlite would also wipe the rows the migrations create and break later tests. serialized_rollback restores them.
@pytest.mark.skipif("postgresql" not in settings.DATABASES["default"]["ENGINE"], reason="row locks need Postgres")
@pytest.mark.django_db(transaction=True, serialized_rollback=True)
def test_two_owners_demoting_each_other_at_the_same_time_leave_one_owner():
    """Real concurrency; needs Postgres row locks (CI runs Postgres). Each thread demotes a different owner and
    holds its transaction open for a moment. The second must wait for the lock, then see one owner left."""
    one, two = OwnerFactory(), OwnerFactory()
    started = threading.Barrier(2)

    def demote(pk):
        try:
            started.wait(timeout=10)
            with transaction.atomic():
                user = User.objects.get(pk=pk)
                if user.is_last_owner(lock=True):
                    return "refused"
                time.sleep(0.5)  # hold the lock while the other thread tries
                User.objects.filter(pk=pk).update(role=User.Role.STAFF)
                return "done"
        finally:
            connection.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        results = sorted(pool.map(demote, [one.pk, two.pk]))
    assert results == ["done", "refused"]
    assert User.objects.filter(role=User.Role.OWNER).count() == 1
