"""FLW-AI-01: (1) the current chat message is masked before any AI provider call (matrix AI-05); (2) the console mail
backend never writes a password-reset or verification secret to the log. Only mocked providers; no model is called."""

import json
import logging
import re
from unittest import mock

import pytest
from django.core import mail

from apps.accounts import services as account_services
from apps.core.console_mail import HIDDEN, mask_secret_links
from apps.leads import assistant
from tests.factories import UserFactory

pytestmark = pytest.mark.django_db


@pytest.fixture
def ai_on(settings):
    settings.AI_PROVIDER = "compatible"
    settings.AI_API_URL, settings.AI_API_KEY, settings.AI_MODEL = "https://ai.example/v1/chat", "k", "m"
    settings.ASSISTANT_AI_ENABLED = True
    settings.ASSISTANT_DAILY_LIMIT = 200


def ask(api, message, history=None, language="en"):
    body = {"message": message, "language": language, "history": history or []}
    return api.post("/api/assistant", data=json.dumps(body), content_type="application/json")


def fake_reply():
    fake = mock.Mock(status_code=200)
    fake.json.return_value = {"choices": [{"message": {"content": "A short catalog answer."}}]}
    fake.raise_for_status.return_value = None
    return fake


def sent_to_provider(api, message, history=None):
    with mock.patch("apps.leads.assistant.requests.post", return_value=fake_reply()) as call:
        assert ask(api, message, history=history).status_code == 200
    return call.call_args.kwargs["json"]


# --- 1. the current message -------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "message, private",
    [
        ("Write to me at zainab.hassan@example.test please", "zainab.hassan@example.test"),
        ("Call +20 100 123 4567 tomorrow", "100 123 4567"),
        ("My mobile is 01001234567", "01001234567"),
        ("Phone 0100-123-4567 after five", "0100-123-4567"),
        ("رقمي ٠١٠٠١٢٣٤٥٦٧ للتواصل", "٠١٠٠١٢٣٤٥٦٧"),
        ("هاتفي +٢٠ ١٠٠ ١٢٣ ٤٥٦٧", "١٠٠ ١٢٣ ٤٥٦٧"),
        ("UK office +44 20 7946 0958", "7946 0958"),
        ("Persian digits ۰۱۰۰۱۲۳۴۵۶۷", "۰۱۰۰۱۲۳۴۵۶۷"),
    ],
)
def test_the_provider_receives_the_current_message_masked(api, ai_on, message, private):
    sent = sent_to_provider(api, message)
    last = sent["messages"][-1]
    assert last["role"] == "user"
    assert private not in json.dumps(sent, ensure_ascii=False)
    assert "[email]" in last["content"] or "[number]" in last["content"]


def test_a_message_without_contact_data_is_sent_unchanged(api, ai_on):
    message = "We need an ERP for 3 branches in 2026, budget around 50000, start on 2026-12-01."
    assert sent_to_provider(api, message)["messages"][-1]["content"] == message


def test_the_history_is_still_masked_and_the_last_turn_is_not_doubled(api, ai_on):
    history = [
        {"role": "user", "content": "my email is a.person@example.test"},
        {"role": "assistant", "content": "Thanks."},
        {"role": "user", "content": "call 01001234567"},
    ]
    sent = sent_to_provider(api, "call 01001234567", history=history)
    text = json.dumps(sent)
    assert "a.person@example.test" not in text and "01001234567" not in text
    assert [m["content"] for m in sent["messages"][1:]] == ["my email is [email]", "Thanks.", "call [number]"]


def test_dify_and_bedrock_get_the_masked_message_too(api, settings):
    settings.ASSISTANT_AI_ENABLED, settings.ASSISTANT_DAILY_LIMIT = True, 200
    settings.AI_PROVIDER, settings.DIFY_API_URL, settings.DIFY_API_KEY = "dify", "https://dify.example/v1", "k"
    fake = mock.Mock(status_code=200)
    fake.json.return_value = {"answer": "A short catalog answer."}
    fake.raise_for_status.return_value = None
    with mock.patch("apps.leads.assistant.requests.post", return_value=fake) as call:
        ask(api, "mail me: x.y@example.test or 01001234567")
    assert call.call_args.kwargs["json"]["query"] == "mail me: [email] or [number]"

    settings.AI_PROVIDER, settings.BEDROCK_MODEL_ID = "bedrock", "model-id"
    seen = []
    with mock.patch.object(assistant, "_call_bedrock", lambda system, message, history: seen.append(message) or "ok"):
        with mock.patch.dict(assistant._CALLERS, {"bedrock": assistant._call_bedrock}):
            ask(api, "x.y@example.test")
    assert seen == ["[email]"]


def test_the_guide_path_is_unchanged_and_nothing_is_called_without_ai(api, settings):
    settings.ASSISTANT_AI_ENABLED = False
    with mock.patch("apps.leads.assistant.requests.post") as call:
        body = ask(api, "ERP please, my number is 01001234567").json()
    assert call.call_count == 0
    assert body["source"] == "guide"


def test_the_raw_message_is_never_logged_when_the_provider_fails(api, ai_on, caplog):
    with caplog.at_level(logging.DEBUG):
        with mock.patch("apps.leads.assistant.requests.post", side_effect=RuntimeError("boom")):
            ask(api, "my email is secret.person@example.test and 01001234567")
    assert "secret.person@example.test" not in caplog.text and "01001234567" not in caplog.text


def test_mask_contact_data_helper():
    mask = assistant.mask_contact_data
    assert mask("a@b.co or +20 100 123 4567") == "[email] or [number]"
    assert mask("on 2026-12-01 at 10:00") == "on 2026-12-01 at 10:00"
    assert mask("plain text, 2026, 50000") == "plain text, 2026, 50000"
    assert assistant._redact("x" * 900) == "x" * 500  # the history keeps its length cap
    assert len(mask("y" * 900)) == 900  # the current message is not cut


# --- 2. console mail without secrets ----------------------------------------------------------------------------


def test_mask_secret_links_helper():
    reset = "https://flowly.test/accounts/reset/MQ/c1x2y3-abcdef0123456789/"
    verify = "https://flowly.test/api/v1/auth/verify-email/MQ:1tXyZ:abcDEF123/"
    assert mask_secret_links(f"open {reset} now") == f"open https://flowly.test/accounts/reset/{HIDDEN}/ now"
    assert mask_secret_links(verify) == f"https://flowly.test/api/v1/auth/verify-email/{HIDDEN}/"
    assert mask_secret_links("https://flowly.test/status") == "https://flowly.test/status"


def test_the_console_backend_prints_no_reset_secret(settings, capsys):
    settings.EMAIL_BACKEND = "apps.core.console_mail.EmailBackend"
    user = UserFactory(email="reset.me@example.test")
    assert account_services.send_password_reset(user.email) is True
    out = capsys.readouterr().out
    assert "Reset your Flowly password" in out and f"/accounts/reset/{HIDDEN}/" in out
    uid_and_token = re.findall(r"/accounts/reset/([^/\s\"'<>]+)/([^/\s\"'<>]+)/", out)
    assert uid_and_token == []  # no uid/token pair anywhere, in the text or the HTML part


def test_the_console_backend_prints_no_verification_key(settings, capsys):
    settings.EMAIL_BACKEND = "apps.core.console_mail.EmailBackend"
    user = UserFactory(email="verify.me@example.test", verified=False)
    assert account_services.send_verification_email(user) is True
    out = capsys.readouterr().out
    assert "Verify your Flowly email" in out
    assert f"/auth/verify-email/{HIDDEN}/" in out
    assert re.search(r"/auth/verify-email/(?!\[hidden\])[^/\s\"'<>]+/", out) is None


def test_the_mail_object_is_not_changed_and_other_mail_prints_normally(settings, capsys):
    from django.core.mail import EmailMultiAlternatives

    settings.EMAIL_BACKEND = "apps.core.console_mail.EmailBackend"
    link = "https://flowly.test/accounts/reset/MQ/tok-123/"
    message = EmailMultiAlternatives("Hello", f"text {link}", "from@example.test", ["to@example.test"])
    message.attach_alternative(f"<a href='{link}'>x</a>", "text/html")
    message.send()
    out = capsys.readouterr().out
    assert "tok-123" not in out
    assert message.body == f"text {link}" and link in message.alternatives[0][0]  # the caller's object is untouched
    mail.EmailMessage("Status", "Your request FLW-1 is confirmed.", "f@example.test", ["t@example.test"]).send()
    assert "Your request FLW-1 is confirmed." in capsys.readouterr().out


def test_locmem_and_smtp_still_get_the_real_link(settings):
    settings.EMAIL_BACKEND = "django.core.mail.backends.locmem.EmailBackend"
    user = UserFactory(email="real.link@example.test")
    account_services.send_password_reset(user.email)
    assert re.search(r"/accounts/reset/[^/\s]+/[^/\s]+/", mail.outbox[0].body)
    assert HIDDEN not in mail.outbox[0].body
    from django.core.mail.backends.smtp import EmailBackend as Smtp

    from apps.core.console_mail import EmailBackend as SafeConsole

    assert not issubclass(Smtp, SafeConsole)  # the SMTP backend is Django's own, untouched


def test_settings_never_keep_the_plain_console_backend():
    from pathlib import Path

    from django.conf import settings as django_settings

    folder = Path(django_settings.BASE_DIR) / "config" / "settings"
    for name in ("base.py", "production.py"):
        text = (folder / name).read_text()
        assert 'if EMAIL_BACKEND == "django.core.mail.backends.console.EmailBackend":' in text, name
        assert 'EMAIL_BACKEND = "apps.core.console_mail.EmailBackend"' in text, name
    assert "apps.core.console_mail.EmailBackend" in (folder / "development.py").read_text()


def test_mail_mode_still_says_console_for_the_safe_backend(settings):
    from apps.core.utils import mail_mode

    settings.EMAIL_BACKEND = "apps.core.console_mail.EmailBackend"
    assert mail_mode() == "console"


# --- Reviewer round 1 (PR #40): phone shapes ---------------------------------------------------------------------


@pytest.mark.parametrize(
    "text",
    [
        "meet on 01-12-2026",
        "meet on 12.12.2026",
        "budget 1.500.000 EGP",
        "budget 1,500,000.50",
        "plans for 2026 2027",
        "years 2026, 2027, 2028",
        "slot 2026-12-01 10:00",
        "order 12345678 is eight digits",
        "\u0627\u0644\u0645\u0648\u0639\u062f \u0660\u0661-\u0661\u0662-\u0662\u0660\u0662\u0666",  # Arabic-Indic date
        # the Arabic decimal sign (U+066B) is not a phone separator, so this price stays
        "\u0627\u0644\u0645\u064a\u0632\u0627\u0646\u064a\u0629 \u0661\u066b\u0665\u0660\u0660\u066b\u0660\u0660\u0660",
        "room 3, floor 12, 2026",
    ],
)
def test_dates_prices_years_and_short_numbers_are_not_masked(text):
    assert assistant.mask_contact_data(text) == text


@pytest.mark.parametrize(
    "text, expected",
    [
        ("call 0100/123/4567 today", "call [number] today"),
        ("call 0100,123,4567 today", "call [number] today"),
        ("call 0100-123-4567", "call [number]"),
        ("call 0100.123.4567", "call [number]"),
        ("call 01001234567", "call [number]"),
        ("call +20 100 123 4567", "call [number]"),
        ("call (02) 2345 6789", "call ([number]"),
        ("call +44 20 7946 0958", "call [number]"),
        (
            "\u0627\u062a\u0635\u0644 \u0660\u0661\u0660\u0660/\u0661\u0662\u0663/\u0664\u0665\u0666\u0667",
            "\u0627\u062a\u0635\u0644 [number]",
        ),
        (
            "\u0627\u062a\u0635\u0644 \u0660\u0661\u0660\u0660\u060c\u0661\u0662\u0663\u060c\u0664\u0665\u0666\u0667",
            "\u0627\u062a\u0635\u0644 [number]",
        ),
        (
            "\u0627\u062a\u0635\u0644 \u0660\u0661\u0660\u0660,\u0661\u0662\u0663,\u0664\u0665\u0666\u0667",
            "\u0627\u062a\u0635\u0644 [number]",
        ),
        (
            "\u0627\u062a\u0635\u0644 +\u0662\u0660 \u0661\u0660\u0660 \u0661\u0662\u0663 \u0664\u0665\u0666\u0667",
            "\u0627\u062a\u0635\u0644 [number]",
        ),
        ("on 2026-12-01 call 01001234567", "on 2026-12-01 call [number]"),
        ("nine digits 123456789", "nine digits [number]"),
    ],
)
def test_phone_shapes_are_masked(text, expected):
    assert assistant.mask_contact_data(text) == expected


@pytest.mark.parametrize(
    "hostile",
    [
        "1" * 10000,
        "1 " * 5000,
        "1-" * 5000 + "x",
        ("12/" * 3333) + "x",
        "+" * 5000 + "1" * 5000,
        ("0100," * 2000) + "!",
    ],
)
def test_the_phone_regex_stays_fast_on_long_input(hostile):
    import time

    started = time.perf_counter()
    assistant.mask_contact_data(hostile)
    assistant._redact(hostile)
    assert time.perf_counter() - started < 0.5  # linear: a few milliseconds; backtracking would take minutes


# --- Reviewer round 2 (PR #40): date shapes need a real month and day; "a@b@c.com" ------------------------------


@pytest.mark.parametrize(
    "text, expected",
    [
        ("call 0100-12-3456", "call [number]"),  # 4-digit "year", but 3456 is no day
        ("call 010-0123-4567", "call [number]"),
        ("id 123-45-6789", "id [number]"),  # a 3-digit first part is neither a day nor a year
        ("call 0100.13.3456", "call [number]"),
    ],
)
def test_phones_shaped_like_dates_are_masked(text, expected):
    assert assistant.mask_contact_data(text) == expected


@pytest.mark.parametrize(
    "token, is_date",
    [
        ("2026-12-01", True),
        ("01/12/2026", True),
        ("12/31/2026", True),  # month-day-year
        ("01.12.26", True),
        ("\u0660\u0661-\u0661\u0662-\u0662\u0660\u0662\u0666", True),  # Arabic-Indic 01-12-2026
        ("2026-13-01", False),
        ("2026-12-32", False),
        ("32/13/2026", False),
        ("01/12/202", False),  # 3-digit year
        ("2026-12/01", False),  # mixed separators
        ("0100-12-3456", False),
        ("123-45-6789", False),
    ],
)
def test_is_date_checks_month_day_and_year(token, is_date):
    assert assistant._is_date(token) is is_date


@pytest.mark.parametrize(
    "text",
    [
        "on 2026-12-01",
        "on 01/12/2026",
        "\u0627\u0644\u0645\u0648\u0639\u062f \u0660\u0661-\u0661\u0662-\u0662\u0660\u0662\u0666",
    ],
)
def test_real_dates_stay_visible(text):
    assert assistant.mask_contact_data(text) == text


def test_an_address_after_an_extra_at_sign_is_masked():
    assert assistant.mask_contact_data("write a@b@c.com now") == "write a@[email] now"
    assert "b@c.com" not in assistant.mask_contact_data("x@@y@b@c.com")


@pytest.mark.parametrize(
    "hostile",
    [
        "a" * 10000,
        "a@" * 5000,
        "@" * 10000,
        ("a@" + "b" * 50) * 190,
        "a@" + "b" * 10000,
        ("0100-12-" * 1250) + "x",
    ],
)
def test_the_email_and_date_checks_stay_fast_on_long_input(hostile):
    import time

    started = time.perf_counter()
    assistant.mask_contact_data(hostile)
    assistant._redact(hostile)
    assert time.perf_counter() - started < 0.5  # linear: a few milliseconds; backtracking would take minutes
