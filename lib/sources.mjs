// Descarga los perfiles (Argo + FVON), los limpia, anonimiza las plataformas y arma el JSON público:
// { generatedAt, demo, region, days, staleAfterDays, errors,
//   platforms: [{ key, cat, name, n, last }],
//   profiles:  [{ id, plat, cat, t, lat, lon, mode?, seg?, z[], T[], S[]|null, up? }] }
// Nunca incluye números de serie, WMO, platform_number, cycle_number ni IDs de lance.

import { createHmac } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { parseErddapCsv, processArgo, processFvon } from "./process.mjs";
import { demoProfiles } from "./demo.mjs";

const CAT_NAME = { argo: "Flotador Argo", fv: "Embarcación pesquera" };
const SRC_NAME = { argo: "Flotadores Argo (Ifremer)", fv: "Embarcaciones pesqueras (FVON)" };

const enc = (s) => encodeURIComponent(s);
function erddapUrl(server, ds, vars, since, [s, w, n, e], extra = "") {
  return `${server}/tabledap/${ds}.csv?${vars.join(",")}` +
    `&time${enc(">=")}${since.toISOString().slice(0, 19)}Z` +
    `&latitude${enc(">=")}${s}&latitude${enc("<=")}${n}` +
    `&longitude${enc(">=")}${w}&longitude${enc("<=")}${e}` + extra;
}

async function getText(url, label) {
  let last;
  for (let i = 0; i < 2; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(180e3), headers: { "user-agent": "COPAS-perfiles-biobio" } });
      const text = await res.text();
      // ERDDAP responde 404 "Your query produced no matching results" cuando no hay datos
      if (res.status === 404 && /no matching results/i.test(text)) return "";
      if (!res.ok) throw new Error(`${label}: error HTTP ${res.status}`);
      return text;
    } catch (e) {
      last = e;
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
  throw new Error(`${label}: ${last?.message || last}`);
}

async function fetchArgo(cfg, since, bbox) {
  const a = cfg.argo;
  const vars = ["platform_number", "cycle_number", "direction", "data_mode", "time", "latitude", "longitude",
    "position_qc", "pres", "pres_qc", "temp", "temp_qc", "psal", "psal_qc",
    "pres_adjusted", "pres_adjusted_qc", "temp_adjusted", "temp_adjusted_qc", "psal_adjusted", "psal_adjusted_qc"];
  const text = await getText(erddapUrl(a.server, a.datasetId, vars, since, bbox), "Argo (Ifremer)");
  const rows = parseErddapCsv(text);
  const { profiles, stats } = processArgo(rows, a);
  console.log(`[Argo] ${rows.length} filas, ${stats.groups} perfiles en bruto -> ${profiles.length} perfiles validos ` +
    `(descartados: ${stats.rejectedPosition} por posicion, ${stats.rejectedFew} con pocos datos buenos)`);
  return profiles;
}

async function fetchFvon(cfg, since, bbox) {
  const f = cfg.fvon;
  const vars = ["time", "latitude", "longitude", "depth", "temperature", "profile_id", "tow_id", "WMO_ID", "segment_type"];
  const text = await getText(erddapUrl(f.server, f.datasetId, vars, since, bbox), "Embarcaciones (FVON)");
  const rows = parseErddapCsv(text);
  const { profiles, stats } = processFvon(rows, f);
  console.log(`[FVON] ${rows.length} filas, ${stats.tows} lances -> ${profiles.length} perfiles validos ` +
    `(${stats.outOfRange} puntos fuera de rango, ${stats.spikes} picos eliminados, ${stats.rejected} lances descartados)`);
  return profiles;
}

// ── Numeración estable y anónima ──────────────────────────────────────────
// Con la clave secreta NUMERACION_CLAVE, cada ID se convierte en un código HMAC que no permite
// recuperar el ID. numeracion.json guarda { argo: {codigo: numero}, fv: {...} } y se vuelve a
// subir al repositorio cuando aparece una plataforma nueva, así cada una conserva su número.
// Sin clave: se numera por recencia en cada actualización (el número puede cambiar).
export async function loadNumbering(file, key) {
  let map = { argo: {}, fv: {} };
  if (key) {
    try { map = { ...map, ...JSON.parse(await readFile(file, "utf8")) }; } catch { /* primera vez */ }
  }
  let changed = false;
  return {
    hasKey: !!key,
    get changed() { return changed; },
    number(cat, id) {
      const h = createHmac("sha256", key).update(`${cat}:${id}`).digest("hex").slice(0, 16);
      const m = (map[cat] ||= {});
      if (!(h in m)) { m[h] = Math.max(0, ...Object.values(m)) + 1; changed = true; }
      return m[h];
    },
    async save() {
      if (key && changed) await writeFile(file, JSON.stringify(map, null, 1) + "\n");
    },
  };
}

function assignPlatforms(profiles, cat, numbering) {
  const byId = new Map();
  for (const p of profiles) {
    const e = byId.get(p.platformId) || { last: "", list: [] };
    e.list.push(p);
    if (p.t > e.last) e.last = p.t;
    byId.set(p.platformId, e);
  }
  let ids = [...byId.keys()];
  const nums = new Map();
  if (numbering.hasKey) ids.forEach((id) => nums.set(id, numbering.number(cat, id)));
  else {
    ids.sort((a, b) => byId.get(b).last.localeCompare(byId.get(a).last));
    ids.forEach((id, i) => nums.set(id, i + 1));
  }
  const platforms = [];
  const out = [];
  for (const id of ids) {
    const n = nums.get(id);
    const key = `${cat}-${n}`;
    const e = byId.get(id);
    platforms.push({ key, cat, num: n, name: `${CAT_NAME[cat]} ${n}`, n: e.list.length, last: e.last });
    for (const { platformId, ...p } of e.list) out.push({ ...p, plat: key });
  }
  return { platforms, profiles: out };
}

// Datos publicados en la actualización anterior (respaldo si una fuente falla)
async function previous(url) {
  if (!url) return null;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(30e3), cache: "no-store" });
    if (!res.ok) return null;
    const j = await res.json();
    return j.demo ? null : j;
  } catch { return null; }
}

export async function collectProfiles(cfg, env = process.env, opts = {}) {
  // Inicio de la descarga: fecha fija (cfg.desde) o los últimos cfg.days días
  const since = cfg.desde ? new Date(`${cfg.desde}T00:00:00Z`) : new Date(Date.now() - cfg.days * 86400e3);
  const days = Math.ceil((Date.now() - since) / 86400e3);
  cfg = { ...cfg, days };
  const base = {
    generatedAt: new Date().toISOString(),
    region: cfg.region, since: since.toISOString(), days, staleAfterDays: cfg.staleAfterDays,
    regions: (cfg.regiones || []).map((r) => ({ key: r.key, name: r.nombre, detail: r.detalle, color: r.color, poly: r.poligono })),
  };
  const numbering = await loadNumbering(opts.numberingFile || "numeracion.json", env.NUMERACION_CLAVE);
  if (!numbering.hasKey && env.DEMO !== "1") {
    console.log("[Aviso] Falta el secret NUMERACION_CLAVE: las plataformas se numeran por recencia y el numero puede cambiar.");
  }

  // Categorías publicadas (incluirArgo: false -> solo embarcaciones pesqueras)
  const cats = cfg.incluirArgo === false ? ["fv"] : ["argo", "fv"];
  const fetchers = { argo: fetchArgo, fv: fetchFvon };
  let raw = {};
  const errors = [];
  if (env.DEMO === "1") {
    raw = demoProfiles(cfg);
  } else {
    const res = await Promise.allSettled(cats.map((c) => fetchers[c](cfg, since, cfg.region.bbox)));
    cats.forEach((cat, i) => {
      raw[cat] = res[i].status === "fulfilled" ? res[i].value : null;
      if (res[i].status === "rejected") console.log(`[Error] ${SRC_NAME[cat]}: ${res[i].reason?.message || res[i].reason}`);
    });
  }

  let prev;
  const platforms = [], profiles = [];
  for (const cat of cats) {
    if (raw[cat]) {
      const r = assignPlatforms(raw[cat], cat, numbering);
      platforms.push(...r.platforms); profiles.push(...r.profiles);
      continue;
    }
    prev ??= (await previous(opts.previousUrl)) || false;
    const old = prev ? prev.profiles.filter((p) => p.cat === cat && new Date(p.t) >= since) : [];
    if (old.length) {
      const keys = new Set(old.map((p) => p.plat));
      platforms.push(...prev.platforms.filter((p) => keys.has(p.key)));
      profiles.push(...old.map(({ id, ...p }) => p));
      errors.push(`No se pudo actualizar ${SRC_NAME[cat]}; se muestran los datos de la actualización anterior.`);
    } else {
      errors.push(`No se pudo descargar ${SRC_NAME[cat]} en esta actualización.`);
    }
  }

  profiles.sort((a, b) => b.t.localeCompare(a.t));
  profiles.forEach((p, i) => (p.id = `p${i + 1}`));
  platforms.sort((a, b) => a.cat.localeCompare(b.cat) || a.num - b.num);
  await numbering.save();

  for (const p of platforms) {
    const days = (Date.now() - new Date(p.last)) / 86400e3;
    console.log(`  ${p.name}: ${p.n} perfiles, ultimo hace ${days.toFixed(1)} dias`);
  }
  return { ...base, categories: cats, demo: env.DEMO === "1", errors, platforms, profiles, numberingChanged: numbering.changed };
}
