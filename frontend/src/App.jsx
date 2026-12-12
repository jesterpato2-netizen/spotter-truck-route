import { useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { fetchPlan } from "./lib/api.js";
import { LEVELS, LEVEL_COLORS, evaluateAtOffset } from "./lib/risk.js";

const ROUTE_COLORS = ["#38bdf8", "#f472b6", "#facc15"];

function localInputValue(date) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:00`;
}

const fmtHours = (h) => `${Math.floor(h)}h ${Math.round((h % 1) * 60)}m`;
const fmtTime = (iso) =>
  new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

export default function App() {
  const [origin, setOrigin] = useState("Chicago, IL");
  const [destination, setDestination] = useState("Denver, CO");
  const [departure, setDeparture] = useState(() => localInputValue(new Date(Date.now() + 3600_000)));
  const [loadLbs, setLoadLbs] = useState(20000);
  const [spacing, setSpacing] = useState(25);
  const [offset, setOffset] = useState(0);
  const [basePlan, setBasePlan] = useState(null);
  const [selected, setSelected] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const mapRef = useRef(null);
  const layerRef = useRef(null);

  // Slider + load changes re-evaluate from cached hourly forecasts.
  const plan = useMemo(
    () => (basePlan ? evaluateAtOffset(basePlan, offset, Number(loadLbs) || 0) : null),
    [basePlan, offset, loadLbs]
  );

  useEffect(() => {
    if (!mapRef.current) {
      mapRef.current = L.map("map", { zoomControl: true }).setView([39.5, -98.35], 4);
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
        attribution: 'Tiles &copy; Esri &mdash; Esri, DeLorme, NAVTEQ',
        maxZoom: 16,
      }).addTo(mapRef.current);
      L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Reference/MapServer/tile/{z}/{y}/{x}", {
        maxZoom: 16,
      }).addTo(mapRef.current);
      layerRef.current = L.layerGroup().addTo(mapRef.current);
    }
  }, []);

  useEffect(() => {
    if (!plan || !layerRef.current) return;
    layerRef.current.clearLayers();
    const bounds = [];
    plan.routes.forEach((route, i) => {
      const isRec = route.recommended;
      if (isRec) {
        // Soft glow casing under the recommended route.
        L.polyline(route.geometry, { color: "#38bdf8", weight: 14, opacity: 0.18 }).addTo(layerRef.current);
        L.polyline(route.geometry, { color: "#ffffff", weight: 8, opacity: 0.25 }).addTo(layerRef.current);
      }
      const line = L.polyline(route.geometry, {
        color: ROUTE_COLORS[i % ROUTE_COLORS.length],
        weight: isRec ? 6 : 3,
        opacity: isRec ? 1 : 0.5,
        dashArray: isRec ? null : "6 6",
      }).addTo(layerRef.current);
      line.bindTooltip(`Route ${i + 1}${isRec ? " — RECOMMENDED" : ""}`);
      bounds.push(...route.geometry);
      // Heatmap: coloured segment between consecutive checkpoints.
      route.checkpoints.forEach((cp, j) => {
        if (j > 0) {
          const prev = route.checkpoints[j - 1];
          L.polyline(
            [
              [prev.lat, prev.lng],
              [cp.lat, cp.lng],
            ],
            { color: LEVEL_COLORS[cp.level], weight: isRec ? 9 : 5, opacity: 0.35 }
          ).addTo(layerRef.current);
        }
        const marker = L.circleMarker([cp.lat, cp.lng], {
          radius: isRec ? 6 : 4,
          color: "#ffffff",
          weight: 2,
          fillColor: LEVEL_COLORS[cp.level],
          fillOpacity: 0.95,
        }).addTo(layerRef.current);
        marker.bindPopup(
          `<strong>Route ${i + 1} · mile ${cp.mile}</strong><br/>
           ETA ${fmtTime(cp.eta)}<br/>
           Risk: <strong>${cp.level_name}</strong><br/>
           Wind ${cp.weather.wind_mph} mph · Rain ${cp.weather.rain_in_hr} in/hr · Snow ${cp.weather.snow_in_hr} in/hr`
        );
      });
    });
    const rec = plan.routes.find((r) => r.recommended) || plan.routes[0];
    if (rec?.geometry?.length) {
      const pin = (label, bg) => L.divIcon({ className: "map-pin", html: `<div style="background:${bg};color:#fff;font:700 11px system-ui;padding:3px 8px;border-radius:999px;border:2px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.5);white-space:nowrap">${label}</div>`, iconSize: null });
      L.marker(rec.geometry[0], { icon: pin("START", "#16a34a") }).addTo(layerRef.current);
      L.marker(rec.geometry[rec.geometry.length - 1], { icon: pin("DESTINATION", "#dc2626") }).addTo(layerRef.current);
    }
    if (bounds.length) mapRef.current.fitBounds(bounds, { padding: [40, 40] });
  }, [plan]);

  async function onSearch(e) {
    e.preventDefault();
    setLoading(true);
    setError("");
    try {
      const result = await fetchPlan({
        origin,
        destination,
        departure: new Date(departure).toISOString(),
        load_lbs: Number(loadLbs) || 0,
        spacing_miles: Number(spacing),
      });
      setBasePlan(result);
      setOffset(0);
      setSelected(result.recommended_route_id);
      if (result.routes.length < 3)
        setError(`Only ${result.routes.length} route(s) exist for this trip — showing what OSRM found.`);
    } catch (err) {
      setError(err.message || "Something went wrong. Check the places and try again.");
    } finally {
      setLoading(false);
    }
  }

  const loadNote =
    Number(loadLbs) > 40000
      ? "Over 40,000 lbs — Moderate wind counts as High, High wind as Severe."
      : "Load up to 40,000 lbs — wind risk unchanged.";

  return (
    <div className="layout">
      <aside className="sidebar">
        <header>
          <h1>Truck Route Safety Planner</h1>
          <p>Compare up to 3 routes by weather risk at the time the truck will actually be there — not just by distance.</p>
        </header>

        <form onSubmit={onSearch}>
          <label>Origin<input value={origin} onChange={(e) => setOrigin(e.target.value)} required placeholder="Chicago, IL" /></label>
          <label>Destination<input value={destination} onChange={(e) => setDestination(e.target.value)} required placeholder="Denver, CO" /></label>
          <label>Departure<input type="datetime-local" value={departure} onChange={(e) => setDeparture(e.target.value)} required /></label>
          <label>
            Load weight (lbs)
            <input type="number" min="0" step="500" value={loadLbs} onChange={(e) => setLoadLbs(e.target.value)} />
            <small>{loadNote}</small>
          </label>
          <label>
            Checkpoint spacing
            <select value={spacing} onChange={(e) => setSpacing(e.target.value)}>
              <option value={10}>Every 10 miles</option>
              <option value={25}>Every 25 miles</option>
              <option value={50}>Every 50 miles</option>
            </select>
          </label>
          <button type="submit" disabled={loading}>{loading ? "Checking routes + weather…" : "Find safest route"}</button>
        </form>

        {error && <div className="error" role="alert">{error}</div>}

        {plan && (
          <>
            <div className="slider-box">
              <label>
                Departure time: <strong>{offset > 0 ? "+" : ""}{offset}h</strong>
                <input type="range" min="-12" max="12" step="0.5" value={offset} onChange={(e) => setOffset(Number(e.target.value))} />
              </label>
              <small>Leaving {fmtTime(plan.departure)} — checkpoints re-colour by forecast. Try sliding to see if waiting is safer.</small>
            </div>

            <section className="cards">
              {plan.routes.map((route, i) => (
                <article
                  key={route.id}
                  className={`card ${route.recommended ? "recommended" : ""} ${selected === route.id ? "selected" : ""}`}
                  onClick={() => setSelected(route.id)}
                >
                  <div className="card-head">
                    <span className="dot" style={{ background: ROUTE_COLORS[i % ROUTE_COLORS.length] }} />
                    <h2>Route {i + 1}</h2>
                    {route.recommended && <span className="badge">RECOMMENDED</span>}
                  </div>
                  <div className="stats">
                    <span><b>{route.distance_miles.toLocaleString()}</b> mi</span>
                    <span><b>{fmtHours(route.duration_hours)}</b> drive</span>
                    <span className="risk" style={{ color: LEVEL_COLORS[route.summary.max_level] }}>
                      Worst: {route.summary.max_level_name}
                    </span>
                  </div>
                  <div className="stats muted">
                    <span>Avg risk {route.summary.average_risk}</span>
                    <span>{route.summary.severe_count} severe</span>
                    <span>{route.summary.no_travel_count} no-travel</span>
                    <span>{route.checkpoints.length} checkpoints</span>
                  </div>
                  <div className="strip" aria-hidden="true">
                    {route.checkpoints.map((cp, j) => (
                      <span key={j} style={{ background: LEVEL_COLORS[cp.level] }} title={`Mile ${cp.mile}: ${cp.level_name}`} />
                    ))}
                  </div>
                </article>
              ))}
            </section>
            <p className="source">Data: OSRM routing · Open-Meteo forecast · Nominatim geocoding. Computed by: {plan.source}.</p>
          </>
        )}

        <footer className="legend">
          {LEVELS.map((name, i) => (
            <span key={name}><i style={{ background: LEVEL_COLORS[i] }} />{name}</span>
          ))}
        </footer>
      </aside>

      <main className="map-wrap">
        <div id="map" />
        {!plan && !loading && (
          <div className="map-hint">Enter a trip and press “Find safest route”. Example: Chicago, IL → Denver, CO.</div>
        )}
      </main>
    </div>
  );
}
