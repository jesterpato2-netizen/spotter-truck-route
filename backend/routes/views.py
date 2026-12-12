import json
from datetime import datetime, timedelta, timezone

from django.http import JsonResponse
from django.views.decorators.csrf import csrf_exempt
from django.views.decorators.http import require_GET, require_POST

from .risk import checkpoint_risk, recommend, route_summary
from .services import (
    ApiError,
    build_checkpoints,
    fetch_routes,
    fetch_weather,
    geocode,
    simplify_geometry,
    trim_hourly,
    weather_at,
)


@require_GET
def health(_request):
    return JsonResponse({"status": "ok", "service": "spotter-truck-route-backend"})


@csrf_exempt
@require_POST
def plan(request):
    try:
        body = json.loads(request.body or "{}")
    except json.JSONDecodeError:
        return JsonResponse({"error": "Request body must be JSON."}, status=400)

    origin_q = (body.get("origin") or "").strip()
    destination_q = (body.get("destination") or "").strip()
    if not origin_q or not destination_q:
        return JsonResponse({"error": "Origin and destination are required."}, status=400)
    try:
        load_lbs = float(body.get("load_lbs", 20000))
        spacing = int(body.get("spacing_miles", 25))
        offset_hours = float(body.get("offset_hours", 0))
    except (TypeError, ValueError):
        return JsonResponse({"error": "load_lbs, spacing_miles and offset_hours must be numbers."}, status=400)
    if load_lbs < 0:
        return JsonResponse({"error": "Load cannot be negative."}, status=400)
    if spacing not in (10, 25, 50):
        return JsonResponse({"error": "spacing_miles must be 10, 25 or 50."}, status=400)
    if not 0 <= offset_hours <= 48:
        return JsonResponse({"error": "offset_hours must be between 0 and 48."}, status=400)

    raw_departure = body.get("departure")
    try:
        departure = (
            datetime.fromisoformat(str(raw_departure).replace("Z", "+00:00"))
            if raw_departure
            else datetime.now(timezone.utc)
        )
    except ValueError:
        return JsonResponse({"error": "departure must be an ISO datetime."}, status=400)
    if departure.tzinfo is None:
        departure = departure.replace(tzinfo=timezone.utc)
    departure = departure.astimezone(timezone.utc) + timedelta(hours=offset_hours)

    try:
        origin = geocode(origin_q)
        destination = geocode(destination_q)
        raw_routes = fetch_routes(origin, destination)
    except ApiError as exc:
        return JsonResponse({"error": str(exc)}, status=502)

    routes = []
    summaries = []
    for idx, raw in enumerate(raw_routes):
        checkpoints = build_checkpoints(raw["geometry"], spacing, raw["duration_hours"])
        try:
            weather_series = fetch_weather(checkpoints)
        except ApiError as exc:
            return JsonResponse({"error": str(exc)}, status=502)
        window_start = departure
        window_end = departure + timedelta(hours=48 + raw["duration_hours"] + 1)
        evaluated = []
        for cp, rows in zip(checkpoints, weather_series):
            eta = departure + timedelta(hours=cp["eta_offset_hours"])
            wx = weather_at(rows, eta)
            risk = checkpoint_risk(wx["wind_mph"], wx["rain_in_hr"], wx["snow_in_hr"], load_lbs)
            evaluated.append(
                {
                    **cp,
                    "eta": eta.isoformat(),
                    "weather": wx,
                    "hourly": trim_hourly(rows, window_start, window_end),
                    **risk,
                }
            )
        summary = route_summary(evaluated, raw["duration_hours"])
        summaries.append(summary)
        routes.append(
            {
                "id": idx,
                "distance_miles": raw["distance_miles"],
                "duration_hours": raw["duration_hours"],
                "geometry": simplify_geometry(raw["geometry"]),
                "checkpoints": evaluated,
                "summary": summary,
            }
        )

    recommended = recommend(summaries) if summaries else None
    for route in routes:
        route["recommended"] = route["id"] == recommended
    return JsonResponse(
        {
            "origin": origin,
            "destination": destination,
            "departure": departure.isoformat(),
            "load_lbs": load_lbs,
            "spacing_miles": spacing,
            "routes": routes,
            "recommended_route_id": recommended,
            "source": "django-backend",
        }
    )
