// Procesamiento de perfiles: de filas ERDDAP (CSV) a perfiles limpios.
// Funciones puras (sin red), para poder probarlas con datos simulados.

// ── CSV de ERDDAP: 1.a línea = nombres, 2.a = unidades ─────────────────────
export function parseErddapCsv(text) {
  const lines = text.replace(/\r/g, "").split("\n").filter((l) => l.length);
  if (lines.length < 2) return [];
  const names = splitCsv(lines[0]);
  return lines.slice(2).map((l) => {
    const v = splitCsv(l);
    const o = {};
    names.forEach((n, i) => (o[n] = v[i]));
    return o;
  });
}

function splitCsv(line) {
  const out = [];
  let cur = "", q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const num = (s) => {
  if (s === undefined || s === "" || s === "NaN") return NaN;
  return Number(s);
};

// Profundidad (m) a partir de presión (dbar) y latitud. UNESCO 1983 (Fofonoff & Millard).
export function presToDepth(p, lat) {
  const x = Math.sin((Math.abs(lat) * Math.PI) / 180) ** 2;
  const g = 9.780318 * (1 + (5.2788e-3 + 2.36e-5 * x) * x) + 1.092e-6 * p;
  return ((((-1.82e-15 * p + 2.279e-10) * p - 2.2512e-5) * p + 9.72659) * p) / g;
}

// Promedia en intervalos de profundidad para aligerar el archivo:
// 2 m hasta 100 m, 5 m hasta 300 m, 10 m hasta 1000 m, 25 m más abajo.
function binKey(z) {
  if (z < 100) return Math.floor(z / 2);
  if (z < 300) return 1000 + Math.floor((z - 100) / 5);
  if (z < 1000) return 2000 + Math.floor((z - 300) / 10);
  return 3000 + Math.floor((z - 1000) / 25);
}
export function binProfile(pts) {
  // pts: [{z, T, S?}] ordenados o no
  const bins = new Map();
  for (const p of pts) {
    const k = binKey(p.z);
    const b = bins.get(k) || { z: 0, nz: 0, T: 0, nT: 0, S: 0, nS: 0 };
    b.z += p.z; b.nz++;
    if (Number.isFinite(p.T)) { b.T += p.T; b.nT++; }
    if (Number.isFinite(p.S)) { b.S += p.S; b.nS++; }
    bins.set(k, b);
  }
  return [...bins.entries()].sort((a, b) => a[0] - b[0]).map(([, b]) => ({
    z: b.z / b.nz,
    T: b.nT ? b.T / b.nT : NaN,
    S: b.nS ? b.S / b.nS : NaN,
  }));
}

const r = (v, d) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);

// ── Argo ───────────────────────────────────────────────────────────────────
// rows: objetos con platform_number, cycle_number, direction, data_mode, time, latitude, longitude,
// position_qc, pres(_adjusted)(_qc), temp(_adjusted)(_qc), psal(_adjusted)(_qc)
export function processArgo(rows, cfg) {
  const groups = new Map();
  for (const row of rows) {
    if (cfg.direction && row.direction && row.direction !== cfg.direction) continue;
    const key = `${row.platform_number}|${row.cycle_number}|${row.direction}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { rows: [] }));
    g.rows.push(row);
  }

  const out = [];
  const stats = { groups: groups.size, rejectedPosition: 0, rejectedFew: 0, pointsIn: rows.length, pointsKept: 0 };
  for (const g of groups.values()) {
    const f = g.rows[0];
    const lat = num(f.latitude), lon = num(f.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) ||
        (f.position_qc && !cfg.positionQcOk.includes(f.position_qc))) { stats.rejectedPosition++; continue; }
    const mode = (f.data_mode || "R").trim() || "R";
    const adj = mode === "A" || mode === "D";
    const pts = [];
    const seen = new Set();
    for (const row of g.rows) {
      const pick = (v) => {
        const a = num(row[`${v}_adjusted`]), aq = row[`${v}_adjusted_qc`];
        if (adj && Number.isFinite(a)) return { v: a, q: aq };
        return { v: num(row[v]), q: row[`${v}_qc`] };
      };
      const P = pick("pres"), T = pick("temp"), S = pick("psal");
      if (!Number.isFinite(P.v) || P.v < 0 || !cfg.qcOk.includes(P.q)) continue;
      const tOk = Number.isFinite(T.v) && cfg.qcOk.includes(T.q) && T.v >= cfg.validTemp[0] && T.v <= cfg.validTemp[1];
      const sOk = Number.isFinite(S.v) && cfg.qcOk.includes(S.q) && S.v >= cfg.validPsal[0] && S.v <= cfg.validPsal[1];
      if (!tOk && !sOk) continue;
      const k = P.v.toFixed(2);
      if (seen.has(k)) continue; // filas repetidas (archivos core + BGC)
      seen.add(k);
      pts.push({ z: presToDepth(P.v, lat), T: tOk ? T.v : NaN, S: sOk ? S.v : NaN });
    }
    const nT = pts.filter((p) => Number.isFinite(p.T)).length;
    if (nT < cfg.minPoints) { stats.rejectedFew++; continue; }
    stats.pointsKept += pts.length;
    const b = binProfile(pts);
    out.push({
      cat: "argo",
      platformId: String(f.platform_number),
      t: f.time,
      lat: r(lat, 4), lon: r(lon, 4),
      mode,
      z: b.map((p) => r(p.z, 1)),
      T: b.map((p) => r(p.T, 3)),
      S: b.some((p) => Number.isFinite(p.S)) ? b.map((p) => r(p.S, 3)) : null,
    });
  }
  return { profiles: out, stats };
}

// ── FVON (embarcaciones pesqueras) ────────────────────────────────────────
// rows: time, latitude, longitude, depth, temperature, profile_id, tow_id, WMO_ID, segment_type
// segment_type: 1 = bajada, 2 = subida, 3 = pesca (se descarta)
export function cleanFvonSegment(pts, cfg, stats) {
  let p = pts.filter((x) => Number.isFinite(x.z) && Number.isFinite(x.T) &&
    x.z >= 0 && x.z <= cfg.maxDepth && x.T >= cfg.validTemp[0] && x.T <= cfg.validTemp[1]);
  stats.outOfRange += pts.length - p.length;
  p.sort((a, b) => a.z - b.z);
  // Profundidades repetidas: promedio
  const m = new Map();
  for (const x of p) {
    const k = x.z.toFixed(1);
    const e = m.get(k) || { z: 0, T: 0, n: 0 };
    e.z += x.z; e.T += x.T; e.n++; m.set(k, e);
  }
  p = [...m.values()].map((e) => ({ z: e.z / e.n, T: e.T / e.n }));
  // Picos: mediana móvil de 5
  if (p.length >= 5) {
    const keep = p.filter((x, i) => {
      const w = p.slice(Math.max(0, i - 2), i + 3).map((y) => y.T).sort((a, b) => a - b);
      const med = w[Math.floor(w.length / 2)];
      return Math.abs(x.T - med) <= cfg.despikeC;
    });
    stats.spikes += p.length - keep.length;
    p = keep;
  }
  if (p.length < cfg.minPoints || p[p.length - 1].z - p[0].z < cfg.minSpanM) return null;
  return binProfile(p);
}

export function processFvon(rows, cfg) {
  const stats = { pointsIn: rows.length, outOfRange: 0, spikes: 0, tows: 0, rejected: 0 };
  const tows = new Map();
  for (const row of rows) {
    const seg = row.segment_type;
    if (seg !== "1" && seg !== "2") continue;
    const key = `${row.WMO_ID}|${row.tow_id || row.profile_id}`;
    let t = tows.get(key);
    if (!t) tows.set(key, (t = { wmo: row.WMO_ID, segs: { 1: [], 2: [] }, meta: {} }));
    t.segs[seg].push({ z: num(row.depth), T: num(row.temperature) });
    if (!t.meta[seg]) t.meta[seg] = { t: row.time, lat: num(row.latitude), lon: num(row.longitude) };
  }
  stats.tows = tows.size;
  const out = [];
  for (const t of tows.values()) {
    const down = t.segs[1].length ? cleanFvonSegment(t.segs[1], cfg, stats) : null;
    const up = t.segs[2].length ? cleanFvonSegment(t.segs[2], cfg, stats) : null;
    const main = down || up;
    if (!main) { stats.rejected++; continue; }
    const meta = down ? t.meta[1] : t.meta[2];
    if (!Number.isFinite(meta.lat) || !Number.isFinite(meta.lon)) { stats.rejected++; continue; }
    out.push({
      cat: "fv",
      platformId: String(t.wmo),
      t: meta.t,
      lat: r(meta.lat, 4), lon: r(meta.lon, 4),
      seg: down ? "bajada" : "subida",
      z: main.map((p) => r(p.z, 1)),
      T: main.map((p) => r(p.T, 3)),
      S: null,
      // Perfil de subida del mismo lance (si hay bajada y subida)
      up: down && up ? { t: t.meta[2].t, z: up.map((p) => r(p.z, 1)), T: up.map((p) => r(p.T, 3)) } : null,
    });
  }
  return { profiles: out, stats };
}
