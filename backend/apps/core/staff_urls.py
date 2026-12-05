from django.urls import path

from . import staff_api as v
from .lead_export import LeadExportView
from .stale_leads import StaleLeadListView

# /api/v1/admin/... read-only staff API for the web admin (FLW-ADM-01)
staff_patterns = [
    path("admin/leads/", v.LeadListView.as_view(), name="staff-leads"),
    path("admin/leads/export/", LeadExportView.as_view(), name="staff-leads-export"),  # FLW-ADM-09, before <reference>
    path("admin/leads/stale/", StaleLeadListView.as_view(), name="staff-leads-stale"),  # FLW-ADM-12, before <reference>
    path("admin/leads/<str:reference>/", v.LeadDetailView.as_view(), name="staff-lead-detail"),
    path("admin/kpis/", v.KpiView.as_view(), name="staff-kpis"),
    path("admin/team/", v.TeamMemberListView.as_view(), name="staff-team"),
    path("admin/audit/", v.AuditListView.as_view(), name="staff-audit"),
    path("admin/security/", v.SecurityOverviewView.as_view(), name="staff-security"),
    path("admin/settings/", v.SettingsView.as_view(), name="staff-settings"),
    path("admin/engines/", v.EnginesView.as_view(), name="staff-engines"),
    path("admin/flags/", v.FlagsView.as_view(), name="staff-flags"),
]
