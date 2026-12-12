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
  // Spec: load > 40,000 lbs escalates Moderate wind -> High, High -> Severe.
  if (loadLbs > 40000 && (level === 1 || level === 2)) return level + 1;
  return level;
}

export function checkpointRisk(windMph, rainInHr, snowInHr, loadLbs) {
  const wRaw = windLevel(windMph);
  const w = adjustWindLevel(wRaw, loadLbs);
  const r = rainLevel(rainInHr);
  const s = snowLevel(snowInHr);
  const level = Math.max(w, r, s);
  const score = level;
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

function segmentMiles(checkpoints) {
  const miles = checkpoints.map((c) => c.mile || 0);
  return miles.map((m, i) =>
    i + 1 < miles.length ? Math.max(0, miles[i + 1] - m)
    : i > 0 ? Math.max(0, m - miles[i - 1]) : 0);
}

export function routeSummary(checkpoints, durationHours) {
  if (!checkpoints.length)
    return { no_travel_count:0, severe_count:0, high_count:0, severe_miles:0, high_miles:0, average_risk:0, max_level:0, max_level_name:"Low", duration_hours:durationHours };
  const levels = checkpoints.map((c) => c.level);
  const segs = segmentMiles(checkpoints);
  const sumMiles = (lvl) => Math.round(segs.reduce((a,m,i)=>a+(levels[i]===lvl?m:0),0)*10)/10;
  return {
    no_travel_count: levels.filter((x)=>x===4).length,
    severe_count: levels.filter((x)=>x===3).length,
    high_count: levels.filter((x)=>x===2).length,
    severe_miles: sumMiles(3),
    high_miles: sumMiles(2),
    average_risk: Math.round((levels.reduce((a,b)=>a+b,0)/levels.length)*10000)/10000,
    max_level: Math.max(...levels),
    max_level_name: LEVELS[Math.max(...levels)],
    duration_hours: durationHours,
  };
}

const key = (s) => [
  s.no_travel_count > 0 ? 1 : 0,
  s.severe_miles ?? s.severe_count,
  s.high_miles ?? s.high_count ?? 0,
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
// ±12h slider (30-minute steps) without refetching.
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
