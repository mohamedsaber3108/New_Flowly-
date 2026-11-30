"""Console mail backend that never writes a sign-in secret to the log (FLW-AI-01).

Django's console backend prints every mail to stdout, which under gunicorn is the application log. Before a mail
provider is set, production uses the console backend, so password-reset and email-verification links (each carries a
one-time secret) would sit in the logs. This backend prints the same mail with those secrets replaced by "[hidden]".
Real sends (SMTP) never go through here.

Masked: the uid and token of /accounts/reset/<uid>/<token>/ and the key of /api/v1/auth/verify-email/<key>/, in the
plain text, every alternative (HTML) and the subject. The mail object passed in is not changed.
"""

import copy
import re

from django.core.mail.backends.console import EmailBackend as DjangoConsoleEmailBackend

HIDDEN = "[hidden]"
_SECRET_LINKS = (
    (re.compile(r"(/accounts/reset/)[^/\s\"'<>]+/[^/\s\"'<>]+(/?)"), rf"\g<1>{HIDDEN}\g<2>"),
    (re.compile(r"(/auth/verify-email/)[^/\s\"'<>]+(/?)"), rf"\g<1>{HIDDEN}\g<2>"),
)


def mask_secret_links(text):
    if not isinstance(text, str):
        return text
    for pattern, replacement in _SECRET_LINKS:
        text = pattern.sub(replacement, text)
    return text


class EmailBackend(DjangoConsoleEmailBackend):
    def write_message(self, message):
        safe = copy.copy(message)
        safe.subject = mask_secret_links(message.subject)
        safe.body = mask_secret_links(message.body)
        alternatives = getattr(message, "alternatives", None)
        if alternatives:
            safe.alternatives = [_masked_alternative(alt) for alt in alternatives]
        return super().write_message(safe)


def _masked_alternative(alt):
    """Django 5.2 keeps (content, mimetype) as a named tuple; older code paths may add plain tuples."""
    if hasattr(alt, "_replace"):
        return alt._replace(content=mask_secret_links(alt.content))
    return (mask_secret_links(alt[0]), *alt[1:])
