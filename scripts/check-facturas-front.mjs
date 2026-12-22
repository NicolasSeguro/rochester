import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const raiz = join(dirname(fileURLToPath(import.meta.url)), "..");
const html = readFileSync(join(raiz, "facturas.html"), "utf8");
const index = readFileSync(join(raiz, "index.html"), "utf8");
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
if (html.includes('location.search') || html.includes('get("api")') || html.includes("get('api')")) {
  throw new Error("facturas.html todavía lee ?api= de la URL");
}
if (!index.includes("ver facturas →") || !index.includes("location.href='/facturas'") && !index.includes('location.href="/facturas"')) {
  throw new Error("index.html: ver facturas → no apunta a /facturas");
}
if (!/ver facturas →/.test(index) || !index.includes(`onclick="location.href='/facturas'">ver facturas →`)) {
  throw new Error("index.html: el botón ver facturas → no navega a /facturas");
}

const script = html.split("<script>")[1]?.split("</script>")[0];
if (!script) throw new Error("facturas.html no tiene script");
new Function(script);

const API_DEFAULT = "https://facturas-poller-production.up.railway.app";
const TOKEN = "token-de-prueba-panel-0123456789";

function crearAlmacen(inicial = {}) {
  const data = { ...inicial };
  return {
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = String(v);
    },
    removeItem: (k) => {
      delete data[k];
    },
    _data: data,
  };
}

function crearElemento(id) {
  return {
    id,
    value: "",
    hidden: false,
    textContent: "",
    innerHTML: "",
    dataset: {},
    children: [],
    classList: { add() {}, remove() {}, toggle() {} },
    closest() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    onclick: null,
  };
}

async function correrFront({ search = "", storage = {} } = {}) {
  const ids = [
    "apiUrl",
    "token",
    "btnEntrar",
    "btnRefresh",
    "btnSalir",
    "login",
    "loginErr",
    "panel",
    "sessionBar",
    "modoBanner",
    "kpis",
    "filters",
    "tbody",
    "empty",
    "modal",
    "mTitle",
    "mBody",
    "mClose",
  ];
  const elementos = Object.fromEntries(ids.map((id) => [id, crearElemento(id)]));
  const sessionStorage = crearAlmacen(storage);
  const fetches = [];
  const location = {
    search,
    href: `https://rochester.example/facturas${search}`,
    reload() {},
  };
  const contexto = {
    URL,
    URLSearchParams,
    console,
    sessionStorage,
    location,
    alert() {},
    setInterval() {
      return 1;
    },
    document: {
      getElementById: (id) => elementos[id] ?? crearElemento(id),
    },
    fetch: async (url, opts = {}) => {
      fetches.push({ url: String(url), authorization: opts.headers?.Authorization ?? null });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          modo: { bounceDryRun: true, extraccion: true, polling: true },
          mensajes: [],
          conteos: {},
          total: 0,
        }),
      };
    },
  };
  contexto.globalThis = contexto;
  vm.runInNewContext(script, contexto, { timeout: 1000 });
  await new Promise((r) => setTimeout(r, 20));
  return { fetches, elementos, sessionStorage, contexto };
}

const evil = await correrFront({
  search: "?api=https://evil.example",
  storage: {
    "rochester.panel.token": TOKEN,
    "rochester.panel.api": API_DEFAULT,
    "rochester.panel.origin": new URL(API_DEFAULT).origin,
  },
});
if (evil.elementos.apiUrl.value.includes("evil.example")) {
  throw new Error("?api=https://evil.example precargó el campo URL");
}
if (evil.fetches.some((f) => f.url.includes("evil.example"))) {
  throw new Error("?api=https://evil.example alteró el destino del request");
}
if (evil.fetches.some((f) => f.authorization && f.url.includes("evil.example"))) {
  throw new Error("el token se filtró hacia evil.example");
}
if (!evil.fetches.some((f) => f.url.startsWith(API_DEFAULT) && f.authorization === `Bearer ${TOKEN}`)) {
  throw new Error("con sesión válida el request no fue al poller oficial");
}

const sinSesion = await correrFront({ search: "?api=https://evil.example" });
if (sinSesion.elementos.apiUrl.value !== API_DEFAULT) {
  throw new Error("sin sesión, el login no quedó en API_DEFAULT");
}
if (sinSesion.fetches.length !== 0) {
  throw new Error("sin token no debería haber request");
}

const origenCambiado = await correrFront({
  search: "?api=https://evil.example",
  storage: {
    "rochester.panel.token": TOKEN,
    "rochester.panel.api": "https://evil.example",
    "rochester.panel.origin": new URL(API_DEFAULT).origin,
  },
});
if (origenCambiado.fetches.some((f) => f.authorization)) {
  throw new Error("se reutilizó el token después de cambiar el origen de la API");
}
if (origenCambiado.sessionStorage.getItem("rochester.panel.token")) {
  throw new Error("el token no se borró al cambiar el origen de la API");
}

console.log("front /facturas: ok");
