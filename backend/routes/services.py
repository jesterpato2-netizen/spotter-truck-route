"""External free APIs: Nominatim geocoding, OSRM routing, Open-Meteo weather.

All keyless. Unit conversions happen here so risk logic always sees
mph and inches/hour:
  Open-Meteo wind_speed_10m is km/h  -> mph  (x 0.621371)
  Open-Meteo rain is mm/hour         -> in/hr (/ 25.4)
  Open-Meteo snowfall is cm/hour     -> in/hr (/ 2.54)
"""
import json
import math
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

UA = {"User-Agent": "spotter-truck-route/1.0 (take-home assessment)"}
KMH_TO_MPH = 0.621371
MM_TO_IN = 1 / 25.4
CM_TO_IN = 1 / 2.54
M_TO_MI = 0.000621371


class ApiError(Exception):
    pass


def _get_json(url, timeout=30):
    req = urllib.request.Request(url, headers=UA)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except Exception as exc:  # network / HTTP / JSON
        raise ApiError(f"Upstream request failed: {exc}") from exc


def geocode(place):
    q = urllib.parse.urlencode({"format": "json", "limit": 1, "q": place})
    data = _get_json(f"https://nominatim.openstreetmap.org/search?{q}")
    if not data:
        raise ApiError(f"Could not find place: {place!r}. Try adding a state, e.g. 'Chicago, IL'.")
    hit = data[0]
    return {
        "name": hit.get("display_name", place),
        "lat": float(hit["lat"]),
        "lng": float(hit["lon"]),
    }


def fetch_routes(origin, destination):
    coords = f"{origin['lng']},{origin['lat']};{destination['lng']},{destination['lat']}"
    url = (
        f"https://router.project-osrm.org/route/v1/driving/{coords}"
        "?alternatives=3&overview=full&geometries=geojson"
    )
    data = _get_json(url)
    if data.get("code") != "Ok" or not data.get("routes"):
        raise ApiError("No driving route found between those places.")
    routes = []
    for r in data["routes"][:3]:
        geometry = [[lat, lng] for lng, lat in r["geometry"]["coordinates"]]
        routes.append(
            {
                "distance_miles": round(r["distance"] * M_TO_MI, 1),
                "duration_hours": round(r["duration"] / 3600, 2),
                "geometry": geometry,
            }
        )
    return routes


def _haversine_mi(a, b):
    lat1, lng1 = map(math.radians, a)
    lat2, lng2 = map(math.radians, b)
    dlat, dlng = lat2 - lat1, lng2 - lng1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlng / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))


def build_checkpoints(geometry, spacing_miles, duration_hours):
    """Points every `spacing_miles` along the route (+ start and end).

    ETA offset assumes constant average speed over the route.
    """
    if not geometry:
        return []
    total = sum(_haversine_mi(geometry[i], geometry[i + 1]) for i in range(len(geometry) - 1))
    points = [(geometry[0], 0.0)]
    next_at = float(spacing_miles)
    travelled = 0.0
    for i in range(len(geometry) - 1):
        seg = _haversine_mi(geometry[i], geometry[i + 1])
        while seg > 0 and travelled + seg >= next_at:
            frac = (next_at - travelled) / seg
            lat = geometry[i][0] + (geometry[i + 1][0] - geometry[i][0]) * frac
            lng = geometry[i][1] + (geometry[i + 1][1] - geometry[i][1]) * frac
            points.append(([lat, lng], next_at))
            next_at += spacing_miles
        travelled += seg
    if points[-1][1] < total:
        points.append((geometry[-1], total))
    checkpoints = []
    for (lat, lng), mile in points:
        eta_offset = (mile / total * duration_hours) if total > 0 else 0.0
        checkpoints.append(
            {
                "lat": round(lat, 5),
                "lng": round(lng, 5),
                "mile": round(mile, 1),
                "eta_offset_hours": round(eta_offset, 2),
            }
        )
    return checkpoints


def fetch_weather(checkpoints):
    """Hourly forecast (UTC) for every checkpoint in one multi-location call.

    Returns list parallel to checkpoints; each entry is a list of
    {time, wind_mph, rain_in_hr, snow_in_hr} covering past 1 day + 7 days,
    so the 0-48h departure slider can re-evaluate without refetching.
    """
    if not checkpoints:
        return []
    lats = ",".join(str(c["lat"]) for c in checkpoints)
    lngs = ",".join(str(c["lng"]) for c in checkpoints)
    q = urllib.parse.urlencode(
        {
            "latitude": lats,
            "longitude": lngs,
            "hourly": "wind_speed_10m,rain,snowfall",
            "timezone": "UTC",
            "past_days": 1,
            "forecast_days": 7,
        }
    )
    data = _get_json(f"https://api.open-meteo.com/v1/forecast?{q}", timeout=60)
    locations = data if isinstance(data, list) else [data]
    if len(locations) != len(checkpoints):
        raise ApiError("Weather service returned an unexpected number of locations.")
    series = []
    for loc in locations:
        hourly = loc["hourly"]
        rows = []
        for i, t in enumerate(hourly["time"]):
            rows.append(
                {
                    "time": t + "Z",
                    "wind_mph": round((hourly["wind_speed_10m"][i] or 0) * KMH_TO_MPH, 1),
                    "rain_in_hr": round((hourly["rain"][i] or 0) * MM_TO_IN, 3),
                    "snow_in_hr": round((hourly["snowfall"][i] or 0) * CM_TO_IN, 3),
                }
            )
        series.append(rows)
    return series


def weather_at(hourly_rows, when):
    """Nearest hourly row to `when` (aware datetime, UTC)."""
    if not hourly_rows:
        return {"wind_mph": 0, "rain_in_hr": 0, "snow_in_hr": 0, "time": None}
    best, best_delta = None, None
    for row in hourly_rows:
        t = datetime.fromisoformat(row["time"].replace("Z", "+00:00"))
        delta = abs((t - when).total_seconds())
        if best_delta is None or delta < best_delta:
            best, best_delta = row, delta
    return best


def simplify_geometry(geometry, max_points=600):
    if len(geometry) <= max_points:
        return [[round(lat, 5), round(lng, 5)] for lat, lng in geometry]
    step = len(geometry) / max_points
    picked = [geometry[int(i * step)] for i in range(max_points)]
    picked.append(geometry[-1])
    return [[round(lat, 5), round(lng, 5)] for lat, lng in picked]


def trim_hourly(rows, start, end):
    out = []
    for row in rows:
        t = datetime.fromisoformat(row["time"].replace("Z", "+00:00"))
        if start - timedelta(hours=1) <= t <= end + timedelta(hours=1):
            out.append(row)
    return out or rows[:1]
