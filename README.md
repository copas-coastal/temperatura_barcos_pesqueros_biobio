# Perfiles Biobío

> **Versión actual: solo embarcaciones pesqueras, con todos los datos desde abril de 2026** (`desde: "2026-04-01"` en `perfiles.config.mjs`; los primeros perfiles en la zona son del 15 abr 2026). Un selector «Período» (7 / 30 / 90 días / Todo) filtra el mapa; la comparación de regiones usa todo el registro por defecto.
>
> **Solo embarcaciones pesqueras:** En `perfiles.config.mjs`, `incluirArgo: false` hace que la Action no descargue los Argo y que la página oculte todo lo que es de Argo (salinidad, T‑S, filtros, textos). Para volver a incluirlos, cambia a `incluirArgo: true` y sube el número de `app.js?v=` en `index.html`.

Sitio web para celular con los **perfiles de temperatura (y salinidad)** más recientes en la zona del Biobío y el océano adyacente (30–42°S, 70–90°W), de dos tipos de plataforma:

1. **Flotadores Argo**: ERDDAP de Ifremer (`ArgoFloats`, Argo GDAC). Se usan perfiles ascendentes con bandera de calidad 1–2, con valores ajustados cuando existen.
2. **Embarcaciones pesqueras** (Asoc. Pescadores/Armadores del Biobío - FONDEF - FVON-COPAS): ERDDAP de FVON (`FVON_Profile_FV_NRT`). No trae banderas QC por fila, así que se filtran rangos imposibles y picos.

Muestra un mapa con batimetría GEBCO, el gráfico del perfil tocado (temperatura, salinidad y diagrama T‑S), la comparación de varios perfiles, un modo **«A profundidad»** que colorea el mapa con la temperatura o salinidad de cada perfil a una profundidad elegida (0–1500 m), una **sección vertical** (distancia vs profundidad) a lo largo de una línea trazada en el mapa o con los perfiles de la comparación, una tarjeta **«Comparar regiones en el tiempo»** (Norte, Centro, Golfo de Arauco y Sur; serie de tiempo a una profundidad o en el fondo, y diagramas tiempo–profundidad; los límites se ajustan en `regiones` de `perfiles.config.mjs`), y una lista plegable por categoría. Se actualiza sola con GitHub Actions y se publica en GitHub Pages.

```
public/                        la página (index.html con los estilos, app.js, logos)
public/data/perfiles.json      lo genera la GitHub Action (no hace falta subirlo)
lib/process.mjs                limpieza y control de calidad de los perfiles
lib/sources.mjs                descarga de ERDDAP, numeración anónima, armado del JSON
lib/demo.mjs                   datos simulados (DEMO=1)
scripts/build-data.mjs         genera public/data/perfiles.json
perfiles.config.mjs            región, días, límites de "gris", filtros
numeracion.json                la crea la Action: códigos anónimos -> número de plataforma
.github/workflows/pages.yml    GitHub Action: descarga, genera y publica
server.mjs                     para probarlo en tu computador
```

## Publicarlo en GitHub (repositorio `COPAS_perfiles_biobio`)

1. En github.com crea el repositorio **público** `COPAS_perfiles_biobio` (sin README).
2. Sube el contenido de la carpeta del zip (no la carpeta en sí): "Add file → Upload files" y arrastra todo. Si tu explorador oculta la carpeta `.github`, créala a mano: "Add file → Create new file", nombre `.github/workflows/pages.yml`, y pega el contenido de ese archivo (es solo ASCII, sin tildes).
3. **Settings → Secrets and variables → Actions → New repository secret**
   - Nombre: `NUMERACION_CLAVE`
   - Valor: un texto largo y aleatorio que inventes (por ejemplo 30+ letras y números). **Guárdalo**: si lo cambias, hay que borrar `numeracion.json` y la numeración vuelve a empezar.
4. **Settings → Actions → General → Workflow permissions**: marca **Read and write permissions** (para que la Action pueda guardar `numeracion.json`).
5. **Settings → Pages → Build and deployment → Source: GitHub Actions**.
6. **Actions → "Actualizar y publicar Perfiles Biobio" → Run workflow**. En 1–2 minutos el sitio queda en
   `https://danarvaez.github.io/COPAS_perfiles_biobio/`

**cron-job.org:** igual que con el sitio de TSM, crea un trabajo cada 30 min que haga `POST` a
`https://api.github.com/repos/danarvaez/COPAS_perfiles_biobio/actions/workflows/pages.yml/dispatches`
con el cuerpo `{"ref":"main"}` y los encabezados `Authorization: Bearer <tu token>`, `Accept: application/vnd.github+json`. El token necesita permiso *Actions: read and write* sobre este repositorio (si usas un token *fine-grained*, agrégale este repositorio).

## Cómo se protegen los IDs de las plataformas

- La página y `perfiles.json` solo dicen "Flotador Argo 1, 2…" y "Embarcación pesquera 1, 2…". No incluyen números WMO, de serie, de ciclo ni de lance.
- Para que cada plataforma conserve su número, la Action convierte cada ID en un código con HMAC‑SHA256 usando la clave secreta `NUMERACION_CLAVE`. `numeracion.json` (público en el repositorio) guarda solo esos códigos y su número; sin la clave no se puede saber a qué ID corresponde cada uno. Cuando aparece una plataforma nueva, la Action le asigna el número siguiente y guarda el archivo (commit "Actualizar numeracion de plataformas").
- Los registros de la Action (pestaña Actions, públicos) solo muestran nombres anónimos y conteos.
- Sin el secret, el sitio funciona igual, pero numera por recencia en cada actualización (el número puede cambiar).

## Si una fuente falla

Si el ERDDAP de Ifremer o el de FVON no responde, la Action reutiliza los perfiles de esa fuente publicados en la actualización anterior y la página muestra un aviso amarillo.

## Ajustes

- `perfiles.config.mjs`: `days` (30), `staleAfterDays` (Argo 11, embarcaciones 3; si los cambias, actualiza también la tabla en `public/index.html`), `bbox`, filtros de calidad.
- Escala de color de la temperatura superficial en la lista: `T_MIN`/`T_MAX` al inicio de `public/app.js`.
- **Cada vez que cambies `app.js`**, sube el número en `<script src="app.js?v=1">` de `index.html` (v=2, v=3…) para que el celular no use una copia vieja.

## Probarlo en tu computador (opcional)

Node.js 22.9 o superior:

```bash
npm run demo     # datos simulados  -> http://localhost:8080
npm start        # datos reales     -> http://localhost:8080
```

## Para más adelante

- Anomalía respecto de una climatología (p. ej. WOA23 o la climatología Argo de Roemmich & Gilson): se puede agregar como una curva de referencia en el gráfico de temperatura y una pestaña "Anomalía".

## Créditos de los datos

- Argo: *Argo (2000). Argo float data and metadata from Global Data Assembly Centre (Argo GDAC). SEANOE. https://doi.org/10.17882/42182*
- FVON: Fishing Vessel Ocean Observing Network, uso según su política de datos (https://www.fvon.org/privacy-policy/).
- Batimetría: GEBCO Compilation Group (2026) GEBCO_2026 Grid (WMS `https://wms.gebco.net/mapserv?`, capa `gebco_latest`).
