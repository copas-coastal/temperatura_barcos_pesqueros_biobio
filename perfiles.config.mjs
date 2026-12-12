// Configuración del sitio de perfiles Biobío.
// Si cambias staleAfterDays, actualiza también la tabla "¿Por qué algunas plataformas están en gris?"
// en public/index.html.

export default {
  region: {
    name: "Biobío y océano adyacente",
    // [sur, oeste, norte, este] en grados decimales
    bbox: [-42, -90, -30, -70],
  },

  // false = el sitio muestra solo las embarcaciones pesqueras (no descarga ni muestra Argo).
  // Cambia a true para volver a incluir los flotadores Argo.
  incluirArgo: false,

  // ── Regiones para "Comparar regiones en el tiempo" ──────────────────────
  // Polígonos [latitud, longitud]. Bandas costeras desde la costa (72.5°W) hasta 74.5°W.
  // Un perfil fuera de todos los polígonos no entra en la comparación.
  // Límites: Itata 36.39°S · Tomé 36.62°S · desembocadura del Biobío 36.81°S
  //          · Punta Lavapié 37.15°S · Isla Mocha 38.37°S (se usa 38.45°S).
  regiones: [
    { key: "norte", nombre: "Norte", detalle: "Tomé – desembocadura del Itata", color: "#3b5bdb",
      poligono: [[-36.39, -72.5], [-36.39, -74.5], [-36.62, -74.5], [-36.62, -72.5]] },
    { key: "centro", nombre: "Centro", detalle: "San Vicente – Tomé", color: "#2f9e44",
      poligono: [[-36.62, -72.5], [-36.62, -74.5], [-36.81, -74.5], [-36.81, -72.5]] },
    { key: "arauco", nombre: "Golfo de Arauco", detalle: "Desembocadura del Biobío – Punta Lavapié", color: "#e8590c",
      poligono: [[-36.81, -72.5], [-36.81, -74.5], [-37.15, -74.5], [-37.15, -72.5]] },
    { key: "sur", nombre: "Sur", detalle: "Punta Lavapié – Isla Mocha", color: "#9c36b5",
      poligono: [[-37.15, -72.5], [-37.15, -74.5], [-38.45, -74.5], [-38.45, -72.5]] },
  ],

  // Desde qué fecha se descargan los datos (AAAA-MM-DD). Los primeros perfiles de embarcaciones
  // en la zona son del 15 de abril de 2026. Si se borra "desde", se usan los últimos "days" días.
  desde: "2026-04-01",
  days: 30,

  // Una plataforma se muestra en gris si su último perfil es más antiguo que esto (días)
  staleAfterDays: { argo: 11, fv: 3 },

  // ── Flotadores Argo: ERDDAP de Ifremer (Argo GDAC) ────────────────────────
  argo: {
    server: "https://erddap.ifremer.fr/erddap",
    datasetId: "ArgoFloats",
    direction: "A",              // solo perfiles ascendentes (el perfil estándar de Argo)
    qcOk: ["1", "2"],            // banderas Argo aceptadas: 1 = bueno, 2 = probablemente bueno
    positionQcOk: ["1", "2", "5", "8"],
    validTemp: [-2.5, 40],       // °C, rango físico (además del QC)
    validPsal: [2, 41],          // PSU
    minPoints: 5,
  },

  // ── Embarcaciones pesqueras: ERDDAP de FVON ───────────────────────────────
  fvon: {
    server: "https://erddap.fvon.org/erddap",
    datasetId: "FVON_Profile_FV_NRT",
    // El dataset no trae banderas QC por fila: se filtra aquí.
    validTemp: [-2, 30],         // °C
    maxDepth: 1500,              // m
    despikeC: 1.5,               // se elimina un punto que se aparte más de esto de la mediana de sus 5 vecinos
    minPoints: 4,
    minSpanM: 3,                 // el perfil debe cubrir al menos 3 m de profundidad
  },
};
