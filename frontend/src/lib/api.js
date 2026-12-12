// Data layer. If VITE_API_URL is set, the Django backend does the work.
// Otherwise this module calls the same free APIs directly and applies the
// JS mirror of the risk logic (lib/risk.js), so a static deploy still works.
// The response shape is identical either way; `source` says which ran.
import { evaluateAtOffset } from "./risk.js";

const API_URL = import.meta.env.VITE_API_URL?.replace(/\/$/, "");

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Request failed (${res.status}): ${url.split("?")[0]}`);
  return res.json();
}

async function geocode(place) {
  const q = new URLSearchParams({ format: "json", limit: "1", q: place });
  const data = await getJson(`https://nominatim.openstreetmap.org/search?${q}`);
  if (!data.length)
    throw new Error(`Could not find place: "${place}". Try adding a state, e.g. "Chicago, IL".`);
  return { name: data[0].display_name, lat: Number(data[0].lat), lng: Number(data[0].lon) };
}

const haversineMi = (a, b) => {
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 3958.8 * 2 * Math.asin(Math.sqrt(h));
};

function buildCheckpoints(geometry, spacingMiles, durationHours) {
  const total = geometry.reduce(
    (sum, _, i) => (i ? sum + haversineMi(geometry[i - 1], geometry[i]) : sum),
    0
  );
  const points = [{ lat: geometry[0][0], lng: geometry[0][1], mile: 0 }];
  let nextAt = spacingMiles;
  let travelled = 0;
  for (let i = 0; i < geometry.length - 1; i++) {
    const seg = haversineMi(geometry[i], geometry[i + 1]);
    while (seg > 0 && travelled + seg >= nextAt) {
      const frac = (nextAt - travelled) / seg;
      points.push({
        lat: geometry[i][0] + (geometry[i + 1][0] - geometry[i][0]) * frac,
        lng: geometry[i][1] + (geometry[i + 1][1] - geometry[i][1]) * frac,
        mile: nextAt,
      });
      nextAt += spacingMiles;
    }
    travelled += seg;
  }
  if (points[points.length - 1].mile < total)
    points.push({ lat: geometry.at(-1)[0], lng: geometry.at(-1)[1], mile: total });
  return points.map((p) => ({
    lat: Math.round(p.lat * 1e5) / 1e5,
    lng: Math.round(p.lng * 1e5) / 1e5,
    mile: Math.round(p.mile * 10) / 10,
    eta_offset_hours: total > 0 ? Math.round((p.mile / total) * durationHours * 100) / 100 : 0,
  }));
}

async function fetchWeather(checkpoints) {
  const q = new URLSearchParams({
    latitude: checkpoints.map((c) => c.lat).join(","),
    longitude: checkpoints.map((c) => c.lng).join(","),
    hourly: "wind_speed_10m,rain,snowfall",
    timezone: "UTC",
    past_days: "1",
    forecast_days: "7",
  });
  const data = await getJson(`https://api.open-meteo.com/v1/forecast?${q}`);
  const locations = Array.isArray(data) ? data : [data];
  if (locations.length !== checkpoints.length)
    throw new Error("Weather service returned an unexpected number of locations.");
  // Conversions: km/h -> mph, mm/hr -> in/hr, cm/hr -> in/hr.
  return locations.map((loc) =>
    loc.hourly.time.map((t, i) => ({
      time: `${t}Z`,
      wind_mph: Math.round((loc.hourly.wind_speed_10m[i] || 0) * 0.621371 * 10) / 10,
      rain_in_hr: Math.round(((loc.hourly.rain[i] || 0) / 25.4) * 1000) / 1000,
      snow_in_hr: Math.round(((loc.hourly.snowfall[i] || 0) / 2.54) * 1000) / 1000,
    }))
  );
}

const simplify = (geometry, max = 600) => {
  if (geometry.length <= max) return geometry;
  const step = geometry.length / max;
  const picked = Array.from({ length: max }, (_, i) => geometry[Math.floor(i * step)]);
  picked.push(geometry.at(-1));
  return picked;
};

async function planViaFallback({ origin, destination, departure, load_lbs, spacing_miles }) {
  const [from, to] = await Promise.all([geocode(origin), geocode(destination)]);
  const coords = `${from.lng},${from.lat};${to.lng},${to.lat}`;
  const osrm = await getJson(
    `https://router.project-osrm.org/route/v1/driving/${coords}?alternatives=3&overview=full&geometries=geojson`
  );
  if (osrm.code !== "Ok" || !osrm.routes?.length)
    throw new Error("No driving route found between those places.");

  const routes = [];
  for (const [idx, r] of osrm.routes.slice(0, 3).entries()) {
    const geometry = r.geometry.coordinates.map(([lng, lat]) => [lat, lng]);
    const durationHours = Math.round((r.duration / 3600) * 100) / 100;
    const checkpoints = buildCheckpoints(geometry, spacing_miles, durationHours);
    const weather = await fetchWeather(checkpoints);
    const windowEnd = new Date(departure).getTime() + (48 + durationHours + 1) * 3600_000;
    routes.push({
      id: idx,
      distance_miles: Math.round(r.distance * 0.000621371 * 10) / 10,
      duration_hours: durationHours,
      geometry: simplify(geometry),
      checkpoints: checkpoints.map((cp, i) => ({
        ...cp,
        hourly: weather[i].filter(
          (row) =>
            new Date(row.time).getTime() >= new Date(departure).getTime() - 3600_000 &&
            new Date(row.time).getTime() <= windowEnd
        ),
      })),
    });
  }
  const plan = {
    origin: from,
    destination: to,
    departure,
    base_departure: departure,
    load_lbs,
    spacing_miles,
    routes,
    source: "static-fallback (JS mirror of Django logic)",
  };
  return evaluateAtOffset(plan, 0, load_lbs);
}

export async function fetchPlan(params) {
  if (API_URL) {
    const res = await fetch(`${API_URL}/api/plan/`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(params),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Backend error (${res.status})`);
    return { ...data, base_departure: data.departure };
  }
  return planViaFallback(params);
}
