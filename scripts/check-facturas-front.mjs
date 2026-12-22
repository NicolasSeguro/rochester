import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(raiz, "facturas.html"), "utf8");
const vercel = JSON.parse(readFileSync(join(raiz, "vercel.json"), "utf8"));

const prohibidos = [
  "Frigorífico del Sur",
  "Lavadero Patagonia",
  "datos de muestra",
  "Distribuidora Andina",
];
for (const p of prohibidos) {
  if (html.includes(p)) throw new Error(`facturas.html todavía tiene dato de muestra: ${p}`);
}

const requeridos = [
  "GET /panel/mensajes",
  "Respuesta que se enviaría (modo prueba / no enviada)",
  "No corresponde responder",
  "BOUNCE_DRY_RUN=true",
  "Datos extraídos por IA",
  "empresa_por_cuit",
  "/panel/mensajes",
];
for (const r of requeridos) {
  if (!html.includes(r)) throw new Error(`facturas.html no muestra: ${r}`);
}

if (!html.includes("controles")) throw new Error("facturas.html no renderiza el checklist de controles");
if (!/"source": "\/facturas"/.test(JSON.stringify(vercel)) && !vercel.rewrites?.some((x) => x.source === "/facturas")) {
  throw new Error("vercel.json no reescribe /facturas");
}

const script = html.split("<script>")[1]?.split("</script>")[0];
if (!script) throw new Error("facturas.html no tiene script");
new Function(script);

console.log("front /facturas: ok");
