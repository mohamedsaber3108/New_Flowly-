"""No-store for the staff API: team data must not sit in a browser or proxy cache (FLW-ADM-01)."""

STAFF_API_PREFIX = "/api/v1/admin/"


class StaffApiNoStoreMiddleware:
    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        response = self.get_response(request)
        if request.path.startswith(STAFF_API_PREFIX):
            response["Cache-Control"] = "no-store"
        return response
