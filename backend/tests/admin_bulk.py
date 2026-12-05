"""Test helper for the FLW-ADM-10 bulk-action confirm page: preview first, then confirm with the signed token."""

import re

TOKEN_RE = re.compile(r'name="flowly_token" value="([^"]*)"')
IDS_RE = re.compile(r'name="_selected_action" value="([^"]+)"')


def preview(client, url, action, ids, **data):
    return client.post(url, {"action": action, "_selected_action": [str(i) for i in ids], **data})


def form_of(page):
    """The token and the row ids the confirm form would post back."""
    text = page.content.decode() if hasattr(page, "content") else page
    found = TOKEN_RE.search(text)
    return (found.group(1) if found else ""), IDS_RE.findall(text)


def confirm(client, url, action, ids, select_across=False, **extra):
    """Preview, then press Confirm exactly as the page's form does. Returns the confirm response."""
    across = {"select_across": "1"} if select_across else {}
    page = preview(client, url, action, ids, **across)
    token, posted = form_of(page)
    data = {
        "action": action,
        "index": "0",
        "select_across": "1" if select_across else "0",
        "flowly_token": token,
        "_selected_action": posted,
        **extra,
    }
    return client.post(url, data)
