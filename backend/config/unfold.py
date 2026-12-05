"""django-unfold admin theme configuration (imported by settings/base.py).

Colours follow the Flowly brand (frontend/app/globals.css): accent #ed541d is primary-500, the action colour
#ce4816 (white label) is primary-600. This Unfold version expects oklch() values.
"""

from django.templatetags.static import static
from django.urls import reverse_lazy


def idle_warning_script(request):
    """The notice before the idle sign-out (apps/security/middleware.py). The limit and the keep-alive address are
    passed in the query string so the script follows ADMIN_SESSION_IDLE_SECONDS."""
    from django.conf import settings
    from django.templatetags.static import static
    from django.urls import reverse

    return (
        f"{static('security/admin-idle.js')}?idle={settings.ADMIN_SESSION_IDLE_SECONDS}&ping={reverse('admin:index')}"
    )


UNFOLD = {
    "SITE_TITLE": "Flowly Admin",
    "SITE_HEADER": "Flowly",
    "SITE_SUBHEADER": "Requests & operations",
    "SITE_URL": "/",
    "SITE_ICON": None,
    # Same icon as the public site, so browsers do not fall back to a missing /favicon.ico.
    "SITE_FAVICONS": [{"rel": "icon", "sizes": "any", "type": "image/svg+xml", "href": lambda request: "/favicon.svg"}],
    "SITE_SYMBOL": "water",
    "SHOW_HISTORY": True,
    "SHOW_VIEW_ON_SITE": False,
    "DASHBOARD_CALLBACK": "apps.core.dashboard.dashboard_callback",
    # One CSS file with the brand values as variables (backend/static/flowly/admin-theme.css).
    "STYLES": [lambda request: static("flowly/admin-theme.css")],
    "SCRIPTS": [idle_warning_script],
    # Hex in the comments; oklch is what this Unfold version expects. 600 is the action colour with a white label.
    "COLORS": {
        "primary": {
            "50": "oklch(95.8% .021 56)",  # #fdeee4
            "100": "oklch(92.9% .026 60)",  # #f5e4d7 peach
            "200": "oklch(91.2% .051 51)",  # #ffd9c4
            "300": "oklch(84% .096 57)",  # #fbbb8c
            "400": "oklch(74.8% .16 43)",  # #ff8753 accent on dark
            "500": "oklch(64.7% .198 38)",  # #ed541d site accent
            "600": "oklch(58.2% .179 38)",  # #ce4816 action
            "700": "oklch(54% .175 37)",  # #be3b0e
            "800": "oklch(50.1% .143 40)",  # #a43f16
            "900": "oklch(38.6% .13 35)",  # #7a1f05
            "950": "oklch(28.1% .085 39)",  # #4a1503
        },
        # cream and sage surfaces, charcoal text (light); deep green-charcoal surfaces (dark)
        "base": {
            "50": "oklch(97.3% .008 91)",  # #f8f6f0 cream page
            "100": "oklch(94.1% .013 126)",  # #e9ede4 sage
            "200": "oklch(90% .013 111)",  # #dedfd5 line
            "300": "oklch(82.2% .015 115)",  # #c4c6bb
            "400": "oklch(68.8% .016 115)",  # #9a9c91
            "500": "oklch(55.6% .012 113)",  # #73746c muted
            "600": "oklch(46.8% .011 113)",  # #5a5b54
            "700": "oklch(42% .017 129)",  # #4a4f45
            "800": "oklch(37.2% .021 137)",  # #3b4338
            "900": "oklch(26.5% .015 137)",  # #222720
            "950": "oklch(22.5% .01 145)",  # #191d19
        },
        "font": {
            "subtle-light": "var(--color-base-500)",
            "subtle-dark": "oklch(76.5% .019 127)",  # #afb5a8
            "default-light": "var(--color-base-600)",
            "default-dark": "oklch(84.4% .017 125)",  # #c9cec2
            "important-light": "oklch(28.2% .009 116)",  # #292a25 charcoal
            "important-dark": "oklch(95.8% .011 90)",  # #f4f1e9
        },
    },
    "SIDEBAR": {
        "show_search": True,
        "show_all_applications": False,
        "navigation": [
            {
                "title": "Overview",
                "items": [
                    {"title": "Dashboard", "icon": "dashboard", "link": reverse_lazy("admin:index")},
                ],
            },
            {
                "title": "Requests",
                "items": [
                    {"title": "Requests", "icon": "inbox", "link": reverse_lazy("admin:leads_request_changelist")},
                    {
                        "title": "Appointments",
                        "icon": "event",
                        "link": reverse_lazy("admin:leads_appointment_changelist"),
                    },
                    {
                        "title": "Request events",
                        "icon": "history",
                        "link": reverse_lazy("admin:leads_requestevent_changelist"),
                    },
                    {
                        "title": "Assistant log",
                        "icon": "chat",
                        "link": reverse_lazy("admin:leads_assistantmessage_changelist"),
                    },
                ],
            },
            {
                "title": "Settings",
                "items": [
                    {
                        "title": "Site settings",
                        "icon": "tune",
                        "link": reverse_lazy("admin:leads_sitesettings_changelist"),
                    },
                    {
                        "title": "Blocked days",
                        "icon": "event_busy",
                        "link": reverse_lazy("admin:leads_blockedday_changelist"),
                    },
                ],
            },
            {
                "title": "People",
                "items": [
                    {"title": "Users", "icon": "person", "link": reverse_lazy("admin:accounts_user_changelist")},
                    {
                        "title": "Email addresses",
                        "icon": "mail",
                        "link": reverse_lazy("admin:account_emailaddress_changelist"),
                    },
                ],
            },
        ],
    },
    "TABS": [],
}
