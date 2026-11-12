/**
 * Texto de error SEGURO para logs, columna `error` y /health.
 * `DrizzleQueryError.message` es "Failed query: <sql>\nparams: <params>": arrastra remitente/asunto (PII).
 * Regla: nunca se emite SQL ni params; de un error de consulta solo sale el mensaje del driver (`cause`).
 */
export const MAX_LARGO_ERROR_SEGURO = 300;
const GENERICO = "error desconocido";

function esErrorDeConsulta(e: object): boolean {
  const o = e as { query?: unknown; params?: unknown; message?: unknown };
  return (
    "query" in o ||
    "params" in o ||
    (typeof o.message === "string" && o.message.startsWith("Failed query"))
  );
}

function limpiar(texto: string): string {
  const corte = texto.search(/\bparams:/i);
  const sinParams = corte >= 0 ? texto.slice(0, corte) : texto;
  return sinParams.trim().slice(0, MAX_LARGO_ERROR_SEGURO);
}

export function sanitizarError(e: unknown): string {
  try {
    return sanitizar(e, 0);
  } catch {
    return "Error ilegible"; // objeto hostil (getters que lanzan, proxy revocado)
  }
}

function sanitizar(e: unknown, profundidad: number): string {
  if (typeof e === "string") return limpiar(e) || GENERICO;
  if (!(e instanceof Error)) return GENERICO;

  if (esErrorDeConsulta(e)) {
    const causa = (e as { cause?: unknown }).cause;
    if (causa !== undefined && profundidad < 10) {
      const s = sanitizar(causa, profundidad + 1);
      if (s !== GENERICO) return s;
    }
    // Diagnóstico seguro: nombre de clase + SQLSTATE/código. NUNCA `detail`, `message` ni params (llevan PII).
    const codigo = (e as { code?: unknown }).code;
    const sufijo = typeof codigo === "string" && /^[A-Z0-9_]{3,30}$/.test(codigo) ? `[${codigo}]` : "";
    return `${e.name || "Error"}${sufijo}: consulta fallida`;
  }
  return limpiar(e.message) || e.name || GENERICO;
}

/** Timeout propio (ciclo, request): es un problema de infraestructura, no del mensaje. */
export class ErrorTimeout extends Error {
  constructor(que: string) {
    super(`timeout: ${que}`);
    this.name = "ErrorTimeout";
  }
}

export type ClaseError = "transitorio" | "permanente";

/**
 * Códigos que indican red/driver/DB: node (E*), undici (UND_ERR*), postgres-js (CONNECTION_*, CONNECT_TIMEOUT),
 * gaxios (TimeoutError, AbortError) y SQLSTATE de clase 08 (conexión), 40 (rollback/deadlock), 53 (recursos),
 * 57 (operador: cancelación, shutdown) y 25P03. Las clases 22 (datos) y 23 (integridad) NO: son del mensaje.
 */
const CODIGO_TRANSITORIO = /^(E[A-Z0-9]+|EAI_AGAIN|UND_ERR(_[A-Z_]+)?|CONNECTION_[A-Z_]+|CONNECT_TIMEOUT|TimeoutError|AbortError|(08|40|53|57)[0-9A-Z]{3}|25P03)$/;
/** SQLSTATE de configuración/permisos/schema: 28 auth, 3D/3F catálogo/schema, 42 (tabla/columna/sintaxis/privilegio), 0A, 55, 58, XX, F0. */
const SQLSTATE_CONFIG = /^(28|3D|3F|42|0A|55|58|XX|F0)[0-9A-Z]{3}$/;
const RAZONES_CUOTA = new Set(["ratelimitexceeded", "userratelimitexceeded", "backenderror", "dailylimitexceeded", "quotaexceeded"]);

/** Certificados/TLS: problema de configuración o del entorno, nunca del mensaje; se reintenta y se avisa fuerte. */
const CODIGO_TLS = /^(CERT_[A-Z0-9_]+|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT[A-Z_]*|ERR_TLS_[A-Z0-9_]+|ERR_SSL_[A-Z0-9_]+|ERR_OSSL_[A-Z0-9_]+)$/;
/** Principio: todo código con forma de constante (`ERR_SOCKET_*`, `ERR_HTTP2_*`, `ENOENT`, ...) es transitorio, salvo estos bugs de programación. */
const FORMA_CONSTANTE = /^[A-Z][A-Z0-9_]+$/;
const CODIGOS_PERMANENTES = new Set([
  "ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE", "ERR_STRING_TOO_LONG", "ERR_OUT_OF_RANGE",
  "ERR_BUFFER_OUT_OF_BOUNDS", "ERR_INVALID_URL", "ERR_UNHANDLED_ERROR",
  "ERR_ASSERTION", "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_REQUIRE_ESM", "ERR_UNKNOWN_BUILTIN_MODULE",
  "ERR_INVALID_RETURN_VALUE", "ERR_MISSING_ARGS", "ERR_UNKNOWN_ENCODING",
]);
const esCodigoTransitorio = (c: string) =>
  CODIGO_TRANSITORIO.test(c) || (FORMA_CONSTANTE.test(c) && !CODIGOS_PERMANENTES.has(c));

type Pista = { codigos: string[]; status: number[]; razones: string[]; timeout: boolean; oauth: boolean; ilegible: boolean };

const RE_OAUTH = /\b(invalid_grant|unauthorized_client|invalid_client)\b/;
const PROFUNDIDAD_MAX = 10;
const vacia = (): Pista => ({ codigos: [], status: [], razones: [], timeout: false, oauth: false, ilegible: false });

/** "503" -> 503 (algunas capas serializan el status como string). */
const aStatus = (v: unknown): number | null => (typeof v === "number" ? v : typeof v === "string" && /^\d{3}$/.test(v) ? Number(v) : null);

/**
 * Junta pistas de la forma de error de gaxios/googleapis/node/postgres siguiendo `cause` y `AggregateError.errors`.
 * Nunca lanza: un objeto hostil (getters que lanzan, proxy revocado) devuelve pistas vacías con `ilegible`.
 */
function pistas(e: unknown): Pista {
  try {
    const p = vacia();
    visitar(e, p, new WeakSet<object>(), 0);
    return p;
  } catch {
    return { ...vacia(), ilegible: true };
  }
}

function visitar(e: unknown, p: Pista, vistos: WeakSet<object>, prof: number): void {
  if (typeof e !== "object" || e === null || prof > PROFUNDIDAD_MAX || vistos.has(e)) return;
  vistos.add(e);
  const o = e as Record<string, any>;
  if (e instanceof ErrorTimeout || ["ErrorTimeout", "AbortError", "TimeoutError"].includes(o.name)) p.timeout = true;
  // Un error de consulta embebe params (remitente/asunto = texto controlado por el atacante): su `message` NO se lee.
  const esConsulta = "query" in o || "params" in o || (typeof o.message === "string" && o.message.startsWith("Failed query"));
  if (!esConsulta && typeof o.message === "string") {
    if (/timeout of \d+ms exceeded|\btimed? ?out\b/i.test(o.message)) p.timeout = true;
    if (RE_OAUTH.test(o.message)) p.oauth = true;
  }
  const dato = o.response?.data;
  for (const campo of [dato?.error, dato?.error_description]) {
    if (typeof campo === "string" && RE_OAUTH.test(campo)) p.oauth = true;
  }
  if (typeof o.code === "string") {
    p.codigos.push(o.code);
    const s = aStatus(o.code);
    if (s !== null) p.status.push(s);
  }
  if (typeof o.code === "number") p.status.push(o.code);
  for (const v of [o.status, o.response?.status]) {
    const s = aStatus(v);
    if (s !== null) p.status.push(s);
  }
  const listas = [o.errors, o.response?.data?.error?.errors, o.response?.data?.errors];
  for (const l of listas) {
    if (Array.isArray(l)) for (const x of l) if (typeof x?.reason === "string") p.razones.push(x.reason.toLowerCase());
  }
  if (Array.isArray(o.errors)) for (const x of o.errors.slice(0, PROFUNDIDAD_MAX)) visitar(x, p, vistos, prof + 1);
  visitar(o.cause, p, vistos, prof + 1);
}

export type MotivoAtencion = "gmail_auth_invalida" | "db_config_invalida" | "tls_invalido";
export type DetalleError = { clase: ClaseError; requiereAtencion: boolean; motivo?: MotivoAtencion };

/**
 * Transitorio = no es culpa del mensaje (red, 5xx, 408, 429, cuota, timeouts, caída de DB) -> se reintenta siempre.
 * 401/403 (sin razón de cuota) también es transitorio (problema de credenciales/config, reintentar cuando se arregle)
 * pero `requiereAtencion` para loguearlo fuerte. Es PERMANENTE solo un 4xx HTTP explícito (≠401/403/408/429) o un error sin ninguna señal de red/db/http (bug o mail malformado).
 */
export function detalleError(e: unknown): DetalleError {
  const p = pistas(e);
  if (p.ilegible) return { clase: "permanente", requiereAtencion: false };
  // Refresh token revocado/vencido (modo "Testing" de OAuth: 7 días) o cliente mal configurado: no es culpa del mensaje.
  if (p.oauth) return { clase: "transitorio", requiereAtencion: true, motivo: "gmail_auth_invalida" };
  if (p.razones.some((r) => RAZONES_CUOTA.has(r))) return { clase: "transitorio", requiereAtencion: false };
  if (p.status.some((s) => s === 401 || s === 403)) return { clase: "transitorio", requiereAtencion: true, motivo: "gmail_auth_invalida" };
  // "El schema/permisos/config de la DB está mal" jamás es culpa del mensaje: se reintenta y se avisa fuerte.
  if (p.codigos.some((c) => SQLSTATE_CONFIG.test(c))) return { clase: "transitorio", requiereAtencion: true, motivo: "db_config_invalida" };
  if (p.codigos.some((c) => CODIGO_TLS.test(c))) return { clase: "transitorio", requiereAtencion: true, motivo: "tls_invalido" };
  if (
    p.timeout ||
    p.codigos.some(esCodigoTransitorio) ||
    p.status.some((s) => s === 408 || s === 429 || (s >= 500 && s <= 599))
  ) {
    return { clase: "transitorio", requiereAtencion: false };
  }
  return { clase: "permanente", requiereAtencion: false };
}

export const clasificarError = (e: unknown): ClaseError => detalleError(e).clase;

const RECHAZOS_DEFINITIVOS = new Set([400, 401, 403, 404, 429]);

/**
 * ¿Gmail contestó con un rechazo explícito (400/401/403/404/429)? Solo así sabemos que el mensaje NO salió.
 * Timeouts, resets, 5xx y formas desconocidas son ambiguos: pudo haber salido.
 */
export function esRechazoExplicitoHttp(e: unknown): boolean {
  const p = pistas(e);
  return !p.timeout && p.status.some((s) => RECHAZOS_DEFINITIVOS.has(s));
}

const PRE_RED = new Set(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"]);

/** Falló la fase de conexión (DNS / connect): el request nunca llegó a Gmail, el mensaje NO salió. */
export function esFalloPreRed(e: unknown): boolean {
  const p = pistas(e);
  return p.status.length === 0 && p.codigos.some((c) => PRE_RED.has(c));
}

/** ¿Gmail respondió 404 (recurso inexistente)? */
export function esHttp404(e: unknown): boolean {
  return pistas(e).status.includes(404);
}

/** Error sin ninguna señal de red/db/http/oauth: típicamente un bug de programación. */
export function sinSenales(e: unknown): boolean {
  const p = pistas(e);
  return p.ilegible || (p.codigos.length === 0 && p.status.length === 0 && p.razones.length === 0 && !p.timeout && !p.oauth);
}
