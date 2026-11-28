from django.urls import path

from .views import EnginesView

# /api/* (legacy raw-JSON style, same as /api/admin/requests)
legacy_patterns = [
    path("admin/engines", EnginesView.as_view(), name="admin-engines"),
]
