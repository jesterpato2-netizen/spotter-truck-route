# Truck Route Safety Planner

Take-home assessment for Spotter Labs. A truck driver enters origin,
destination, departure time and load weight; the app compares up to three
driving routes and scores each one by the weather the truck will actually
meet along the way — wind, rain and snow at checkpoints, evaluated at each
checkpoint's estimated arrival time, not at the current time.

**Stack:** React (Vite) frontend · Django backend · Leaflet/OpenStreetMap map.
**Data (all free, no API keys):** [Nominatim](https://nominatim.openstreetmap.org/)
geocoding, [OSRM](https://router.project-osrm.org/) routing with alternatives,
[Open-Meteo](https://open-meteo.com/) hourly forecast.

## What it does

- Origin / destination / departure / load (lbs) inputs, checkpoint spacing
  selectable at 10 / 25 / 50 miles (default 25).
- Up to 3 route options as cards (distance, drive time, worst risk, average
  risk, severe / no-travel checkpoint counts, per-checkpoint risk strip) with a
  **RECOMMENDED** badge. If OSRM only finds 1–2 routes for a trip, the app
  shows those and says so instead of failing.
- Map with the routes, a risk-coloured heatmap segment between checkpoints,
  and clickable checkpoint markers (mile, ETA, wind/rain/snow, risk level).
  Colours: Low green · Moderate yellow · High orange · Severe red ·
  No Travel purple.
- **0–48h departure slider:** shifts departure and re-colours every checkpoint
  from the cached hourly forecast, so a driver can see whether leaving later
  is safer. Changing the load weight also re-evaluates instantly.

## Risk logic (assessment table)

Levels: Low → Moderate → High → Severe → No Travel. A checkpoint's level is
the worst of its three factors.

| Factor | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind | <25 mph | 25–34 | 35–44 | 45–54 | ≥55 mph |
| Rain | <0.10 in/hr | 0.10–0.25 | 0.25–0.50 | 0.50–1.00 | >1.00 in/hr |
| Snow | <0.5 in/hr | 0.5–1.0 | 1.0–2.0 | 2.0–3.0 | >3.0 in/hr |

Load rules (wind only):

- **Empty trailer (0 lbs):** wind risk counts **double** in route scoring.
  Interpretation, documented here and in code: the displayed wind level is
  unchanged, but wind's contribution to the weighted checkpoint score (used
  for average-risk comparison) is doubled.
- **Light load (<10,000 lbs):** wind level raised one step (capped at No Travel).
- **Heavy load (>35,000 lbs):** wind level lowered one step (floored at Low).
- 10,000–35,000 lbs: unchanged.

Recommendation order: routes with no "No Travel" checkpoints first, then
fewest Severe checkpoints, then lowest average risk, then shortest drive time.

Unit conversions (Open-Meteo defaults are metric): wind km/h → mph,
rain mm/hr → in/hr, snowfall cm/hr → in/hr. Checkpoint ETA assumes constant
average speed along the route; weather is the nearest forecast hour to ETA.

## Architecture — backend and static-demo fallback

The **Django backend is the canonical implementation** of the risk and
recommendation logic (`backend/routes/risk.py`, unit-tested in
`backend/routes/tests.py`). It exposes:

- `GET /api/health/`
- `POST /api/plan/` — `{origin, destination, departure, load_lbs, spacing_miles}`
  → routes with geometry, checkpoints (ETA, weather, hourly forecast window,
  risk), summaries and the recommended route.

The frontend calls the backend when `VITE_API_URL` is set. When it is not set
(e.g. a static Vercel deploy with no running backend), the frontend calls the
same free APIs directly and applies a **JavaScript mirror of the identical
logic** (`frontend/src/lib/risk.js`). This fallback is not Django; it exists so
the hosted demo always works, and the UI states which one computed the result.
Both paths return the same response shape.

## Run locally

Backend (Python 3.11+):

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
python manage.py test routes        # risk/recommendation unit tests
python manage.py runserver 8000
```

Frontend (Node 18+):

```bash
cd frontend
npm install
cp .env.example .env                # set VITE_API_URL=http://localhost:8000 to use Django
npm run dev                         # http://localhost:3000
```

Leave `VITE_API_URL` empty to run the frontend standalone via the JS fallback.
For production frontend build: `npm run build` (output in `frontend/dist`).

## Deploy notes

- Frontend: static Vite build — deploy `frontend/` to Vercel (root directory
  `frontend`, build `npm run build`, output `dist`). No env vars required for
  the demo; set `VITE_API_URL` once a backend is hosted.
- Backend: any Python host, e.g. `gunicorn config.wsgi` from `backend/`
  (gunicorn is in `requirements.txt`). Set `DJANGO_SECRET_KEY`,
  `DJANGO_DEBUG=0`, `DJANGO_ALLOWED_HOSTS` in production.

## Limits

- Forecast horizon: Open-Meteo free forecast covers ~7 days; departures far
  outside that window get the nearest available hour.
- OSRM's public demo server sometimes returns fewer than 3 alternatives
  (e.g. Chicago → Denver returns 2). The app handles this gracefully.
- Checkpoint ETA assumes constant speed; real traffic/rest stops are not modelled.
- Risk thresholds follow the assessment table as provided; they should be
  re-verified against the original assessment PDF before submission.

## AI-tool note

TODO before submission: confirm the assessment's AI-tool instruction in the
original PDF/email and state usage honestly here and in the walkthrough video,
per those instructions.
