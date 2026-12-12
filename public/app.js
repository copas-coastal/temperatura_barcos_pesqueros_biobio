// Perfiles Biobío – página. Lee data/perfiles.json (generado por la GitHub Action)
// y dibuja el mapa, el gráfico del perfil seleccionado, la comparación y la lista.
(() => {
  const API = "data/perfiles.json";
  const REFRESH_MS = 10 * 60e3;
  const T_MIN = 6, T_MAX = 18;     // escala de color de la temperatura superficial (°C)
  const MAX_CMP = 12;              // máximo de perfiles superpuestos
  const TZ = "America/Santiago";

  const PLAT_COLORS = ["#1f77b4", "#d62728", "#2ca02c", "#9467bd", "#ff7f0e", "#17becf",
    "#8c564b", "#e377c2", "#7f7f00", "#393b79", "#637939", "#a0522d"];
  const CMP_COLORS = ["#1479a8", "#e4572e", "#2a9d4b", "#8e44ad", "#d4a017", "#c2185b",
    "#16a2b8", "#6b4f3a", "#5c6bc0", "#7cb342", "#ef6c00", "#455a64"];
  const CAT = {
    argo: { group: "Flotadores Argo", one: "flotador", many: "flotadores" },
    fv: { group: "Embarcaciones pesqueras", one: "embarcación", many: "embarcaciones",
      sub: "Asoc. Pescadores/Armadores del Biobío - FONDEF - FVON-COPAS" },
  };

  const $ = (id) => document.getElementById(id);
  const S = {
    data: null, byUid: {}, plats: {}, byPlat: {},
    sel: null, cmp: [], colorMode: "plat", show: { argo: true, fv: true },
    chartVar: "T", depth: null, openGroups: new Set(),
    level: { z: 50, v: "T", set: "last" }, // modo "A profundidad"
  };
  let map, layer, firstLoad = true;

  // ¿Los datos incluyen flotadores Argo? (incluirArgo en perfiles.config.mjs)
  const hasArgo = () => (S.data?.categories || ["argo", "fv"]).includes("argo");
  const depthChoices = () => (hasArgo() ? [[100, "100 m"], [500, "500 m"], ["all", "Todo"]] : [[25, "25 m"], [50, "50 m"], ["all", "Todo"]]);
  const LEVELS = [0, 10, 25, 50, 75, 100, 150, 200, 300, 500, 1000, 1500];

  // Período elegido (afecta al mapa, la lista y el modo "A profundidad"): días o "all" (todo)
  S.period = 30;
  const periodStart = (per) => (per === "all" ? new Date(S.data?.since || S.data?.profiles.at(-1)?.t || 0).getTime() : Date.now() - per * 86400e3);
  const inPer = (p, per = S.period) => new Date(p.t).getTime() >= periodStart(per);
  const periodDays = (per = S.period) => Math.max(1, (Date.now() - periodStart(per)) / 86400e3);
  const perLabel = (per) => (per === "all" ? "todo el registro" : `los últimos ${per} días`);

  // ── formato ─────────────────────────────────────────────────────────────
  const fmtDate = (iso) => new Date(iso).toLocaleString("es-CL", { timeZone: TZ, day: "numeric", month: "short",
    year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const fmtShort = (iso) => new Date(iso).toLocaleString("es-CL", { timeZone: TZ, day: "numeric", month: "short" });
  const fmtDayHour = (iso) => new Date(iso).toLocaleString("es-CL", { timeZone: TZ, day: "numeric", month: "short",
    hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const coord = (lat, lon) => `${Math.abs(lat).toFixed(2)}°${lat < 0 ? "S" : "N"} ${Math.abs(lon).toFixed(2)}°${lon < 0 ? "W" : "E"}`;
  function ago(iso) {
    const m = Math.round((Date.now() - new Date(iso)) / 60e3);
    if (m < 1) return "recién";
    if (m < 60) return `hace ${m} min`;
    const h = Math.round(m / 60);
    if (h < 48) return `hace ${h} h`;
    return `hace ${Math.round(h / 24)} días`;
  }
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  };

  // ── colores ─────────────────────────────────────────────────────────────
  function ramp(stops, x) {
    x = Math.max(0, Math.min(1, x));
    for (let i = 1; i < stops.length; i++) {
      if (x <= stops[i][0]) {
        const [a, ca] = stops[i - 1], [b, cb] = stops[i], f = (x - a) / (b - a || 1);
        return `rgb(${ca.map((c, k) => Math.round(c + f * (cb[k] - c))).join(",")})`;
      }
    }
    return `rgb(${stops[stops.length - 1][1].join(",")})`;
  }
  const TEMP_STOPS = [[0, [37, 99, 175]], [0.35, [20, 150, 170]], [0.65, [234, 179, 8]], [1, [200, 50, 40]]];
  const AGE_STOPS = [[0, [128, 0, 38]], [0.3, [227, 26, 28]], [0.65, [253, 141, 60]], [1, [254, 217, 118]]];
  const tempColor = (v) => ramp(TEMP_STOPS, (v - T_MIN) / (T_MAX - T_MIN));
  const ageColor = (iso) => ramp(AGE_STOPS, (Date.now() - new Date(iso)) / (periodDays() * 86400e3));
  const platColor = (pl) => PLAT_COLORS[(pl.num - 1 + (pl.cat === "fv" ? 4 : 0)) % PLAT_COLORS.length];
  const isStale = (pl) => Date.now() - new Date(pl.last) > (S.data.staleAfterDays?.[pl.cat] ?? 11) * 86400e3;
  const cssVar = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  function markerColor(p) {
    const pl = S.plats[p.plat];
    if (S.colorMode === "fecha") return ageColor(p.t);
    return isStale(pl) ? cssVar("--stale") : platColor(pl);
  }
  const cmpColor = (uid) => CMP_COLORS[S.cmp.indexOf(uid) % CMP_COLORS.length];

  // Temperatura superficial (primer dato ≤ 10 m) de un perfil
  function surfaceT(p) {
    for (let i = 0; i < p.z.length; i++) if (p.T[i] != null) return p.z[i] <= 10 ? p.T[i] : null;
    return null;
  }

  // ── mapa ────────────────────────────────────────────────────────────────
  function initMap(region) {
    if (map) return;
    const [s, w, n, e] = region.bbox;
    map = L.map("map", { zoomControl: false, attributionControl: false });
    const pts = S.data.profiles.map((p) => [p.lat, p.lon]);
    // Solo embarcaciones: encuadrar la zona de pesca; con Argo: toda la región
    if (!hasArgo() && pts.length) map.fitBounds(L.latLngBounds(pts).pad(0.35), { maxZoom: 9 });
    else map.fitBounds([[s, w], [n, e]]);
    L.tileLayer.wms("https://wms.gebco.net/mapserv?", { layers: "gebco_latest", format: "image/png", maxZoom: 13 }).addTo(map);
    const places = [
      ["Los Vilos", -31.911, -71.510], ["Valparaíso", -33.047, -71.613], ["San Antonio", -33.593, -71.613],
      ["Constitución", -35.333, -72.417], ["Talcahuano", -36.724, -73.117], ["Concepción", -36.827, -73.050],
      ["Lebu", -37.608, -73.651], ["Isla Mocha", -38.37, -73.90], ["Valdivia", -39.814, -73.246],
      ["Puerto Montt", -41.469, -72.942], ["Juan Fernández", -33.64, -78.83],
    ];
    for (const [nm, la, lo] of places) {
      L.marker([la, lo], { interactive: false, keyboard: false,
        icon: L.divIcon({ className: "place", html: `<span>${nm}</span>`, iconSize: null }) }).addTo(map);
    }
    L.control.zoom({ position: "bottomright" }).addTo(map);
    layer = L.layerGroup().addTo(map);
    const Hint = L.Control.extend({ onAdd: () => { const d = L.DomUtil.create("div", "maphint"); d.hidden = true; return d; } });
    secHint = new Hint({ position: "topleft" }).addTo(map);
    map.on("click", (e) => { if (S.sec.drawing) secPoint(e.latlng); });
  }

  // ── modo "A profundidad": valor de cada perfil a una profundidad fija ───
  const S_STOPS = [[0, [68, 1, 84]], [0.33, [49, 104, 142]], [0.66, [53, 183, 121]], [1, [253, 231, 37]]];
  // Interpolación lineal en profundidad; null si el perfil no llega o tiene un hueco grande ahí
  function valueAt(p, z, v) {
    const arr = v === "S" ? p.S : p.T;
    if (!arr) return null;
    const pts = [];
    for (let i = 0; i < p.z.length; i++) if (arr[i] != null) pts.push([p.z[i], arr[i]]);
    if (!pts.length) return null;
    const tol = Math.max(5, 0.1 * z);
    if (z <= pts[0][0]) return pts[0][0] - z <= tol ? pts[0][1] : null;
    for (let i = 1; i < pts.length; i++) {
      const [z0, a] = pts[i - 1], [z1, b] = pts[i];
      if (z <= z1) {
        if (z1 - z0 > Math.max(10, 0.25 * z)) return null;
        return a + ((z - z0) / (z1 - z0 || 1)) * (b - a);
      }
    }
    return z - pts[pts.length - 1][0] <= tol ? pts[pts.length - 1][1] : null;
  }
  function levelItems() {
    const out = [];
    let missing = 0;
    for (const pl of Object.values(S.plats)) {
      if (!S.show[pl.cat]) continue;
      const list = S.level.set === "last" ? (isStale(pl) ? [] : [S.byPlat[pl.key].at(-1)]) : S.byPlat[pl.key].filter((p) => inPer(p));
      for (const p of list) {
        const val = valueAt(p, S.level.z, S.level.v);
        if (val == null) missing++; else out.push({ p, val });
      }
    }
    return { items: out, missing };
  }
  function levelRange(items) {
    if (!items.length) return null;
    const vs = items.map((x) => x.val);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    const minSpan = S.level.v === "S" ? 0.1 : 1;
    if (hi - lo < minSpan) { const c = (lo + hi) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2; }
    return [lo, hi];
  }
  const levelColor = (val, [lo, hi]) => ramp(S.level.v === "S" ? S_STOPS : TEMP_STOPS, (val - lo) / (hi - lo));
  const levelFmt = (val) => (S.level.v === "S" ? val.toFixed(2) : val.toFixed(1));

  function drawLevelMap() {
    const { items, missing } = levelItems();
    const rng = levelRange(items);
    S.levelInfo = { rng, n: items.length, missing };
    const big = S.level.set === "last";
    // los más recientes encima
    items.sort((a, b) => a.p.t.localeCompare(b.p.t));
    for (const { p, val } of items) {
      const pl = S.plats[p.plat];
      const isSel = p.uid === S.sel, inCmp = S.cmp.includes(p.uid);
      const size = big ? 30 : isSel || inCmp ? 18 : 13;
      const cls = `mk ${p.cat}${big ? " lab" : ""}${isSel ? " sel" : inCmp ? " cmp" : ""}`;
      const style = `background:${levelColor(val, rng)};${inCmp ? `--cmp:${cmpColor(p.uid)}` : ""}`;
      const m = L.marker([p.lat, p.lon], {
        icon: L.divIcon({ className: "", iconSize: [size, size], html: `<div class="${cls}" style="${style}">${big ? levelFmt(val) : ""}</div>` }),
        zIndexOffset: isSel ? 3000 : inCmp ? 2000 : 0, keyboard: false,
      });
      const unit = S.level.v === "S" ? " PSU" : " °C";
      m.bindTooltip(`${pl.name} · ${fmtShort(p.t)} · ${levelFmt(val)}${unit} a ${S.level.z} m`, { direction: "top", offset: [0, -8] });
      m.on("click", () => (S.sec.drawing ? secPoint(m.getLatLng()) : select(p.uid, { from: "map" })));
      m.addTo(layer);
    }
  }

  function drawMap() {
    layer.clearLayers();
    $("levelCtl").hidden = S.colorMode !== "nivel";
    if (S.colorMode === "nivel") return drawLevelMap();
    const shown = new Set([S.sel, ...S.cmp]);
    for (const pl of Object.values(S.plats)) {
      if (!S.show[pl.cat]) continue;
      const list = S.byPlat[pl.key].filter((p) => inPer(p) || p.uid === S.sel || S.cmp.includes(p.uid)); // del más antiguo al más reciente
      if (!list.length) continue;
      if (list.length > 1) {
        L.polyline(list.map((p) => [p.lat, p.lon]), {
          color: S.colorMode === "fecha" ? "#4b5f6e" : markerColor(list[0]),
          weight: 1.5, opacity: 0.55, interactive: false,
        }).addTo(layer);
      }
      list.forEach((p, i) => {
        const last = i === list.length - 1;
        const isSel = p.uid === S.sel, inCmp = S.cmp.includes(p.uid);
        const size = last || shown.has(p.uid) ? 18 : 11;
        const cls = `mk ${p.cat}${last ? " last" : ""}${isSel ? " sel" : inCmp ? " cmp" : ""}`;
        const style = `background:${markerColor(p)};${inCmp ? `--cmp:${cmpColor(p.uid)}` : ""}`;
        const m = L.marker([p.lat, p.lon], {
          icon: L.divIcon({ className: "", iconSize: [size, size], html: `<div class="${cls}" style="${style}"></div>` }),
          zIndexOffset: isSel ? 3000 : inCmp ? 2000 : last ? 1000 : 0,
          keyboard: false,
        });
        m.bindTooltip(`${pl.name} · ${fmtShort(p.t)}`, { direction: "top", offset: [0, -8] });
        m.on("click", () => (S.sec.drawing ? secPoint(m.getLatLng()) : select(p.uid, { from: "map" })));
        m.addTo(layer);
      });
    }
  }

  function drawLegend() {
    const lg = $("legend");
    lg.replaceChildren();
    const shapes = el("span", "shape");
    shapes.innerHTML = hasArgo() ? `<i class="argo"></i>Argo <i class="fv" style="margin-left:8px"></i>Embarcación` : `<i class="fv"></i>Embarcación pesquera`;
    if (S.colorMode === "nivel") {
      const info = S.levelInfo || {};
      const name = S.level.v === "S" ? "Salinidad" : "Temperatura";
      const unit = S.level.v === "S" ? "" : "°C";
      if (info.rng) {
        const bar = el("span", "bar");
        bar.style.background = `linear-gradient(90deg,${[0, .25, .5, .75, 1].map((f) => ramp(S.level.v === "S" ? S_STOPS : TEMP_STOPS, f)).join(",")})`;
        lg.append(el("span", null, levelFmt(info.rng[0])), bar, el("span", null, `${levelFmt(info.rng[1])} ${unit}`));
      }
      lg.append(shapes, el("span", null, `· ${name} a ${S.level.z} m: ${info.n || 0} perfiles` +
        (info.missing ? ` · ${info.missing} no llegan a esa profundidad (no se muestran)` : "")));
      return;
    }
    if (S.colorMode === "fecha") {
      const bar = el("span", "bar");
      bar.style.background = `linear-gradient(90deg,${[0, .25, .5, .75, 1].map((f) => ramp(AGE_STOPS, f)).join(",")})`;
      lg.append(el("span", null, "Hoy"), bar, el("span", null, `hace ${Math.round(periodDays())} días`));
      lg.append(shapes);
    } else {
      lg.append(shapes, el("span", null, "· grande = último perfil · gris = sin perfil reciente"));
    }
  }

  // ── selección y comparación ─────────────────────────────────────────────
  function select(uid, { from } = {}) {
    S.sel = uid;
    renderAll();
    const p = S.byUid[uid];
    if (from === "list") {
      map.panTo([p.lat, p.lon]);
      $("panel").scrollIntoView({ behavior: "smooth", block: "start" });
    } else if (from === "map") {
      const r = $("panel").getBoundingClientRect();
      if (r.top > innerHeight - 120) $("panel").scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }
  function toggleCmp(uid) {
    const i = S.cmp.indexOf(uid);
    if (i >= 0) S.cmp.splice(i, 1);
    else { S.cmp.push(uid); if (S.cmp.length > MAX_CMP) S.cmp.shift(); }
    renderAll();
  }
  function latestOfEach() {
    const latest = Object.values(S.plats)
      .filter((pl) => S.show[pl.cat] && !isStale(pl))
      .map((pl) => S.byPlat[pl.key].at(-1))
      .sort((a, b) => b.t.localeCompare(a.t))
      .slice(0, MAX_CMP);
    S.cmp = latest.map((p) => p.uid);
    if (!S.sel && S.cmp.length) S.sel = S.cmp[0];
    renderAll();
  }

  // ── gráficos SVG ────────────────────────────────────────────────────────
  const NS = "http://www.w3.org/2000/svg";
  const svgEl = (tag, attrs = {}) => {
    const e = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  function niceTicks(lo, hi, n = 5) {
    const span = hi - lo || 1;
    const raw = span / n, mag = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
    const out = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
    return { ticks: out, step };
  }
  function niceDepth(z) {
    for (const d of [10, 20, 30, 50, 75, 100, 150, 200, 300, 400, 500, 750, 1000, 1500, 2000, 2500]) if (z <= d) return d;
    return Math.ceil(z / 500) * 500;
  }
  const decimals = (step) => Math.max(0, -Math.floor(Math.log10(step) + 1e-9));

  // Densidad potencial aproximada σ0 (EOS-80 a presión 0, con temperatura in situ)
  function sigma0(Sv, T) {
    const rw = 999.842594 + T * (6.793952e-2 + T * (-9.09529e-3 + T * (1.001685e-4 + T * (-1.120083e-6 + T * 6.536332e-9))));
    const A = 8.24493e-1 + T * (-4.0899e-3 + T * (7.6438e-5 + T * (-8.2467e-7 + T * 5.3875e-9)));
    const B = -5.72466e-3 + T * (1.0227e-4 - 1.6546e-6 * T);
    return rw + A * Sv + B * Sv ** 1.5 + 4.8314e-4 * Sv * Sv - 1000;
  }

  // series: [{ name, color, width, dash, pts: [[x, y, z]] }]
  // o: { xLabel, yLabel, yDown, yMax?, tip(x, y, z) , isopycnals? }
  function plot(host, series, o) {
    host.replaceChildren();
    const W = Math.max(280, Math.min(host.clientWidth || 340, 720));
    const H = o.height ? Math.round(o.height(W)) : o.yDown ? Math.round(Math.min(Math.max(W * 1.05, 320), 520)) : Math.round(Math.min(Math.max(W * 0.85, 280), 460));
    const m = o.yDown ? { l: 48, r: 14, t: 40, b: 10 } : { l: 48, r: 14, t: 12, b: 40 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: "img", "aria-label": o.xLabel + " vs " + o.yLabel });

    const all = series.flatMap((s) => s.pts);
    if (!all.length) {
      const t = svgEl("text", { x: W / 2, y: H / 2, "text-anchor": "middle" }); t.textContent = "Sin datos para este gráfico";
      svg.append(t); host.append(svg); return;
    }
    // Rangos
    let y0, y1;
    if (o.yDown) { y0 = 0; y1 = o.yMax; }
    else { y0 = Math.min(...all.map((p) => p[1])); y1 = Math.max(...all.map((p) => p[1])); }
    const inY = all.filter((p) => p[1] >= y0 && p[1] <= y1);
    let x0 = Math.min(...(inY.length ? inY : all).map((p) => p[0])), x1 = Math.max(...(inY.length ? inY : all).map((p) => p[0]));
    const minSpanX = o.minSpanX ?? 1;
    if (x1 - x0 < minSpanX) { const c = (x0 + x1) / 2; x0 = c - minSpanX / 2; x1 = c + minSpanX / 2; }
    const padX = (x1 - x0) * 0.05; x0 -= padX; x1 += padX;
    if (o.fixedX) [x0, x1] = o.fixedX;
    if (!o.yDown) { const pad = (y1 - y0 || 1) * 0.06; y0 -= pad; y1 += pad; }

    const X = (v) => m.l + ((v - x0) / (x1 - x0)) * iw;
    const Y = o.yDown ? (v) => m.t + ((v - y0) / (y1 - y0)) * ih : (v) => m.t + ih - ((v - y0) / (y1 - y0)) * ih;

    // Rejilla y ejes
    const grid = svgEl("g", { class: "grid" });
    const xt = niceTicks(x0, x1, W < 400 ? 4 : 6), yt = niceTicks(y0, y1, 6);
    const xd = decimals(xt.step), yd = decimals(yt.step);
    // Marcas del eje x: numéricas, o las que entregue o.xTicks (p. ej. fechas)
    const xTicks = o.xTicks ? o.xTicks(x0, x1) : xt.ticks.map((v) => ({ v, label: v.toFixed(xd) }));
    for (const { v, label } of xTicks) {
      grid.append(svgEl("line", { x1: X(v), x2: X(v), y1: m.t, y2: m.t + ih }));
      const t = svgEl("text", { x: X(v), y: o.yDown ? m.t - 6 : m.t + ih + 15, "text-anchor": "middle" });
      t.textContent = label; grid.append(t);
    }
    for (const v of yt.ticks) {
      grid.append(svgEl("line", { x1: m.l, x2: m.l + iw, y1: Y(v), y2: Y(v) }));
      const t = svgEl("text", { x: m.l - 6, y: Y(v) + 4, "text-anchor": "end" });
      t.textContent = v.toFixed(yd); grid.append(t);
    }
    svg.append(grid);
    svg.append(svgEl("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "none", stroke: cssVar("--line") }));
    const xl = svgEl("text", { class: "ax-title", x: m.l + iw / 2, y: o.yDown ? 14 : H - 6, "text-anchor": "middle" });
    xl.textContent = o.xLabel; svg.append(xl);
    const yl = svgEl("text", { class: "ax-title", x: 0, y: 0, "text-anchor": "middle", transform: `translate(12 ${m.t + ih / 2}) rotate(-90)` });
    yl.textContent = o.yLabel; svg.append(yl);

    // Recorte al área del gráfico
    const cid = "c" + Math.random().toString(36).slice(2, 8);
    const defs = svgEl("defs"), cp = svgEl("clipPath", { id: cid });
    cp.append(svgEl("rect", { x: m.l, y: m.t, width: iw, height: ih })); defs.append(cp); svg.append(defs);
    const plotG = svgEl("g", { "clip-path": `url(#${cid})` });

    // Isopicnas (diagrama T-S)
    if (o.isopycnals) {
      const sg = [sigma0(x0, y1), sigma0(x1, y0), sigma0(x0, y0), sigma0(x1, y1)];
      const lo = Math.min(...sg), hi = Math.max(...sg);
      const st = niceTicks(lo, hi, 6).step;
      const iso = svgEl("g", { fill: "none", stroke: cssVar("--muted"), "stroke-width": 0.8, "stroke-dasharray": "3 3", opacity: 0.6 });
      for (let lv = Math.ceil(lo / st) * st; lv <= hi; lv += st) {
        const pts = [];
        for (let k = 0; k <= 60; k++) {
          const T = y0 + ((y1 - y0) * k) / 60;
          let a = x0 - 2, b = x1 + 2;
          if ((sigma0(a, T) - lv) * (sigma0(b, T) - lv) > 0) continue;
          for (let it = 0; it < 40; it++) { const c = (a + b) / 2; if (sigma0(c, T) < lv) a = c; else b = c; }
          pts.push([X((a + b) / 2), Y(T)]);
        }
        if (pts.length < 2) continue;
        iso.append(svgEl("path", { d: pts.map((p, i) => `${i ? "L" : "M"}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join("") }));
        const lp = pts.find((p) => p[0] > m.l + 4 && p[0] < m.l + iw - 24 && p[1] > m.t + 10 && p[1] < m.t + ih - 4);
        if (lp) {
          const t = svgEl("text", { x: lp[0] + 2, y: lp[1] - 2, stroke: "none", fill: cssVar("--muted"), "font-size": 10 });
          t.textContent = (+lv.toFixed(2)).toString(); iso.append(t);
        }
      }
      plotG.append(iso);
    }

    if (o.refY != null && o.refY >= y0 && o.refY <= y1) {
      plotG.append(svgEl("line", { x1: m.l, x2: m.l + iw, y1: Y(o.refY), y2: Y(o.refY), stroke: cssVar("--warn"), "stroke-width": 1.2, "stroke-dasharray": "6 4" }));
      const t = svgEl("text", { x: m.l + iw - 4, y: Y(o.refY) - 4, "text-anchor": "end", fill: cssVar("--warn") });
      t.textContent = `${o.refY} m`; plotG.append(t);
    }
    for (const s of series) {
      if (s.dots) {
        for (const p of s.pts) plotG.append(svgEl("circle", { cx: X(p[0]).toFixed(1), cy: Y(p[1]).toFixed(1), r: s.r || 3.5,
          fill: s.color, "fill-opacity": s.opacity ?? 0.55, stroke: "#fff", "stroke-width": 0.8 }));
      }
      if (s.noLine || s.pts.length < 2) continue;
      // s.breakGap: cortar la línea donde dos puntos seguidos están más separados que eso (en x)
      const d = s.pts.map((p, i) => `${i && !(s.breakGap && p[0] - s.pts[i - 1][0] > s.breakGap) ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
      plotG.append(svgEl("path", { d, fill: "none", stroke: s.color, "stroke-width": s.width || 2,
        "stroke-dasharray": s.dash || "", "stroke-linejoin": "round", "stroke-linecap": "round" }));
    }
    svg.append(plotG);

    // Lectura al tocar / pasar el dedo
    const dot = svgEl("circle", { r: 4.5, fill: "#fff", "stroke-width": 2.5, visibility: "hidden" });
    const tipG = svgEl("g", { class: "tipbox", visibility: "hidden" });
    const tipR = svgEl("rect", { rx: 5, height: 22 }), tipT = svgEl("text", { y: 15 });
    tipG.append(tipR, tipT);
    svg.append(dot, tipG);
    const hit = svgEl("rect", { x: m.l, y: m.t, width: iw, height: ih, fill: "transparent" });
    svg.append(hit);
    let hideT;
    const show = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W, py = ((ev.clientY - r.top) / r.height) * H;
      let best = null, bd = Infinity;
      for (const s of series) if (!s.noTip) for (const p of s.pts) {
        if (o.yDown && p[1] > y1) continue;
        const dx = X(p[0]) - px, dy = Y(p[1]) - py, dd = dx * dx * 0.5 + dy * dy;
        if (dd < bd) { bd = dd; best = { s, p }; }
      }
      if (!best) return;
      const cx = X(best.p[0]), cy = Y(best.p[1]);
      dot.setAttribute("cx", cx); dot.setAttribute("cy", cy); dot.setAttribute("stroke", best.s.color);
      dot.setAttribute("visibility", "visible");
      tipT.textContent = o.tip(best.p, best.s) + (!o.noSeriesName && series.length > 1 && best.s.name ? ` · ${best.s.name}` : "");
      tipG.setAttribute("visibility", "visible");
      const tw = tipT.getComputedTextLength() + 14;
      let tx = cx + 10; if (tx + tw > W - 2) tx = cx - 10 - tw; tx = Math.max(2, tx);
      let ty = cy - 30; if (ty < 2) ty = cy + 10;
      tipR.setAttribute("width", tw); tipR.setAttribute("x", 0); tipT.setAttribute("x", 7);
      tipG.setAttribute("transform", `translate(${tx} ${ty})`);
      clearTimeout(hideT); hideT = setTimeout(hide, 4000);
    };
    const hide = () => { dot.setAttribute("visibility", "hidden"); tipG.setAttribute("visibility", "hidden"); };
    hit.addEventListener("pointermove", show);
    hit.addEventListener("pointerdown", show);
    hit.addEventListener("pointerleave", () => { clearTimeout(hideT); hideT = setTimeout(hide, 1500); });
    host.append(svg);
  }

  // ── panel del perfil ────────────────────────────────────────────────────
  function displayed() {
    if (!S.sel) return S.cmp.slice();
    return S.cmp.length ? (S.cmp.includes(S.sel) ? S.cmp.slice() : [...S.cmp, S.sel]) : [S.sel];
  }
  function modeLabel(p) {
    if (p.cat === "argo") return p.mode === "D" ? "Datos ajustados (modo diferido)" : p.mode === "A" ? "Datos ajustados" : "Datos en tiempo real";
    return p.up ? "Lance de pesca: bajada y subida" : `Lance de pesca: ${p.seg || "bajada"}`;
  }

  function renderPanel() {
    const P = $("panel");
    P.replaceChildren();
    const ids = displayed();
    if (!ids.length) {
      P.className = "panel empty";
      P.textContent = "Toca un perfil en el mapa o en la lista para ver su gráfico.";
      return;
    }
    P.className = "panel";
    const p = S.byUid[S.sel] || S.byUid[ids[0]];
    const pl = S.plats[p.plat];
    const list = S.byPlat[pl.key];
    const idx = list.indexOf(p);

    // Encabezado con navegación entre perfiles de la misma plataforma
    const head = el("div", "p-head");
    const prev = el("button", "nav", "◀"); prev.title = "Perfil anterior de esta plataforma";
    const next = el("button", "nav", "▶"); next.title = "Perfil siguiente de esta plataforma";
    prev.disabled = idx <= 0; next.disabled = idx >= list.length - 1;
    prev.onclick = () => select(list[idx - 1].uid);
    next.onclick = () => select(list[idx + 1].uid);
    const tt = el("div", "p-title");
    tt.append(el("b", null, pl.name),
      el("span", null, `${fmtDate(p.t)} (hora de Chile)`),
      el("span", null, `${coord(p.lat, p.lon)} · perfil ${idx + 1} de ${list.length}`),
      el("span", null, modeLabel(p)));
    head.append(prev, tt, next);
    P.append(head);

    // Botones de comparación
    const tools = el("div", "p-tools");
    const inCmp = S.cmp.includes(p.uid);
    const b1 = el("button", "btn" + (inCmp ? "" : " primary"), inCmp ? "Quitar de la comparación" : "+ Agregar a la comparación");
    b1.onclick = () => toggleCmp(p.uid);
    const b2 = el("button", "btn", "Últimos de cada plataforma");
    b2.onclick = latestOfEach;
    tools.append(b1, b2);
    if (S.cmp.length) {
      const b3 = el("button", "btn", "Limpiar comparación");
      b3.onclick = () => { S.cmp = []; renderAll(); };
      tools.append(b3);
    }
    P.append(tools);

    // Opciones del gráfico
    const profs = ids.map((u) => S.byUid[u]);
    const hasS = profs.some((q) => q.S);
    if (!hasS && S.chartVar !== "T") S.chartVar = "T";
    const opts = el("div", "p-opts");
    const segVar = el("div", "seg");
    for (const [v, lab] of [["T", "Temperatura"], ["S", "Salinidad"], ["TS", "T‑S"]]) {
      const b = el("button", S.chartVar === v ? "on" : "", lab);
      b.disabled = v !== "T" && !hasS;
      b.onclick = () => { S.chartVar = v; renderPanel(); };
      segVar.append(b);
    }
    if (hasArgo()) opts.append(segVar);
    const maxZ = Math.max(...profs.map((q) => Math.max(...q.z)));
    const anyArgo = profs.some((q) => q.cat === "argo");
    const depthSel = S.depth ?? (anyArgo ? 500 : "all");
    if (S.chartVar !== "TS") {
      const segZ = el("div", "seg");
      for (const [v, lab] of depthChoices()) {
        const b = el("button", depthSel === v ? "on" : "", lab);
        b.onclick = () => { S.depth = v; renderPanel(); };
        segZ.append(b);
      }
      opts.append(segZ);
    }
    P.append(opts);

    // Series
    const single = ids.length === 1;
    const ink = cssVar("--ink") || "#10222e";
    const series = [];
    for (const q of profs) {
      const qp = S.plats[q.plat];
      const color = single ? cssVar("--accent") : S.cmp.includes(q.uid) ? cmpColor(q.uid) : ink;
      const width = q.uid === S.sel ? 2.6 : 1.8;
      const name = `${qp.name}, ${fmtShort(q.t)}`;
      if (S.chartVar === "TS") {
        if (!q.S) continue;
        series.push({ name, color, width, pts: q.z.map((z, i) => [q.S[i], q.T[i], z]).filter((x) => x[0] != null && x[1] != null) });
      } else {
        const arr = S.chartVar === "T" ? q.T : q.S;
        if (!arr) continue;
        series.push({ name: single && q.up ? "bajada" : name, color, width, pts: q.z.map((z, i) => [arr[i], z]).filter((x) => x[0] != null) });
        if (single && q.up && S.chartVar === "T") {
          series.push({ name: "subida", color, width: 1.6, dash: "5 4",
            pts: q.up.z.map((z, i) => [q.up.T[i], z]).filter((x) => x[0] != null) });
        }
      }
    }
    const chart = el("div", "chart");
    P.append(chart);
    const yMax = depthSel === "all" ? niceDepth(maxZ) : depthSel;
    const refY = S.colorMode === "nivel" ? S.level.z : null;
    requestAnimationFrame(() => {
      if (S.chartVar === "TS") {
        plot(chart, series, { xLabel: "Salinidad (PSU)", yLabel: "Temperatura (°C)", yDown: false, minSpanX: 0.2,
          isopycnals: true, tip: (p) => `S ${p[0].toFixed(3)} · ${p[1].toFixed(2)} °C · ${Math.round(p[2])} m` });
      } else if (S.chartVar === "S") {
        plot(chart, series, { xLabel: "Salinidad (PSU)", yLabel: "Profundidad (m)", yDown: true, yMax, refY, minSpanX: 0.2,
          tip: (p) => `${p[0].toFixed(3)} PSU · ${Math.round(p[1])} m` });
      } else {
        plot(chart, series, { xLabel: "Temperatura (°C)", yLabel: "Profundidad (m)", yDown: true, yMax, refY, minSpanX: 1,
          tip: (p) => `${p[0].toFixed(2)} °C · ${p[1] < 10 ? p[1].toFixed(1) : Math.round(p[1])} m` });
      }
    });

    // Notas
    const notes = [];
    if (single && p.up && S.chartVar === "T") notes.push("Línea continua: bajada del arte de pesca · discontinua: subida.");
    if (S.chartVar === "TS") notes.push("Líneas punteadas: densidad σ₀ aproximada (kg/m³ − 1000).");
    if (S.chartVar !== "T" && profs.some((q) => !q.S)) notes.push("Las embarcaciones pesqueras solo miden temperatura.");
    if (S.chartVar !== "TS" && depthSel !== "all" && maxZ > depthSel) notes.push(`Hay datos hasta ${Math.round(maxZ)} m: toca «Todo» para verlos.`);
    if (!single && !S.cmp.includes(S.sel) && S.sel) notes.push("El perfil seleccionado (aún no agregado) se dibuja en color oscuro.");
    for (const n of notes) P.append(el("p", "p-note", n));

    // Lista de la comparación
    if (S.cmp.length) {
      const ul = el("ul", "cmp-list");
      for (const u of S.cmp) {
        const q = S.byUid[u], qp = S.plats[q.plat];
        const li = el("li");
        const sw = el("span", "sw"); sw.style.background = cmpColor(u);
        const nm = el("span", "nm"); nm.append(qp.name + " ", el("small", null, `${fmtDate(q.t)} · ${coord(q.lat, q.lon)}`));
        nm.style.cursor = "pointer"; nm.onclick = () => select(u);
        const x = el("button", null, "×"); x.title = "Quitar"; x.onclick = () => toggleCmp(u);
        li.append(sw, nm, x); ul.append(li);
      }
      P.append(ul);
    }
  }

  // ── lista por categoría ─────────────────────────────────────────────────
  function miniProfile(p, color) {
    const svg = svgEl("svg", { class: "mini", viewBox: "0 0 44 40" });
    const pts = p.z.map((z, i) => [p.T[i], z]).filter((x) => x[0] != null && x[1] <= (p.cat === "argo" ? 500 : 1e9));
    if (pts.length < 2) return svg;
    const t0 = Math.min(...pts.map((x) => x[0])), t1 = Math.max(...pts.map((x) => x[0])), z1 = Math.max(...pts.map((x) => x[1]));
    const d = pts.map((x, i) => `${i ? "L" : "M"}${(3 + ((x[0] - t0) / (t1 - t0 || 1)) * 38).toFixed(1)},${(3 + (x[1] / z1) * 34).toFixed(1)}`).join("");
    svg.append(svgEl("path", { d, fill: "none", stroke: color, "stroke-width": 1.8, "stroke-linejoin": "round" }));
    return svg;
  }

  const chev = `<svg class="g-chev" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M9 6l6 6-6 6-1.4-1.4L12.2 12 7.6 7.4z"/></svg>`;

  function renderList() {
    const box = $("list");
    box.replaceChildren();
    for (const cat of S.data.categories || ["argo", "fv"]) {
      const pls = Object.values(S.plats).filter((pl) => pl.cat === cat).sort((a, b) => b.last.localeCompare(a.last));
      const det = el("details", "group");
      det.open = S.openGroups.has(cat);
      det.addEventListener("toggle", () => (det.open ? S.openGroups.add(cat) : S.openGroups.delete(cat)));
      const sum = el("summary");
      const fresh = pls.filter((pl) => !isStale(pl));
      const bar = el("span", "g-bar");
      if (fresh.length) bar.style.background = cssVar(`--${cat}`);
      const txt = el("span", "g-text");
      const nProf = pls.reduce((a, pl) => a + pl.n, 0);
      txt.append(el("span", "g-title", CAT[cat].group));
      if (CAT[cat].sub) txt.append(el("span", "g-sub", CAT[cat].sub));
      txt.append(el("span", "g-sub", pls.length
        ? `${pls.length} ${pls.length === 1 ? CAT[cat].one : CAT[cat].many} · ${nProf} perfiles · ${fresh.length} con datos recientes`
        : "Sin perfiles"));
      const sts = fresh.map((pl) => surfaceT(S.byPlat[pl.key].at(-1))).filter((v) => v != null);
      const rng = el("span", "g-range" + (sts.length ? "" : " none"),
        sts.length ? (sts.length > 1 ? `${Math.min(...sts).toFixed(1)}–${Math.max(...sts).toFixed(1)} °C` : `${sts[0].toFixed(1)} °C`) : "—");
      sum.append(bar, txt, rng);
      sum.insertAdjacentHTML("beforeend", chev);
      det.append(sum);

      const ul = el("ul", "rows");
      for (const pl of pls) {
        const last = S.byPlat[pl.key].at(-1);
        const stale = isStale(pl);
        const li = el("li", "row" + (S.sel && S.byUid[S.sel]?.plat === pl.key ? " cur" : ""));
        const st = surfaceT(last);
        const pill = el("div", "pill" + (stale ? " stale" : ""), st != null ? st.toFixed(1) : "—");
        pill.style.background = st != null ? tempColor(st) : "var(--stale)";
        pill.title = "Temperatura superficial del último perfil (°C)";
        const t = el("div", "r-text");
        const nm = el("div", "r-name");
        const ic = el("i", cat); ic.style.background = stale ? cssVar("--stale") : platColor(pl);
        nm.append(ic, pl.name);
        t.append(nm,
          el("div", "r-sub" + (stale ? " stale" : ""), `Último perfil ${ago(last.t)} · ${pl.n} ${pl.n === 1 ? "perfil" : "perfiles"}`),
          el("div", "r-coord", `${coord(last.lat, last.lon)} · ${fmtDate(last.t)}`));
        li.append(pill, t, miniProfile(last, stale ? cssVar("--stale") : platColor(pl)));
        li.onclick = () => select(last.uid, { from: "list" });
        ul.append(li);
      }
      det.append(ul);
      box.append(det);
    }
  }

  // ── sección vertical ────────────────────────────────────────────────────
  // Fuente: una línea A–B trazada en el mapa (perfiles a menos de "ancho" km de la línea)
  // o los perfiles de la comparación (ordenados a lo largo del eje que une los dos más alejados).
  // Entre perfiles vecinos se interpola linealmente; no se extrapola.
  S.sec = { src: null, A: null, B: null, drawing: 0, buf: 25, days: 30, v: "T", depth: null };
  let secLayer, secHint;

  const kmXY = (lat, lon, lat0, lon0) => [(lon - lon0) * 111.32 * Math.cos((lat0 * Math.PI) / 180), (lat - lat0) * 110.57];

  function projectOnLine(ps, A, B, buf) {
    const lat0 = (A[0] + B[0]) / 2, lon0 = (A[1] + B[1]) / 2;
    const a = kmXY(A[0], A[1], lat0, lon0), b = kmXY(B[0], B[1], lat0, lon0);
    const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
    const items = [];
    for (const p of ps) {
      const q = kmXY(p.lat, p.lon, lat0, lon0);
      const t = ((q[0] - a[0]) * dx + (q[1] - a[1]) * dy) / L;
      const c = Math.abs((q[0] - a[0]) * dy - (q[1] - a[1]) * dx) / L;
      if (buf != null && (c > buf || t < -5 || t > L + 5)) continue;
      items.push({ p, x: Math.max(0, Math.min(L, t)), c });
    }
    items.sort((u, v) => u.x - v.x);
    return { items, L, A, B };
  }

  function sectionData() {
    const sec = S.sec;
    if (sec.src === "cmp") {
      const ps = S.cmp.map((u) => S.byUid[u]).filter(Boolean);
      if (ps.length < 2) return { items: [], L: 0, need: "cmp" };
      let A = ps[0], B = ps[1], best = -1;
      for (const a of ps) for (const b of ps) {
        const d = Math.hypot(...kmXY(b.lat, b.lon, a.lat, a.lon));
        if (d > best) { best = d; A = a; B = b; }
      }
      // A = extremo más al oeste (o al norte si es casi meridional)
      if (A.lon > B.lon + 0.01 || (Math.abs(A.lon - B.lon) <= 0.01 && A.lat < B.lat)) [A, B] = [B, A];
      return projectOnLine(ps, [A.lat, A.lon], [B.lat, B.lon], null);
    }
    if (sec.src === "line" && sec.A && sec.B) {
      const since = periodStart(sec.days);
      const ps = S.data.profiles.filter((p) => S.byUid[p.uid] && S.show[p.cat] && new Date(p.t) >= since);
      return projectOnLine(ps, sec.A, sec.B, sec.buf);
    }
    return null;
  }

  function drawSecLayer() {
    if (!secLayer) secLayer = L.layerGroup().addTo(map);
    secLayer.clearLayers();
    const sec = S.sec, res = S.secRes;
    const ends = sec.src === "line" ? [sec.A, sec.B] : res && res.items.length >= 2 ? [res.A, res.B] : [];
    const pts = ends.filter(Boolean);
    if (pts.length === 2) L.polyline(pts, { color: "#111", weight: 3, opacity: 0.85, dashArray: sec.src === "cmp" ? "6 6" : null, interactive: false }).addTo(secLayer);
    pts.forEach((ll, i) => {
      L.marker(ll, { interactive: false, keyboard: false, zIndexOffset: 4000,
        icon: L.divIcon({ className: "", iconSize: [22, 22], html: `<div class="secpt">${i ? "B" : "A"}</div>` }) }).addTo(secLayer);
    });
    if (res) for (const { p } of res.items) {
      L.circleMarker([p.lat, p.lon], { radius: 11, color: "#111", weight: 1.5, fill: false, interactive: false }).addTo(secLayer);
    }
    secHint.getContainer().hidden = !sec.drawing;
    secHint.getContainer().textContent = sec.drawing === 1 ? "Toca el punto inicial (A) de la sección" : "Toca el punto final (B)";
    map.getContainer().style.cursor = sec.drawing ? "crosshair" : "";
  }

  function secPoint(ll) {
    const sec = S.sec;
    if (sec.drawing === 1) { sec.A = [ll.lat, ll.lng]; sec.B = null; sec.drawing = 2; drawSecLayer(); return; }
    sec.B = [ll.lat, ll.lng]; sec.drawing = 0; sec.src = "line";
    renderAll();
    $("section").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function secButtons(box) {
    const sec = S.sec;
    const tools = el("div", "p-tools");
    const b1 = el("button", "btn" + (sec.drawing ? "" : " primary"), sec.drawing ? "Cancelar trazado" : sec.src === "line" ? "Trazar otra línea" : "Trazar línea en el mapa");
    b1.onclick = () => {
      if (sec.drawing) { sec.drawing = 0; drawSecLayer(); renderSection(); return; }
      sec.drawing = 1; drawSecLayer(); renderSection();
      map.getContainer().scrollIntoView({ behavior: "smooth", block: "center" });
    };
    const b2 = el("button", "btn", `Usar perfiles de la comparación (${S.cmp.length})`);
    b2.disabled = S.cmp.length < 2;
    b2.title = "Agrega al menos 2 perfiles a la comparación";
    b2.onclick = () => { sec.src = "cmp"; sec.drawing = 0; renderAll(); };
    tools.append(b1, b2);
    if (sec.src) {
      const b3 = el("button", "btn", "Borrar sección");
      b3.onclick = () => { Object.assign(sec, { src: null, A: null, B: null, drawing: 0 }); renderAll(); };
      tools.append(b3);
    }
    box.append(tools);
  }

  function renderSection() {
    const box = $("section");
    box.replaceChildren();
    box.append(el("h2", "sec-title", "Sección vertical"));
    const sec = S.sec, res = S.secRes;
    secButtons(box);
    if (!sec.src) {
      box.append(el("p", "p-note", sec.drawing
        ? "Toca dos puntos en el mapa: el inicio (A) y el final (B) de la sección."
        : "Traza una línea en el mapa para ver la temperatura o salinidad en función de la distancia y la profundidad, con los perfiles cercanos a esa línea. También puedes usar los perfiles que agregaste a la comparación."));
      return;
    }

    // Opciones
    const opts = el("div", "p-opts");
    const segV = el("div", "seg");
    const hasS = res.items.some(({ p }) => p.S);
    if (!hasS) sec.v = "T";
    for (const [v, lab] of [["T", "Temperatura"], ["S", "Salinidad"]]) {
      const b = el("button", sec.v === v ? "on" : "", lab);
      b.disabled = v === "S" && !hasS;
      b.onclick = () => { sec.v = v; renderSection(); };
      segV.append(b);
    }
    if (hasArgo()) opts.append(segV);
    const maxZ = res.items.length ? Math.max(...res.items.map(({ p }) => Math.max(...p.z))) : 100;
    const anyArgo = res.items.some(({ p }) => p.cat === "argo");
    const depthSel = sec.depth ?? (anyArgo ? 500 : "all");
    const segZ = el("div", "seg");
    for (const [v, lab] of depthChoices()) {
      const b = el("button", depthSel === v ? "on" : "", lab);
      b.onclick = () => { sec.depth = v; renderSection(); };
      segZ.append(b);
    }
    opts.append(segZ);
    if (sec.src === "line") {
      const mkSel = (label, val, choices, fmt, set) => {
        const w = el("label", "ctl-label", label + " ");
        const s = el("select", "sel");
        for (const c of choices) { const o = el("option", null, fmt(c)); o.value = c; if (String(c) === String(val)) o.selected = true; s.append(o); }
        s.onchange = () => { set(s.value === "all" ? "all" : +s.value); renderAll(); };
        w.append(s);
        return w;
      };
      opts.append(
        mkSel("Ancho", sec.buf, hasArgo() ? [25, 50, 100, 200] : [5, 10, 25, 50, 100], (c) => `±${c} km`, (v) => (sec.buf = v)),
        mkSel("Período", sec.days, [7, 15, 30, 90, "all"], (c) => (c === "all" ? "Todo" : `${c} días`), (v) => (sec.days = v)));
    }
    box.append(opts);

    if (res.items.length < 2) {
      box.append(el("p", "p-note", sec.src === "line"
        ? `Hay ${res.items.length} perfil${res.items.length === 1 ? "" : "es"} a menos de ${sec.buf} km de la línea en ${perLabel(sec.days)}. Se necesitan al menos 2: aumenta el ancho o el período, o traza otra línea.`
        : "Agrega al menos 2 perfiles a la comparación."));
      return;
    }

    const zMax = depthSel === "all" ? niceDepth(maxZ) : depthSel;
    const wrap = el("div", "secwrap");
    const cv = el("canvas"), ov = el("canvas", "ov");
    wrap.append(cv, ov);
    box.append(wrap);
    const bar = el("div", "cbar");
    box.append(bar);
    requestAnimationFrame(() => drawSection(wrap, cv, ov, bar, res, zMax, sec.v));

    const ts = res.items.map(({ p }) => p.t).sort();
    const nA = res.items.filter(({ p }) => p.cat === "argo").length, nF = res.items.length - nA;
    const parts = [];
    if (nA) parts.push(`${nA} de flotadores Argo`);
    if (nF) parts.push(`${nF} de embarcaciones`);
    box.append(el("p", "p-note",
      `${res.items.length} perfiles (${parts.join(", ")}), del ${fmtShort(ts[0])} al ${fmtShort(ts.at(-1))}` +
      (sec.src === "line" ? `, a menos de ${sec.buf} km de la línea.` : ", proyectados sobre la línea punteada del mapa.") +
      ` Longitud de la sección: ${Math.round(res.L)} km.`));
    box.append(el("p", "p-note",
      "Triángulos: posición y fecha de cada perfil (tócalos para verlo). Entre perfiles vecinos se interpola en línea recta; las zonas sin color no tienen datos. Ojo: los perfiles pueden ser de días distintos."));

    // Tabla con todos los perfiles de la sección y su fecha de medición
    const det = el("details", "info secinfo");
    det.open = !!sec.tableOpen;
    det.addEventListener("toggle", () => (sec.tableOpen = det.open));
    det.append(el("summary", null, `Perfiles de la sección y fecha de medición (${res.items.length})`));
    const body = el("div", "info-body");
    const tb = el("table");
    const thead = el("thead"), trh = el("tr");
    for (const h of ["Km", "Plataforma", "Fecha y hora (Chile)"]) trh.append(el("th", null, h));
    thead.append(trh); tb.append(thead);
    const tbody = el("tbody");
    for (const { p, x } of res.items) {
      const tr = el("tr", p.uid === S.sel ? "cur" : "");
      const nm = el("td");
      const ic = el("i", `ic ${p.cat}`);
      nm.append(ic, S.plats[p.plat].name);
      tr.append(el("td", null, String(Math.round(x))), nm, el("td", null, fmtDayHour(p.t)));
      tr.onclick = () => select(p.uid, { from: "list" });
      tbody.append(tr);
    }
    tb.append(tbody); body.append(tb); det.append(body);
    box.append(det);
  }

  function drawSection(wrap, cv, ov, bar, res, zMax, v) {
    const W = Math.max(280, Math.min(wrap.clientWidth || 340, 900));
    const H = Math.round(Math.min(Math.max(W * 0.72, 260), 440));
    const dpr = window.devicePixelRatio || 1;
    for (const c of [cv, ov]) {
      c.width = W * dpr; c.height = H * dpr; c.style.width = W + "px"; c.style.height = H + "px";
      c.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const ctx = cv.getContext("2d");
    const m = { l: 48, r: 14, t: 64, b: 40 }; // arriba: espacio para las fechas
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const L0 = res.L;
    const X = (x) => m.l + (x / L0) * iw, Y = (z) => m.t + (z / zMax) * ih;

    // Rejilla de valores: filas = profundidad, columnas = distancia
    const nz = 120, nx = Math.max(40, Math.min(240, Math.round(iw / 2)));
    const zs = Array.from({ length: nz }, (_, i) => (i / (nz - 1)) * zMax);
    const cols = res.items.map(({ p, x }) => ({ x, p, vals: zs.map((z) => (z > Math.max(...p.z) + 5 ? null : valueAt(p, z, v))) }));
    const x0 = cols[0].x, x1 = cols.at(-1).x;
    const xs = Array.from({ length: nx }, (_, j) => x0 + ((x1 - x0) * j) / (nx - 1));
    const grid = zs.map(() => new Array(nx).fill(null));
    let k = 0;
    xs.forEach((x, j) => {
      while (k < cols.length - 2 && cols[k + 1].x < x) k++;
      const a = cols[k], b = cols[k + 1];
      const f = b.x - a.x < 1e-6 ? 0 : (x - a.x) / (b.x - a.x);
      for (let i = 0; i < nz; i++) {
        const va = a.vals[i], vb = b.vals[i];
        // misma posición (perfiles repetidos): promedio de los que tengan dato
        if (b.x - a.x < 1e-6) grid[i][j] = va != null && vb != null ? (va + vb) / 2 : va ?? vb;
        else grid[i][j] = va != null && vb != null ? va + f * (vb - va) : null;
      }
    });
    const all = grid.flat().filter((q) => q != null);
    ctx.fillStyle = cssVar("--card") || "#fff";
    ctx.fillRect(0, 0, W, H);
    if (!all.length) {
      ctx.fillStyle = cssVar("--muted"); ctx.font = "13px system-ui"; ctx.textAlign = "center";
      ctx.fillText("Sin datos comunes a estas profundidades", W / 2, H / 2);
      bar.replaceChildren();
      return;
    }
    let lo = Math.min(...all), hi = Math.max(...all);
    const minSpan = v === "S" ? 0.1 : 1;
    if (hi - lo < minSpan) { const c = (lo + hi) / 2; lo = c - minSpan / 2; hi = c + minSpan / 2; }
    const stops = v === "S" ? S_STOPS : TEMP_STOPS;
    const color = (q) => ramp(stops, (q - lo) / (hi - lo));

    // Campo de color
    const cw = (X(xs[1] ?? xs[0]) - X(xs[0])) || 2, ch = ih / (nz - 1);
    for (let i = 0; i < nz; i++) for (let j = 0; j < nx; j++) {
      const q = grid[i][j];
      if (q == null) continue;
      ctx.fillStyle = color(q);
      ctx.fillRect(X(xs[j]) - cw / 2, Y(zs[i]) - ch / 2, cw + 0.6, ch + 0.6);
    }
    // Isolíneas (marching squares)
    const step = niceTicks(lo, hi, 7).step;
    ctx.strokeStyle = "rgba(0,0,0,.45)"; ctx.lineWidth = 0.9;
    ctx.save(); ctx.beginPath(); ctx.rect(m.l, m.t, iw, ih); ctx.clip();
    for (let lv = Math.ceil(lo / step) * step; lv <= hi; lv += step) {
      ctx.beginPath();
      for (let i = 0; i < nz - 1; i++) for (let j = 0; j < nx - 1; j++) {
        const a = grid[i][j], b = grid[i][j + 1], c = grid[i + 1][j + 1], d = grid[i + 1][j];
        if (a == null || b == null || c == null || d == null) continue;
        const P = [];
        const cut = (v1, v2, x1, y1, x2, y2) => {
          if ((v1 > lv) === (v2 > lv)) return;
          const f = (lv - v1) / (v2 - v1);
          P.push([x1 + f * (x2 - x1), y1 + f * (y2 - y1)]);
        };
        const xa = X(xs[j]), xb = X(xs[j + 1]), ya = Y(zs[i]), yb = Y(zs[i + 1]);
        cut(a, b, xa, ya, xb, ya); cut(b, c, xb, ya, xb, yb); cut(d, c, xa, yb, xb, yb); cut(a, d, xa, ya, xa, yb);
        for (let s = 0; s + 1 < P.length; s += 2) { ctx.moveTo(P[s][0], P[s][1]); ctx.lineTo(P[s + 1][0], P[s + 1][1]); }
      }
      ctx.stroke();
    }
    // Posición de las mediciones: línea blanca hasta la profundidad máxima de cada perfil
    ctx.strokeStyle = "rgba(255,255,255,.75)"; ctx.lineWidth = 1;
    for (const c of cols) {
      ctx.beginPath(); ctx.moveTo(X(c.x), m.t); ctx.lineTo(X(c.x), Y(Math.min(zMax, Math.max(...c.p.z)))); ctx.stroke();
    }
    ctx.restore();

    // Ejes
    ctx.strokeStyle = cssVar("--line"); ctx.lineWidth = 1; ctx.strokeRect(m.l + 0.5, m.t + 0.5, iw, ih);
    ctx.fillStyle = cssVar("--muted"); ctx.font = "11px system-ui, sans-serif";
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    const yt = niceTicks(0, zMax, 6);
    for (const z of yt.ticks) { ctx.fillText(String(z), m.l - 6, Y(z)); }
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    const xt = niceTicks(0, L0, W < 400 ? 4 : 6);
    for (const x of xt.ticks) ctx.fillText(String(x), X(x), m.t + ih + 5);
    ctx.font = "600 11px system-ui, sans-serif"; ctx.fillStyle = cssVar("--ink");
    ctx.fillText("Distancia desde A (km)", m.l + iw / 2, H - 15);
    ctx.textBaseline = "middle";
    ctx.textAlign = "right"; ctx.fillText("A", m.l - 8, m.t - 7);
    ctx.textAlign = "left"; ctx.fillText("B", m.l + iw + 3, m.t - 7);
    ctx.save(); ctx.translate(12, m.t + ih / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = "center"; ctx.textBaseline = "middle";
    ctx.fillText("Profundidad (m)", 0, 0); ctx.restore();
    // Triángulos con la posición de cada perfil
    for (const c of cols) {
      const x = X(c.x);
      ctx.fillStyle = c.p.uid === S.sel ? "#111" : cssVar(`--${c.p.cat}`);
      ctx.beginPath(); ctx.moveTo(x - 5, m.t - 10); ctx.lineTo(x + 5, m.t - 10); ctx.lineTo(x, m.t - 2); ctx.closePath(); ctx.fill();
    }
    // Fecha de medición sobre cada triángulo (vertical). Si se tapan, se omiten algunas:
    // la tabla "Perfiles de la sección" las tiene todas.
    ctx.font = "10.5px system-ui, sans-serif"; ctx.fillStyle = cssVar("--ink");
    ctx.textAlign = "left"; ctx.textBaseline = "middle";
    let lastX = -1e9, lastTxt = "";
    for (const c of cols) {
      const x = X(c.x), txt = fmtShort(c.p.t);
      if (x - lastX < 12 || (txt === lastTxt && x - lastX < 40)) continue;
      ctx.save(); ctx.translate(x, m.t - 13); ctx.rotate(-Math.PI / 2); ctx.fillText(txt, 0, 0); ctx.restore();
      lastX = x; lastTxt = txt;
    }

    // Barra de colores
    const unit = v === "S" ? "PSU" : "°C";
    const dec = v === "S" ? 2 : 1;
    bar.replaceChildren(
      el("span", null, lo.toFixed(dec)),
      Object.assign(el("span", "bar"), { style: `background:linear-gradient(90deg,${[0, .25, .5, .75, 1].map((f) => ramp(stops, f)).join(",")})` }),
      el("span", null, `${hi.toFixed(dec)} ${unit}`),
      el("span", "cb-note", `· isolíneas cada ${+step.toFixed(3)} ${unit}`));

    // Lectura al tocar
    const octx = ov.getContext("2d");
    let hideT;
    const read = (ev) => {
      const r = ov.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W, py = ((ev.clientY - r.top) / r.height) * H;
      octx.clearRect(0, 0, W, H);
      if (py < m.t) { // zona de triángulos: abrir el perfil más cercano
        if (ev.type !== "pointerdown") return;
        let best = cols[0];
        for (const c of cols) if (Math.abs(X(c.x) - px) < Math.abs(X(best.x) - px)) best = c;
        if (Math.abs(X(best.x) - px) < 14) select(best.p.uid, { from: "list" });
        return;
      }
      if (px < m.l || px > m.l + iw || py > m.t + ih) return;
      const x = ((px - m.l) / iw) * L0, z = ((py - m.t) / ih) * zMax;
      let j = -1;
      if (x >= x0 && x <= x1 && x1 > x0) j = Math.round(((x - x0) / (x1 - x0)) * (nx - 1));
      const i = Math.round((z / zMax) * (nz - 1));
      const q = j >= 0 ? grid[i]?.[j] : null;
      const txt = `${q == null ? "sin datos" : q.toFixed(v === "S" ? 3 : 2) + " " + unit} · ${Math.round(z)} m · ${Math.round(x)} km`;
      // Fecha de los perfiles usados para ese punto (los dos vecinos de la interpolación)
      let txt2 = "";
      if (j >= 0) {
        let kk = 0;
        while (kk < cols.length - 2 && cols[kk + 1].x < x) kk++;
        const da = fmtShort(cols[kk].p.t), db = fmtShort(cols[kk + 1].p.t);
        txt2 = da === db ? `Medido el ${da}` : `Entre perfiles del ${da} y del ${db}`;
      }
      octx.strokeStyle = "#111"; octx.lineWidth = 1.5;
      octx.beginPath(); octx.arc(px, py, 5, 0, 7); octx.stroke();
      octx.font = "600 11px system-ui, sans-serif";
      const tw = Math.max(octx.measureText(txt).width, txt2 ? octx.measureText(txt2).width : 0) + 14;
      const th = txt2 ? 36 : 22;
      let tx = px + 10; if (tx + tw > W - 2) tx = px - 10 - tw; tx = Math.max(2, tx);
      let ty = py - th - 8; if (ty < 2) ty = py + 10;
      octx.fillStyle = "rgba(16,34,46,.92)"; octx.fillRect(tx, ty, tw, th);
      octx.fillStyle = "#fff"; octx.textBaseline = "middle"; octx.textAlign = "left"; octx.fillText(txt, tx + 7, ty + 11);
      if (txt2) { octx.font = "11px system-ui, sans-serif"; octx.fillText(txt2, tx + 7, ty + 26); }
      clearTimeout(hideT); hideT = setTimeout(() => octx.clearRect(0, 0, W, H), 4000);
    };
    ov.onpointermove = read;
    ov.onpointerdown = read;
  }

  // ── comparar regiones en el tiempo ──────────────────────────────────────
  // Las regiones vienen de perfiles.config.mjs (data.regions). Cada perfil se asigna a la
  // región cuyo polígono contiene su posición; los de fuera no entran en la comparación.
  S.reg = { off: new Set(), view: "serie", metric: "10", depth: "all", showMap: true, per: "all", avg: null };
  // Agrupación de la línea de promedio: día, semana (desde el lunes) o mes, en hora de Chile
  const AVG = {
    dia: { label: "Diario", key: (iso) => dayKey(iso), gap: 3.5 * 86400e3, txt: (t) => `promedio del ${fmtShort(new Date(t).toISOString())}` },
    semana: { label: "Semanal", gap: 15 * 86400e3,
      key: (iso) => { const d = new Date(dayKey(iso) + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); },
      txt: (t, k) => `promedio de la semana del ${fmtShort(k + "T15:00:00Z")}` },
    mes: { label: "Mensual", gap: 45 * 86400e3, key: (iso) => dayKey(iso).slice(0, 7),
      txt: (t, k) => `promedio de ${new Date(k + "-15T12:00:00Z").toLocaleDateString("es-CL", { month: "long", year: "numeric", timeZone: TZ })}` },
  };
  let regLayer;

  function inPoly(lat, lon, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [yi, xi] = poly[i], [yj, xj] = poly[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
  }
  const regionsList = () => S.data?.regions || [];
  function regionOf(p) {
    if (p._reg === undefined) p._reg = regionsList().find((r) => inPoly(p.lat, p.lon, r.poly))?.key ?? null;
    return p._reg;
  }
  const dayKey = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });

  // Valor del perfil según la opción elegida: superficie, una profundidad fija o el fondo
  const METRICS = [["sup", "Superficie (primer dato ≤ 10 m)"], ["10", "10 m"], ["25", "25 m"], ["50", "50 m"], ["75", "75 m"], ["fondo", "Fondo (medición más profunda)"]];
  function metricOf(p, mt) {
    if (mt === "sup") {
      for (let i = 0; i < p.z.length; i++) if (p.T[i] != null) return p.z[i] <= 10 ? { val: p.T[i], z: p.z[i] } : null;
      return null;
    }
    if (mt === "fondo") {
      for (let i = p.z.length - 1; i >= 0; i--) if (p.T[i] != null) return { val: p.T[i], z: p.z[i] };
      return null;
    }
    const z = +mt, val = valueAt(p, z, "T");
    return val == null ? null : { val, z };
  }

  // Marcas de fecha para un eje de tiempo (ms)
  function timeTicks(x0, x1) {
    const days = (x1 - x0) / 86400e3;
    const step = [1, 2, 3, 5, 7, 10, 14].find((s) => days / s <= 6);
    if (!step) { // marcas mensuales (día 1 de cada mes); cada 2 meses si son muchos
      const every = days > 200 ? 2 : 1;
      const out = [];
      const d0 = new Date(x0);
      for (let y = d0.getUTCFullYear(), mo = d0.getUTCMonth(); ; mo++) {
        const t = Date.UTC(y, mo, 1, 3);
        if (t > x1) break;
        if (t >= x0 && (new Date(t).getUTCMonth() % every === 0)) {
          out.push({ v: t, label: new Date(t + 2 * 3600e3).toLocaleDateString("es-CL", { timeZone: TZ, month: "short" }) });
        }
      }
      return out;
    }
    const out = [];
    const d0 = new Date(x0);
    let t = Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth(), d0.getUTCDate(), 3); // ~00:00 en Chile
    for (; t <= x1; t += 86400e3) {
      if (t < x0) continue;
      const lab = fmtShort(new Date(t + 2 * 3600e3).toISOString());
      const dom = +new Date(t + 2 * 3600e3).toLocaleDateString("en-CA", { timeZone: TZ }).slice(8, 10);
      if (step === 1 || (dom - 1) % step === 0) out.push({ v: t, label: lab });
    }
    return out;
  }

  function drawRegLayer() {
    if (!regLayer) regLayer = L.layerGroup().addTo(map);
    regLayer.clearLayers();
    if (!S.reg.showMap) return;
    for (const r of regionsList()) {
      L.polygon(r.poly, { color: r.color, weight: 1.5, opacity: 0.8, dashArray: "5 5", fillOpacity: 0.04, interactive: false }).addTo(regLayer);
      const lats = r.poly.map((q) => q[0]);
      const mid = (Math.min(...lats) + Math.max(...lats)) / 2;
      const west = Math.min(...r.poly.map((q) => q[1]));
      L.marker([mid, Math.max(west + 0.08, -74.2)], { interactive: false, keyboard: false,
        icon: L.divIcon({ className: "", iconSize: null, html: `<span class="reglab" style="color:${r.color}">${r.name}</span>` }) }).addTo(regLayer);
    }
  }

  function renderRegions() {
    const box = $("regions");
    box.replaceChildren();
    const regs = regionsList();
    if (!regs.length || !S.data) { box.hidden = true; return; }
    box.hidden = false;
    box.append(el("h2", "sec-title", "Comparar regiones en el tiempo"));

    const t1 = Date.now(), t0 = periodStart(S.reg.per);
    const profs = S.data.profiles.filter((p) => S.byUid[p.uid] && S.show[p.cat] && inPer(p, S.reg.per));
    const byReg = Object.fromEntries(regs.map((r) => [r.key, []]));
    let outside = 0;
    for (const p of profs) { const k = regionOf(p); if (k) byReg[k].push(p); else outside++; }
    for (const k in byReg) byReg[k].sort((a, b) => a.t.localeCompare(b.t));

    // Selector de regiones
    const chips = el("div", "p-opts regchips");
    for (const r of regs) {
      const c = el("button", "chip" + (S.reg.off.has(r.key) ? " off" : ""));
      const sw = el("i"); sw.style.background = r.color; sw.style.borderRadius = "3px";
      c.append(sw, `${r.name} (${byReg[r.key].length})`);
      c.title = r.detail;
      c.onclick = () => { S.reg.off.has(r.key) ? S.reg.off.delete(r.key) : S.reg.off.add(r.key); renderRegions(); };
      chips.append(c);
    }
    box.append(chips);

    const opts = el("div", "p-opts");
    const segV = el("div", "seg");
    for (const [v, lab] of [["serie", "Serie de tiempo"], ["tz", "Tiempo–profundidad"]]) {
      const b = el("button", S.reg.view === v ? "on" : "", lab);
      b.onclick = () => { S.reg.view = v; renderRegions(); };
      segV.append(b);
    }
    opts.append(segV);
    const perSel = el("select", "sel");
    for (const [v, t] of [[30, "30 días"], [90, "90 días"], [180, "180 días"], ["all", "Todo el registro"]]) {
      const o = el("option", null, t); o.value = v; o.selected = String(v) === String(S.reg.per); perSel.append(o);
    }
    perSel.onchange = () => { S.reg.per = perSel.value === "all" ? "all" : +perSel.value; renderRegions(); };
    const perLab = el("label", "ctl-label", "Período "); perLab.append(perSel);
    opts.append(perLab);
    const mapBtn = el("button", "btn", S.reg.showMap ? "Ocultar regiones en el mapa" : "Mostrar regiones en el mapa");
    mapBtn.onclick = () => { S.reg.showMap = !S.reg.showMap; drawRegLayer(); renderRegions(); };
    opts.append(mapBtn);
    box.append(opts);

    const active = regs.filter((r) => !S.reg.off.has(r.key));
    if (S.reg.view === "serie") renderRegSeries(box, active, byReg, t0, t1);
    else renderRegTZ(box, active, byReg, t0, t1);

    const lim = el("p", "p-note");
    lim.textContent = "Regiones: " + regs.map((r) => `${r.name} (${r.detail})`).join(" · ") +
      ". Cada región va desde la costa hasta 74.5°W." + (outside ? ` ${outside} perfil${outside === 1 ? "" : "es"} quedan fuera de las regiones y no se incluyen.` : "");
    box.append(lim);
  }

  function renderRegSeries(box, active, byReg, t0, t1) {
    const row = el("div", "p-opts");
    const lab = el("label", "ctl-label", "Temperatura en ");
    const sel = el("select", "sel");
    for (const [v, t] of METRICS) { const o = el("option", null, t); o.value = v; o.selected = v === S.reg.metric; sel.append(o); }
    sel.onchange = () => { S.reg.metric = sel.value; renderRegions(); };
    lab.append(sel); row.append(lab);
    const avg = S.reg.avg || ((t1 - t0) / 86400e3 > 90 ? "semana" : "dia");
    const segA = el("div", "seg");
    for (const k of ["dia", "semana", "mes"]) {
      const b = el("button", avg === k ? "on" : "", AVG[k].label);
      b.onclick = () => { S.reg.avg = k; renderRegions(); };
      segA.append(b);
    }
    const la = el("span", "ctl-label", "Promedio"); row.append(la, segA);
    box.append(row);

    const mt = S.reg.metric;
    const series = [], stats = [];
    for (const r of active) {
      const pts = [];
      for (const p of byReg[r.key]) {
        const m = metricOf(p, mt);
        if (m) pts.push([new Date(p.t).getTime(), m.val, { p, z: m.z }]);
      }
      // Promedio por día, semana o mes (hora de Chile)
      const days = new Map(), dayset = new Set();
      for (const q of pts) {
        const k = AVG[avg].key(q[2].p.t), d = days.get(k) || { t: 0, v: 0, n: 0, k };
        d.t += q[0]; d.v += q[1]; d.n++; days.set(k, d); dayset.add(dayKey(q[2].p.t));
      }
      const daily = [...days.values()].map((d) => [d.t / d.n, d.v / d.n, { n: d.n, daily: true, k: d.k }]).sort((a, b) => a[0] - b[0]);
      series.push({ name: r.name, color: r.color, dots: true, noLine: true, pts, r: 3.6 });
      series.push({ name: r.name, color: r.color, width: 2.2, pts: daily, breakGap: AVG[avg].gap });
      const vals = pts.map((q) => q[1]);
      stats.push({ r, n: pts.length, nDays: dayset.size, mean: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null,
        min: vals.length ? Math.min(...vals) : null, max: vals.length ? Math.max(...vals) : null, last: pts.at(-1) });
    }
    const chart = el("div", "chart");
    box.append(chart);
    const mtLabel = METRICS.find((x) => x[0] === mt)[1].replace(" (primer dato ≤ 10 m)", "").replace(" (medición más profunda)", "");
    requestAnimationFrame(() => plot(chart, series, {
      xLabel: "Fecha (hora de Chile)", yLabel: `Temperatura ${/^\d/.test(mtLabel) ? "a " + mtLabel : "en " + mtLabel.toLowerCase()} (°C)`,
      yDown: false, fixedX: [t0, t1], xTicks: timeTicks, minSpanX: 1, noSeriesName: true,
      height: (W) => Math.min(Math.max(W * 0.68, 250), 400),
      tip: (p, s) => p[2].daily
        ? `${s.name} · ${AVG[avg].txt(p[0], p[2].k)}: ${p[1].toFixed(2)} °C (${p[2].n} perfil${p[2].n === 1 ? "" : "es"})`
        : `${s.name} · ${fmtDayHour(p[2].p.t)} · ${p[1].toFixed(2)} °C a ${Math.round(p[2].z)} m`,
    }));
    if (mt === "fondo") box.append(el("p", "p-note", "La profundidad del fondo cambia de un lance a otro: toca un punto para ver a qué profundidad se midió."));
    box.append(el("p", "p-note", `Puntos: cada perfil · línea: promedio ${{ dia: "diario", semana: "semanal", mes: "mensual" }[avg]} de la región (se corta si hay un hueco largo sin datos). Toca el gráfico para leer los valores.`));

    // Tabla resumen
    const tb = el("table", "regtable");
    const trh = el("tr");
    for (const h of ["Región", "Perfiles", "Promedio", "Mín–máx", "Último"]) trh.append(el("th", null, h));
    const thead = el("thead"); thead.append(trh); tb.append(thead);
    const tbody = el("tbody");
    for (const s of stats) {
      const tr = el("tr");
      const nm = el("td"); const sw = el("i", "sw"); sw.style.background = s.r.color; nm.append(sw, s.r.name);
      tr.append(nm, (() => { const td = el("td", "nw"); td.append(String(s.n)); if (s.n) td.append(el("small", "blk", `en ${s.nDays} día${s.nDays === 1 ? "" : "s"}`)); return td; })(),
        el("td", null, s.mean != null ? `${s.mean.toFixed(1)} °C` : "—"),
        el("td", "nw", s.min != null ? `${s.min.toFixed(1)}–${s.max.toFixed(1)}` : "—"),
        (() => { const td = el("td", "nw"); if (s.last) td.append(`${s.last[1].toFixed(1)} °C`, el("small", "blk", fmtShort(s.last[2].p.t))); else td.textContent = "—"; return td; })());
      tbody.append(tr);
    }
    tb.append(tbody);
    box.append(tb);
  }

  function renderRegTZ(box, active, byReg, t0, t1) {
    const row = el("div", "p-opts");
    const segZ = el("div", "seg");
    for (const [v, lab] of [[25, "25 m"], [50, "50 m"], ["all", "Todo"]]) {
      const b = el("button", S.reg.depth === v ? "on" : "", lab);
      b.onclick = () => { S.reg.depth = v; renderRegions(); };
      segZ.append(b);
    }
    row.append(segZ); box.append(row);

    const all = active.flatMap((r) => byReg[r.key]);
    const maxZ = all.length ? Math.max(...all.map((p) => Math.max(...p.z))) : 50;
    const zMax = S.reg.depth === "all" ? niceDepth(maxZ) : S.reg.depth;
    const nz = 60, zs = Array.from({ length: nz }, (_, i) => (i / (nz - 1)) * zMax);

    // Perfil promedio diario por región
    const perReg = active.map((r) => {
      const days = new Map();
      for (const p of byReg[r.key]) {
        const k = dayKey(p.t);
        const d = days.get(k) || { t: 0, n: 0, sum: zs.map(() => 0), cnt: zs.map(() => 0) };
        d.t += new Date(p.t).getTime(); d.n++;
        zs.forEach((z, i) => { const v = valueAt(p, z, "T"); if (v != null) { d.sum[i] += v; d.cnt[i]++; } });
        days.set(k, d);
      }
      const cols = [...days.values()].map((d) => ({ t: d.t / d.n, n: d.n, vals: d.sum.map((s, i) => (d.cnt[i] ? s / d.cnt[i] : null)) }))
        .sort((a, b) => a.t - b.t);
      return { r, cols };
    });
    const vals = perReg.flatMap((x) => x.cols.flatMap((c) => c.vals)).filter((v) => v != null);
    if (!vals.length) { box.append(el("p", "p-note", "No hay perfiles en las regiones seleccionadas.")); return; }
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (hi - lo < 1) { const c = (lo + hi) / 2; lo = c - 0.5; hi = c + 0.5; }

    const bar = el("div", "cbar");
    const step = niceTicks(lo, hi, 7).step;
    bar.append(el("span", null, lo.toFixed(1)),
      Object.assign(el("span", "bar"), { style: `background:linear-gradient(90deg,${[0, .25, .5, .75, 1].map((f) => ramp(TEMP_STOPS, f)).join(",")})` }),
      el("span", null, `${hi.toFixed(1)} °C`), el("span", "cb-note", `· misma escala para todas las regiones · isolíneas cada ${+step.toFixed(2)} °C`));
    box.append(bar);

    for (const { r, cols } of perReg) {
      const h = el("div", "tzhead");
      const sw = el("i", "sw"); sw.style.background = r.color;
      h.append(sw, el("b", null, r.name), el("span", null, ` ${r.detail} · ${cols.reduce((a, c) => a + c.n, 0)} perfiles en ${cols.length} días`));
      box.append(h);
      if (!cols.length) { box.append(el("p", "p-note", "Sin perfiles en este período.")); continue; }
      const wrap = el("div", "secwrap");
      const cv = el("canvas"), ov = el("canvas", "ov");
      wrap.append(cv, ov); box.append(wrap);
      requestAnimationFrame(() => drawTZ(wrap, cv, ov, cols, zs, zMax, t0, t1, lo, hi, step));
    }
    box.append(el("p", "p-note",
      "Cada columna es el perfil promedio de la región en un día (hora de Chile); las marcas de arriba indican los días con datos. " +
      "Entre días con datos se interpola si están a 3 días o menos; si no, queda en blanco."));
  }

  function drawTZ(wrap, cv, ov, cols, zs, zMax, t0, t1, lo, hi, step) {
    const W = Math.max(280, Math.min(wrap.clientWidth || 340, 900));
    const H = Math.round(Math.min(Math.max(W * 0.42, 150), 240));
    const dpr = window.devicePixelRatio || 1;
    for (const c of [cv, ov]) {
      c.width = W * dpr; c.height = H * dpr; c.style.width = W + "px"; c.style.height = H + "px";
      c.getContext("2d").setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    const ctx = cv.getContext("2d");
    const m = { l: 44, r: 10, t: 10, b: 24 };
    const iw = W - m.l - m.r, ih = H - m.t - m.b;
    const X = (t) => m.l + ((t - t0) / (t1 - t0)) * iw, Y = (z) => m.t + (z / zMax) * ih;
    const nz = zs.length, nx = Math.max(40, Math.min(220, Math.round(iw / 2)));
    const ts = Array.from({ length: nx }, (_, j) => t0 + ((t1 - t0) * j) / (nx - 1));
    const MAXGAP = 3 * 86400e3, HALF = 0.5 * 86400e3;
    const grid = zs.map(() => new Array(nx).fill(null));
    const src = new Array(nx).fill(null);
    ts.forEach((t, j) => {
      let k = cols.findIndex((c) => c.t >= t);
      const b = k === -1 ? null : cols[k], a = k === -1 ? cols.at(-1) : k > 0 ? cols[k - 1] : null;
      for (let i = 0; i < nz; i++) {
        let v = null;
        if (a && b && b.t - a.t <= MAXGAP) {
          const va = a.vals[i], vb = b.vals[i], f = (t - a.t) / (b.t - a.t || 1);
          if (va != null && vb != null) v = va + f * (vb - va);
        } else {
          const near = [a, b].filter(Boolean).sort((p, q) => Math.abs(p.t - t) - Math.abs(q.t - t))[0];
          if (near && Math.abs(near.t - t) <= HALF) v = near.vals[i];
        }
        grid[i][j] = v;
      }
      src[j] = a && b && b.t - a.t <= MAXGAP ? [a, b] : null;
    });
    ctx.fillStyle = cssVar("--card") || "#fff"; ctx.fillRect(0, 0, W, H);
    const cw = (X(ts[1]) - X(ts[0])) || 2, ch = ih / (nz - 1);
    for (let i = 0; i < nz; i++) for (let j = 0; j < nx; j++) {
      const q = grid[i][j]; if (q == null) continue;
      ctx.fillStyle = ramp(TEMP_STOPS, (q - lo) / (hi - lo));
      ctx.fillRect(X(ts[j]) - cw / 2, Y(zs[i]) - ch / 2, cw + 0.6, ch + 0.6);
    }
    // Isolíneas
    ctx.save(); ctx.beginPath(); ctx.rect(m.l, m.t, iw, ih); ctx.clip();
    ctx.strokeStyle = "rgba(0,0,0,.45)"; ctx.lineWidth = 0.9;
    for (let lv = Math.ceil(lo / step) * step; lv <= hi; lv += step) {
      ctx.beginPath();
      for (let i = 0; i < nz - 1; i++) for (let j = 0; j < nx - 1; j++) {
        const a = grid[i][j], b = grid[i][j + 1], c = grid[i + 1][j + 1], d = grid[i + 1][j];
        if (a == null || b == null || c == null || d == null) continue;
        const P = [];
        const cut = (v1, v2, x1, y1, x2, y2) => { if ((v1 > lv) === (v2 > lv)) return; const f = (lv - v1) / (v2 - v1); P.push([x1 + f * (x2 - x1), y1 + f * (y2 - y1)]); };
        const xa = X(ts[j]), xb = X(ts[j + 1]), ya = Y(zs[i]), yb = Y(zs[i + 1]);
        cut(a, b, xa, ya, xb, ya); cut(b, c, xb, ya, xb, yb); cut(d, c, xa, yb, xb, yb); cut(a, d, xa, ya, xa, yb);
        for (let s = 0; s + 1 < P.length; s += 2) { ctx.moveTo(P[s][0], P[s][1]); ctx.lineTo(P[s + 1][0], P[s + 1][1]); }
      }
      ctx.stroke();
    }
    ctx.restore();
    // Ejes y marcas de días con datos
    ctx.strokeStyle = cssVar("--line"); ctx.lineWidth = 1; ctx.strokeRect(m.l + 0.5, m.t + 0.5, iw, ih);
    ctx.fillStyle = cssVar("--muted"); ctx.font = "10.5px system-ui, sans-serif";
    ctx.textAlign = "right"; ctx.textBaseline = "middle";
    for (const z of niceTicks(0, zMax, 4).ticks) ctx.fillText(`${z} m`, m.l - 5, Y(z));
    ctx.textAlign = "center"; ctx.textBaseline = "top";
    for (const { v, label } of timeTicks(t0, t1)) ctx.fillText(label, X(v), m.t + ih + 5);
    ctx.fillStyle = cssVar("--ink");
    for (const c of cols) { ctx.beginPath(); ctx.moveTo(X(c.t) - 3.5, m.t - 7); ctx.lineTo(X(c.t) + 3.5, m.t - 7); ctx.lineTo(X(c.t), m.t - 1); ctx.closePath(); ctx.fill(); }

    // Lectura al tocar
    const octx = ov.getContext("2d");
    let hideT;
    ov.onpointermove = ov.onpointerdown = (ev) => {
      const r = ov.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W, py = ((ev.clientY - r.top) / r.height) * H;
      octx.clearRect(0, 0, W, H);
      if (px < m.l || px > m.l + iw || py < m.t || py > m.t + ih) return;
      const j = Math.round(((px - m.l) / iw) * (nx - 1)), i = Math.round(((py - m.t) / ih) * (nz - 1));
      const q = grid[i]?.[j], t = ts[j], z = zs[i];
      const near = cols.reduce((a, c) => (Math.abs(c.t - t) < Math.abs(a.t - t) ? c : a));
      const txt = `${q == null ? "sin datos" : q.toFixed(2) + " °C"} · ${Math.round(z)} m · ${fmtShort(new Date(t).toISOString())}`;
      const txt2 = Math.abs(near.t - t) <= HALF
        ? `Promedio del ${fmtShort(new Date(near.t).toISOString())} (${near.n} perfil${near.n === 1 ? "" : "es"})`
        : src[j] ? `Interpolado entre el ${fmtShort(new Date(src[j][0].t).toISOString())} y el ${fmtShort(new Date(src[j][1].t).toISOString())}` : "";
      octx.strokeStyle = "#111"; octx.lineWidth = 1.5; octx.beginPath(); octx.arc(px, py, 5, 0, 7); octx.stroke();
      octx.font = "600 11px system-ui, sans-serif";
      const tw = Math.max(octx.measureText(txt).width, txt2 ? octx.measureText(txt2).width : 0) + 14, th = txt2 ? 36 : 22;
      let tx = px + 10; if (tx + tw > W - 2) tx = px - 10 - tw; tx = Math.max(2, tx);
      let ty = py - th - 8; if (ty < 2) ty = Math.min(py + 10, H - th - 2);
      octx.fillStyle = "rgba(16,34,46,.92)"; octx.fillRect(tx, ty, tw, th);
      octx.fillStyle = "#fff"; octx.textBaseline = "middle"; octx.textAlign = "left"; octx.fillText(txt, tx + 7, ty + 11);
      if (txt2) { octx.font = "11px system-ui, sans-serif"; octx.fillText(txt2, tx + 7, ty + 26); }
      clearTimeout(hideT); hideT = setTimeout(() => octx.clearRect(0, 0, W, H), 4000);
    };
  }

  // ── controles ───────────────────────────────────────────────────────────
  function initControls() {
    for (const b of document.querySelectorAll("#colorMode button")) {
      b.onclick = () => {
        S.colorMode = b.dataset.v;
        document.querySelectorAll("#colorMode button").forEach((x) => x.classList.toggle("on", x === b));
        renderAll();
      };
    }
    for (const b of document.querySelectorAll("#period button")) {
      b.onclick = () => {
        S.period = b.dataset.v === "all" ? "all" : +b.dataset.v;
        document.querySelectorAll("#period button").forEach((x) => x.classList.toggle("on", x === b));
        renderAll();
      };
    }
    $("levelZ").onchange = (e) => { S.level.z = +e.target.value; renderAll(); };
    for (const [id, key] of [["levelVar", "v"], ["levelSet", "set"]]) {
      for (const b of document.querySelectorAll(`#${id} button`)) {
        b.onclick = () => {
          S.level[key] = b.dataset.v;
          document.querySelectorAll(`#${id} button`).forEach((x) => x.classList.toggle("on", x === b));
          drawMap(); drawLegend();
        };
      }
    }
    for (const c of document.querySelectorAll(".chip[data-cat]")) {
      c.onclick = () => {
        const cat = c.dataset.cat;
        S.show[cat] = !S.show[cat];
        c.classList.toggle("off", !S.show[cat]);
        renderAll();
      };
    }
    $("refresh").onclick = load;
    let rt;
    addEventListener("resize", () => { clearTimeout(rt); rt = setTimeout(() => { renderPanel(); renderSection(); renderRegions(); }, 200); });
    matchMedia("(prefers-color-scheme: dark)").addEventListener?.("change", renderAll);
  }

  function renderAll() {
    S.secRes = S.data && S.sec.src ? sectionData() : null;
    drawMap(); drawLegend(); drawRegLayer(); drawSecLayer(); renderPanel(); renderSection(); renderRegions(); renderList();
  }

  // Fecha del perfil más antiguo, p. ej. "15 abr 2026"
  const sinceLabel = (data) => {
    const t = data.profiles.at(-1)?.t || data.since;
    return t ? new Date(t).toLocaleDateString("es-CL", { timeZone: TZ, day: "numeric", month: "short", year: "numeric" }) : "";
  };
  function agoShort(iso) {
    const m = Math.round((Date.now() - new Date(iso)) / 60e3);
    if (m < 60) return `${Math.max(m, 0)} min`;
    const h = Math.round(m / 60);
    return h < 48 ? `${h} h` : `${Math.round(h / 24)} días`;
  }

  // Muestra u oculta lo que es solo de Argo y ajusta textos, profundidades y anchos
  function applyCategories(data) {
    const argo = hasArgo();
    document.querySelectorAll("[data-argo]").forEach((e) => (e.hidden = !argo));
    document.title = argo ? "Perfiles Biobío" : "Perfiles Biobío · Embarcaciones pesqueras";
    $("region").textContent = argo
      ? `${data.region?.name || "Biobío"} · datos desde ${sinceLabel(data)}`
      : `Embarcaciones pesqueras · Biobío · datos desde ${sinceLabel(data)}`;
    if (!argo) {
      $("grayTxt").textContent = "Una embarcación se muestra en gris cuando su último perfil tiene más de " +
        `${data.staleAfterDays?.fv ?? 3} días. No indica mala calidad: es la última medición real, pero ya no es reciente. ` +
        "En el modo de color «Por fecha» el color ya indica la antigüedad de cada perfil. En el modo «A profundidad» con " +
        "«Último de cada plataforma», las embarcaciones en gris no se muestran.";
      S.level.v = "T";
      if (S.sec.buf > 100) S.sec.buf = 25;
    }
    // Profundidades del modo "A profundidad": solo las que alcanzan los datos
    const maxZ = Math.max(0, ...data.profiles.map((p) => Math.max(...p.z)));
    const levels = LEVELS.filter((z, i) => z <= maxZ + 5 || i === 0);
    if (!levels.includes(S.level.z)) S.level.z = levels.filter((z) => z <= 50).at(-1) ?? 0;
    $("levelZ").replaceChildren(...levels.map((z) => {
      const o = el("option", null, z === 0 ? "0 m (superficie)" : `${z} m`);
      o.value = z; o.selected = z === S.level.z;
      return o;
    }));
  }

  // ── carga de datos ──────────────────────────────────────────────────────
  async function load() {
    const btn = $("refresh");
    btn.classList.add("spin");
    try {
      const res = await fetch(`${API}?t=${Date.now()}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      S.data = data;
      S.byUid = {}; S.plats = {}; S.byPlat = {};
      for (const pl of data.platforms) { S.plats[pl.key] = pl; S.byPlat[pl.key] = []; }
      for (const p of data.profiles) {
        if (!S.plats[p.plat]) continue;
        p.uid = `${p.plat}|${p.t}`; // estable entre actualizaciones
        S.byUid[p.uid] = p;
        S.byPlat[p.plat].push(p);
      }
      for (const k in S.byPlat) S.byPlat[k].sort((a, b) => a.t.localeCompare(b.t));
      // Mantener selección/comparación si siguen existiendo
      if (S.sel && !S.byUid[S.sel]) S.sel = null;
      S.cmp = S.cmp.filter((u) => S.byUid[u]);
      if (firstLoad) {
        const newest = data.profiles.find((p) => S.byUid[p.uid]);
        if (newest) S.sel = newest.uid;
        firstLoad = false;
      }

      $("demo").hidden = !data.demo;
      const errs = $("errors");
      errs.replaceChildren(...(data.errors || []).map((e) => el("p", null, e)));
      errs.hidden = !(data.errors || []).length;
      applyCategories(data);
      $("nProf").textContent = data.profiles.length;
      if (hasArgo()) {
        $("nArgo").textContent = data.platforms.filter((p) => p.cat === "argo").length;
        $("nFv").textContent = data.platforms.filter((p) => p.cat === "fv").length;
      } else {
        $("nArgo").textContent = data.platforms.length;
        $("lArgo").textContent = "embarcaciones pesqueras";
        const newest = data.profiles[0];
        $("nFv").textContent = newest ? agoShort(newest.t) : "—";
        $("lFv").textContent = "desde el último perfil";
      }
      $("updated").textContent = `Datos actualizados ${ago(data.generatedAt)} (${fmtDate(data.generatedAt)}, hora de Chile)`;
      $("count").textContent = `${data.profiles.length} perfiles desde ${sinceLabel(data)}`;
      $("lProf").textContent = `perfiles desde ${sinceLabel(data).replace(/^\d+ /, "")}`;

      initMap(data.region);
      renderAll();
    } catch (e) {
      const errs = $("errors");
      errs.replaceChildren(el("p", null, `No se pudieron cargar los datos (${e.message}). Intenta actualizar en unos minutos.`));
      errs.hidden = false;
      if (!S.data) $("updated").textContent = "";
    } finally {
      btn.classList.remove("spin");
    }
  }

  initControls();
  load();
  setInterval(load, REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && S.data && Date.now() - new Date(S.data.generatedAt) > REFRESH_MS) load();
  });
})();
