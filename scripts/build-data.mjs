// Genera public/data/perfiles.json (lo ejecuta la GitHub Action).
//   node scripts/build-data.mjs            datos reales
//   DEMO=1 node scripts/build-data.mjs     datos simulados
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import cfg from "../perfiles.config.mjs";
import { collectProfiles } from "../lib/sources.mjs";

const root = join(import.meta.dirname, "..");

// URL del JSON publicado anteriormente (respaldo si una fuente falla)
let previousUrl = process.env.PREVIOUS_URL;
const repo = process.env.GITHUB_REPOSITORY; // "usuario/repo"
if (!previousUrl && repo) {
  const [owner, name] = repo.split("/");
  previousUrl = `https://${owner.toLowerCase()}.github.io/${name}/data/perfiles.json`;
}

const { numberingChanged, ...data } = await collectProfiles(cfg, process.env, {
  numberingFile: join(root, "numeracion.json"),
  previousUrl,
});

// Si no se pudo obtener nada (ni respaldo), no publicar: queda en línea la versión anterior.
if (!data.profiles.length && data.errors.length >= data.categories.length) {
  console.log("[Error] No se obtuvo ningun perfil de ninguna fuente; no se publica para no reemplazar el sitio anterior.");
  process.exit(1);
}

await mkdir(join(root, "public", "data"), { recursive: true });
await writeFile(join(root, "public", "data", "perfiles.json"), JSON.stringify(data));
const n = (c) => data.profiles.filter((p) => p.cat === c).length;
console.log(`Listo: ${data.categories.includes("argo") ? `${n("argo")} perfiles Argo, ` : ""}${n("fv")} perfiles de embarcaciones, ` +
  `${data.platforms.length} plataformas${data.demo ? " (DEMO)" : ""}.` +
  (numberingChanged ? " numeracion.json actualizado." : ""));
for (const e of data.errors) console.log(`[Aviso] ${e}`);
