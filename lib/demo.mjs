// Perfiles simulados con la misma estructura que los reales (DEMO=1), para probar la página.
import { binProfile } from "./process.mjs";

function rng(seed) {
  let s = seed >>> 0;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}
const lerp = (xs, ys, x) => {
  if (x <= xs[0]) return ys[0];
  for (let i = 1; i < xs.length; i++) if (x <= xs[i]) return ys[i - 1] + ((x - xs[i - 1]) / (xs[i] - xs[i - 1])) * (ys[i] - ys[i - 1]);
  return ys[ys.length - 1];
};
const r = (v, d) => Math.round(v * 10 ** d) / 10 ** d;

function temp(z, sst, mld) {
  if (z <= mld) return sst - 0.002 * z;
  return lerp([mld, mld + 80, 300, 600, 1000, 2000], [sst - 0.1, sst - 3.5, 8.5, 5.5, 3.6, 2.2], z);
}
function sal(z, lat) {
  const s0 = 34.0 + 0.04 * (lat + 38);
  return lerp([0, 60, 200, 350, 650, 1200, 2000], [s0, s0 + 0.05, 34.62, 34.5, 34.32, 34.5, 34.67], z);
}

export function demoProfiles(cfg) {
  const rand = rng(42);
  const now = Date.now();
  const argo = [], fv = [];
  // 9 flotadores Argo
  for (let f = 0; f < 9; f++) {
    let lat = -32 - rand() * 9, lon = -74.5 - rand() * 14;
    const phase = rand() * 10;
    const late = f === 7 ? 13 : 0; // uno sin reportar hace más de 11 días (gris)
    for (let d = cfg.days - phase; d >= late; d -= 10) {
      lat += (rand() - 0.5) * 0.25; lon += (rand() - 0.5) * 0.35;
      const sst = 17.5 - 0.45 * (-lat - 30) + (rand() - 0.5);
      const mld = 20 + rand() * 50;
      const pts = [];
      for (let p = 4; p < 2000; p += p < 200 ? 2 : p < 1000 ? 10 : 25) {
        const z = p * 0.993;
        pts.push({ z, T: temp(z, sst, mld) + (rand() - 0.5) * 0.05, S: sal(z, lat) + (rand() - 0.5) * 0.01 });
      }
      const b = binProfile(pts);
      argo.push({
        cat: "argo", platformId: `DEMO-A${f}`, t: new Date(now - (d + 0.2) * 86400e3).toISOString().slice(0, 19) + "Z",
        lat: r(lat, 4), lon: r(lon, 4), mode: d > 15 ? "A" : "R",
        z: b.map((p) => r(p.z, 1)), T: b.map((p) => r(p.T, 3)), S: b.map((p) => r(p.S, 3)),
      });
    }
  }
  // 3 embarcaciones pesqueras, lances frente a Concepción / Arauco
  for (let v = 0; v < 3; v++) {
    const lastDay = v === 2 ? 6 : v * 0.6; // la tercera sin lances hace 6 días (gris)
    for (let k = 0; k < 400; k++) {
      const d = lastDay + k * 2.3 + rand();
      if (d > cfg.days) break;
      const lat = -36.4 - rand() * 1.6, lon = -73.2 - rand() * 0.8;
      const bottom = 40 + rand() * 80;
      const sst = 14 + rand() * 2.5, mld = 5 + rand() * 15;
      const mk = (off) => {
        const pts = [];
        for (let z = 1.5; z < bottom; z += 1 + rand()) pts.push({ z, T: lerp([0, mld, mld + 25, 200], [sst, sst - 0.3, 11.4, 10.5], z) + off + (rand() - 0.5) * 0.04 });
        return binProfile(pts);
      };
      const down = mk(0), up = mk(0.15);
      const t = now - d * 86400e3;
      fv.push({
        cat: "fv", platformId: `DEMO-V${v}`, t: new Date(t).toISOString().slice(0, 19) + "Z",
        lat: r(lat, 4), lon: r(lon, 4), seg: "bajada",
        z: down.map((p) => r(p.z, 1)), T: down.map((p) => r(p.T, 3)), S: null,
        up: { t: new Date(t + 3 * 3600e3).toISOString().slice(0, 19) + "Z", z: up.map((p) => r(p.z, 1)), T: up.map((p) => r(p.T, 3)) },
      });
    }
  }
  return { argo, fv };
}
