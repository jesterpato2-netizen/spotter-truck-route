// JS mirror of backend/routes/risk.py — identical thresholds and rules.
// The Django backend is the canonical implementation; this mirror exists so
// the hosted static demo works without a running backend. Keep in sync.
export const LEVELS = ["Low", "Moderate", "High", "Severe", "No Travel"];
export const LEVEL_COLORS = ["#22c55e", "#eab308", "#f97316", "#ef4444", "#a855f7"];

const band = (v, bounds) => {
  for (let i = 0; i < bounds.length; i++) if (v < bounds[i]) return i;
  return 4;
};

export const windLevel = (mph) => band(mph, [25, 35, 45, 55]);
export const rainLevel = (inHr) =>
  inHr > 1.0 ? 4 : band(inHr, [0.1, 0.25, 0.5, 1.0 + 1e-9]);
export const snowLevel = (inHr) =>
  inHr > 3.0 ? 4 : band(inHr, [0.5, 1.0, 2.0, 3.0 + 1e-9]);

export function adjustWindLevel(level, loadLbs) {
  if (loadLbs === 0) return level; // empty: doubling happens in scoring
  if (loadLbs < 10000) return Math.min(4, level + 1);
  if (loadLbs > 35000) return Math.max(0, level - 1);
  return level;
}

export const windWeight = (loadLbs) => (loadLbs === 0 ? 2.0 : 1.0);

export function checkpointRisk(windMph, rainInHr, snowInHr, loadLbs) {
  const wRaw = windLevel(windMph);
  const w = adjustWindLevel(wRaw, loadLbs);
  const r = rainLevel(rainInHr);
  const s = snowLevel(snowInHr);
  const level = Math.max(w, r, s);
  const weight = windWeight(loadLbs);
  const score = (w * weight + r + s) / (weight + 2);
  return {
    level,
    level_name: LEVELS[level],
    wind_level: w,
    wind_level_raw: wRaw,
    rain_level: r,
    snow_level: s,
    score: Math.round(score * 10000) / 10000,
  };
}

export function routeSummary(checkpoints, durationHours) {
  if (!checkpoints.length)
    return { no_travel_count: 0, severe_count: 0, average_risk: 0, max_level: 0, max_level_name: "Low", duration_hours: durationHours };
  const levels = checkpoints.map((c) => c.level);
  return {
    no_travel_count: levels.filter((x) => x === 4).length,
    severe_count: levels.filter((x) => x === 3).length,
    average_risk: Math.round((checkpoints.reduce((a, c) => a + c.score, 0) / checkpoints.length) * 10000) / 10000,
    max_level: Math.max(...levels),
    max_level_name: LEVELS[Math.max(...levels)],
    duration_hours: durationHours,
  };
}

const key = (s) => [
  s.no_travel_count > 0 ? 1 : 0,
  s.no_travel_count,
  s.severe_count,
  s.average_risk,
  s.duration_hours,
];

export function recommend(summaries) {
  let best = 0;
  for (let i = 1; i < summaries.length; i++) {
    const a = key(summaries[i]);
    const b = key(summaries[best]);
    for (let j = 0; j < a.length; j++) {
      if (a[j] < b[j]) { best = i; break; }
      if (a[j] > b[j]) break;
    }
  }
  return best;
}

// Re-evaluate a plan (from backend or fallback) at a departure offset in
// hours, using each checkpoint's cached hourly forecast. This powers the
// 0-48h slider without refetching.
export function evaluateAtOffset(plan, offsetHours, loadLbs) {
  const baseDeparture = new Date(plan.base_departure || plan.departure).getTime();
  const routes = plan.routes.map((route) => {
    const checkpoints = route.checkpoints.map((cp) => {
      const etaMs = baseDeparture + (offsetHours + cp.eta_offset_hours) * 3600_000;
      let wx = cp.hourly?.[0] || cp.weather;
      let bestDelta = Infinity;
      for (const row of cp.hourly || []) {
        const delta = Math.abs(new Date(row.time).getTime() - etaMs);
        if (delta < bestDelta) { bestDelta = delta; wx = row; }
      }
      const risk = checkpointRisk(wx.wind_mph, wx.rain_in_hr, wx.snow_in_hr, loadLbs);
      return { ...cp, eta: new Date(etaMs).toISOString(), weather: wx, ...risk };
    });
    return { ...route, checkpoints, summary: routeSummary(checkpoints, route.duration_hours) };
  });
  const recommended = routes.length ? recommend(routes.map((r) => r.summary)) : null;
  routes.forEach((r) => { r.recommended = r.id === recommended; });
  return {
    ...plan,
    departure: new Date(baseDeparture + offsetHours * 3600_000).toISOString(),
    load_lbs: loadLbs,
    routes,
    recommended_route_id: recommended,
  };
}
