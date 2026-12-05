"""FLW-ADM-11: git sha in /health/ and the staff health endpoint."""

import os
import time

import pytest
from rest_framework.test import APIClient

from apps.core import health_api
from tests.factories import OwnerFactory, StaffFactory, UserFactory

pytestmark = pytest.mark.django_db

URL = "/api/v1/admin/health/"
SHA = "0123456789abcdef0123456789abcdef01234567"
SECRET_WORDS = ("secret", "password", "token", "key", "host", "path", "dir", "database_url")


def ViewerFactory():  # noqa: N802 - same call style as the other factories
    return UserFactory(role="viewer", is_staff=True)


@pytest.fixture(autouse=True)
def _fresh_sha():
    health_api.git_sha.cache_clear()
    yield
    health_api.git_sha.cache_clear()


def as_user(user):
    client = APIClient()
    client.force_authenticate(user)
    return client


def set_age(path, hours):
    stamp = time.time() - hours * 3600
    os.utime(path, (stamp, stamp))


# --- public /health/ -----------------------------------------------------------------------------------------------


def test_public_health_shows_the_short_sha_from_the_env_value(settings):
    settings.FLOWLY_GIT_SHA = SHA
    body = APIClient().get("/health/").json()["data"]
    assert body["git_sha"] == SHA[:7]
    assert body["status"] == "ok"


def test_public_health_has_only_safe_keys_and_no_secret_looking_text(settings):
    settings.FLOWLY_GIT_SHA = SHA
    body = APIClient().get("/health/").json()["data"]
    assert set(body) == {"status", "database", "mail", "git_sha"}
    text = str(body).lower()
    assert not any(word in text for word in SECRET_WORDS)
    assert "/" not in text


def test_a_bad_sha_value_is_unknown_not_echoed(settings, tmp_path):
    settings.FLOWLY_GIT_SHA = "../../etc/passwd"
    settings.BASE_DIR = tmp_path / "backend"  # no .git next to it
    assert APIClient().get("/health/").json()["data"]["git_sha"] == "unknown"


def test_the_sha_falls_back_to_git_head(settings, tmp_path):
    git = tmp_path / ".git"
    (git / "refs" / "heads").mkdir(parents=True)
    (git / "HEAD").write_text("ref: refs/heads/main\n")
    (git / "refs" / "heads" / "main").write_text(SHA + "\n")
    settings.FLOWLY_GIT_SHA = ""
    settings.BASE_DIR = tmp_path / "backend"
    assert health_api.git_sha() == SHA[:7]


def test_a_ref_that_leaves_the_git_folder_is_not_followed(settings, tmp_path):
    git = tmp_path / ".git"
    git.mkdir()
    (git / "HEAD").write_text("ref: refs/../../outside\n")
    (tmp_path / "outside").write_text(SHA)
    settings.FLOWLY_GIT_SHA = ""
    settings.BASE_DIR = tmp_path / "backend"
    assert health_api.git_sha() == "unknown"


# --- staff endpoint: who may read ----------------------------------------------------------------------------------


@pytest.mark.parametrize("factory", [OwnerFactory, StaffFactory, ViewerFactory])
def test_owner_staff_and_viewer_can_read(factory):
    response = as_user(factory()).get(URL)
    assert response.status_code == 200
    assert response["Cache-Control"] == "no-store"


def test_anonymous_is_401_and_a_customer_is_403_both_no_store():
    anonymous = APIClient().get(URL)
    assert anonymous.status_code == 401
    assert anonymous["Cache-Control"] == "no-store"
    customer = as_user(UserFactory()).get(URL)
    assert customer.status_code == 403
    assert customer["Cache-Control"] == "no-store"


def test_the_shared_admin_key_is_refused_even_when_switched_on(settings):
    settings.ALLOW_SHARED_ADMIN_TOKEN = True
    settings.ADMIN_TOKEN = "k" * 40
    client = APIClient()
    client.credentials(HTTP_AUTHORIZATION=f"Bearer {settings.ADMIN_TOKEN}")
    assert client.get(URL).status_code == 401


def test_it_is_read_only():
    assert as_user(OwnerFactory()).post(URL, {}, format="json").status_code == 405
    assert as_user(ViewerFactory()).post(URL, {}, format="json").status_code == 403


# --- staff endpoint: values ----------------------------------------------------------------------------------------


def test_unset_values_are_unknown(settings, tmp_path):
    settings.FLOWLY_GIT_SHA = ""
    settings.BASE_DIR = tmp_path / "backend"
    settings.FLOWLY_BACKUP_STAMP = ""
    settings.AUDIT_EXPORT_DIR = str(tmp_path / "missing")
    body = as_user(OwnerFactory()).get(URL).json()["data"]
    assert body["git_sha"] == "unknown"
    assert body["backup_age_hours"] == "unknown"
    assert body["audit_export_age_hours"] == "unknown"


def test_a_missing_backup_file_and_an_empty_export_folder_are_unknown(settings, tmp_path):
    settings.FLOWLY_BACKUP_STAMP = str(tmp_path / "no-such-file")
    settings.AUDIT_EXPORT_DIR = str(tmp_path)
    body = as_user(StaffFactory()).get(URL).json()["data"]
    assert body["backup_age_hours"] == "unknown"
    assert body["audit_export_age_hours"] == "unknown"


def test_ages_come_from_the_files(settings, tmp_path):
    stamp = tmp_path / "backup.stamp"
    stamp.write_text("ok")
    set_age(stamp, 5)
    exports = tmp_path / "exports"
    exports.mkdir()
    old, new = exports / "audit-2026-01-01.jsonl", exports / "audit-2026-01-02.jsonl"
    old.write_text("x")
    new.write_text("x")
    set_age(old, 50)
    set_age(new, 2)
    settings.FLOWLY_GIT_SHA = SHA
    settings.FLOWLY_BACKUP_STAMP = str(stamp)
    settings.AUDIT_EXPORT_DIR = str(exports)
    body = as_user(OwnerFactory()).get(URL).json()["data"]
    assert body["git_sha"] == SHA[:7]
    assert body["backup_age_hours"] == pytest.approx(5, abs=0.1)
    assert body["audit_export_age_hours"] == pytest.approx(2, abs=0.1)


def test_only_the_export_files_count_for_the_export_age(settings, tmp_path):
    export = tmp_path / "audit-2026-01-01.jsonl"
    export.write_text("x")
    set_age(export, 30)
    for name in ("audit-2026-01-01.jsonl.sha256", "notes.txt", "audit-latest.jsonl", "backup.dump"):
        other = tmp_path / name
        other.write_text("x")
        set_age(other, 1)  # newer, but not an export file
    settings.AUDIT_EXPORT_DIR = str(tmp_path)
    body = as_user(OwnerFactory()).get(URL).json()["data"]
    assert body["audit_export_age_hours"] == pytest.approx(30, abs=0.1)


def test_a_folder_with_only_other_files_is_unknown(settings, tmp_path):
    (tmp_path / "audit-2026-01-01.jsonl.sha256").write_text("x")
    settings.AUDIT_EXPORT_DIR = str(tmp_path)
    assert as_user(OwnerFactory()).get(URL).json()["data"]["audit_export_age_hours"] == "unknown"


def test_a_file_dated_in_the_future_is_unknown_not_zero(settings, tmp_path):
    stamp = tmp_path / "backup.stamp"
    stamp.write_text("ok")
    set_age(stamp, -5)  # 5 hours ahead of the clock
    export = tmp_path / "audit-2026-01-01.jsonl"
    export.write_text("x")
    set_age(export, -1)
    settings.FLOWLY_BACKUP_STAMP = str(stamp)
    settings.AUDIT_EXPORT_DIR = str(tmp_path)
    body = as_user(OwnerFactory()).get(URL).json()["data"]
    assert body["backup_age_hours"] == "unknown"
    assert body["audit_export_age_hours"] == "unknown"


@pytest.mark.parametrize(
    "backend, mode",
    [
        ("django.core.mail.backends.smtp.EmailBackend", "smtp"),
        ("django.core.mail.backends.console.EmailBackend", "console"),
        ("django.core.mail.backends.locmem.EmailBackend", "console"),
        ("django.core.mail.backends.dummy.EmailBackend", "off"),
    ],
)
def test_mail_mode_names(settings, backend, mode):
    settings.EMAIL_BACKEND = backend
    assert as_user(OwnerFactory()).get(URL).json()["data"]["mail_mode"] == mode


def test_the_answer_has_no_secret_or_path(settings, tmp_path):
    settings.EMAIL_HOST = "smtp.example.test"
    settings.EMAIL_HOST_PASSWORD = "hunter2-hunter2"
    settings.FLOWLY_BACKUP_STAMP = str(tmp_path / "stamp")
    settings.AUDIT_EXPORT_DIR = str(tmp_path)
    body = as_user(OwnerFactory()).get(URL).json()["data"]
    assert set(body) == {"git_sha", "mail_mode", "backup_age_hours", "audit_export_age_hours", "generated_at"}
    text = str(body)
    assert "hunter2" not in text and "example.test" not in text and str(tmp_path) not in text
