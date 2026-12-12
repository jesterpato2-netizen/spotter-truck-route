"""Canonical risk + recommendation logic (assessment table).

Levels: 0 Low, 1 Moderate, 2 High, 3 Severe, 4 No Travel.
Thresholds (lower bound inclusive, except No Travel rain/snow which is
strictly greater than the Severe upper bound, per the table):
  wind mph:    Low <25, Moderate 25-34, High 35-44, Severe 45-54, No Travel >=55
  rain in/hr:  Low <0.10, Moderate 0.10-0.25, High 0.25-0.50,
               Severe 0.50-1.00, No Travel >1.00
  snow in/hr:  Low <0.5, Moderate 0.5-1.0, High 1.0-2.0,
               Severe 2.0-3.0, No Travel >3.0

Load rules (wind only):
  empty trailer (load == 0 lbs): wind contribution is DOUBLED in route
    scoring ("counts wind risk double"). The displayed wind level itself
    is not inflated; the doubling applies to the weighted score used for
    average-risk comparison. This is the documented interpretation.
  light load (0 < load < 10,000 lbs): wind level raised one step (cap 4).
  heavy load (load > 35,000 lbs): wind level lowered one step (floor 0).
  10,000-35,000 lbs: unchanged.
"""
LEVELS = ["Low", "Moderate", "High", "Severe", "No Travel"]


def _band(value, bounds):
    """bounds: 4 cut points; value < bounds[0] -> 0, etc."""
    for i, b in enumerate(bounds):
        if value < b:
            return i
    return 4


def wind_level(mph):
    return _band(mph, [25, 35, 45, 55])


def rain_level(in_per_hr):
    # No Travel is >1.00, so exactly 1.00 stays Severe.
    if in_per_hr > 1.00:
        return 4
    return _band(in_per_hr, [0.10, 0.25, 0.50, 1.00 + 1e-9])


def snow_level(in_per_hr):
    if in_per_hr > 3.0:
        return 4
    return _band(in_per_hr, [0.5, 1.0, 2.0, 3.0 + 1e-9])


def adjust_wind_level(level, load_lbs):
    if load_lbs == 0:
        return level  # empty: doubling happens in scoring, see below
    if load_lbs < 10_000:
        return min(4, level + 1)
    if load_lbs > 35_000:
        return max(0, level - 1)
    return level


def wind_weight(load_lbs):
    """Empty trailer: wind risk counts double in scoring."""
    return 2.0 if load_lbs == 0 else 1.0


def checkpoint_risk(wind_mph, rain_in_hr, snow_in_hr, load_lbs):
    w_raw = wind_level(wind_mph)
    w = adjust_wind_level(w_raw, load_lbs)
    r = rain_level(rain_in_hr)
    s = snow_level(snow_in_hr)
    level = max(w, r, s)
    # Weighted score: wind counts double for an empty trailer.
    weight = wind_weight(load_lbs)
    score = (w * weight + r + s) / (weight + 2)
    return {
        "level": level,
        "level_name": LEVELS[level],
        "wind_level": w,
        "wind_level_raw": w_raw,
        "rain_level": r,
        "snow_level": s,
        "score": round(score, 4),
    }


def route_summary(checkpoints, duration_hours):
    """checkpoints: list of dicts with level + score."""
    if not checkpoints:
        return {
            "no_travel_count": 0,
            "severe_count": 0,
            "average_risk": 0,
            "max_level": 0,
            "max_level_name": "Low",
            "duration_hours": duration_hours,
        }
    levels = [c["level"] for c in checkpoints]
    return {
        "no_travel_count": sum(1 for x in levels if x == 4),
        "severe_count": sum(1 for x in levels if x == 3),
        "average_risk": round(sum(c["score"] for c in checkpoints) / len(checkpoints), 4),
        "max_level": max(levels),
        "max_level_name": LEVELS[max(levels)],
        "duration_hours": duration_hours,
    }


def recommendation_key(summary):
    """Safest first: no No-Travel, fewest Severe, lowest avg risk, fastest."""
    return (
        1 if summary["no_travel_count"] > 0 else 0,
        summary["no_travel_count"],
        summary["severe_count"],
        summary["average_risk"],
        summary["duration_hours"],
    )


def recommend(summaries):
    """Return index of recommended route."""
    return min(range(len(summaries)), key=lambda i: recommendation_key(summaries[i]))
