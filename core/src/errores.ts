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

export function sanitizarError(e: unknown, profundidad = 0): string {
  if (typeof e === "string") return limpiar(e) || GENERICO;
  if (!(e instanceof Error)) return GENERICO;

  if (esErrorDeConsulta(e)) {
    const causa = (e as { cause?: unknown }).cause;
    if (causa !== undefined && profundidad < 5) {
      const s = sanitizarError(causa, profundidad + 1);
      if (s !== GENERICO) return s;
    }
    return `${e.name || "Error"}: consulta fallida`;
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

const CODIGOS_RED = new Set([
  "ECONNRESET", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "EPIPE", "TimeoutError", "AbortError",
  // postgres-js y SQLSTATE de caída/saturación del servidor
  "CONNECTION_CLOSED", "CONNECTION_DESTROYED", "CONNECT_TIMEOUT", "57P01", "57P03", "53300", "08006", "08001",
]);
const RAZONES_CUOTA = new Set(["ratelimitexceeded", "userratelimitexceeded", "backenderror"]);

type Pista = { codigos: string[]; status: number[]; razones: string[]; timeout: boolean; oauth: boolean };

const RE_OAUTH = /\b(invalid_grant|unauthorized_client|invalid_client)\b/;

/** Junta pistas de la forma de error de gaxios/googleapis/node/postgres, siguiendo `cause`. */
function pistas(e: unknown, p: Pista = { codigos: [], status: [], razones: [], timeout: false, oauth: false }, prof = 0): Pista {
  if (typeof e !== "object" || e === null || prof > 4) return p;
  const o = e as Record<string, any>;
  if (e instanceof ErrorTimeout || o.name === "ErrorTimeout") p.timeout = true;
  if (typeof o.message === "string" && /timeout of \d+ms exceeded|\btimed? ?out\b/i.test(o.message)) p.timeout = true;
  if (typeof o.message === "string" && RE_OAUTH.test(o.message)) p.oauth = true;
  const dato = o.response?.data;
  for (const campo of [dato?.error, dato?.error_description]) {
    if (typeof campo === "string" && RE_OAUTH.test(campo)) p.oauth = true;
  }
  if (typeof o.code === "string") {
    p.codigos.push(o.code);
    if (/^\d{3}$/.test(o.code)) p.status.push(Number(o.code));
  }
  if (typeof o.code === "number") p.status.push(o.code);
  if (typeof o.status === "number") p.status.push(o.status);
  if (typeof o.response?.status === "number") p.status.push(o.response.status);
  const listas = [o.errors, o.response?.data?.error?.errors, o.response?.data?.errors];
  for (const l of listas) {
    if (Array.isArray(l)) for (const x of l) if (typeof x?.reason === "string") p.razones.push(x.reason.toLowerCase());
  }
  return pistas(o.cause, p, prof + 1);
}

export type MotivoAtencion = "gmail_auth_invalida";
export type DetalleError = { clase: ClaseError; requiereAtencion: boolean; motivo?: MotivoAtencion };

/**
 * Transitorio = no es culpa del mensaje (red, 5xx, 408, 429, cuota, timeouts, caída de DB) -> se reintenta siempre.
 * 401/403 (sin razón de cuota) también es transitorio (problema de credenciales/config, reintentar cuando se arregle)
 * pero `requiereAtencion` para loguearlo fuerte. Todo lo demás (bugs, 404, formas desconocidas) es permanente.
 */
export function detalleError(e: unknown): DetalleError {
  const p = pistas(e);
  // Refresh token revocado/vencido (modo "Testing" de OAuth: 7 días) o cliente mal configurado: no es culpa del mensaje.
  if (p.oauth) return { clase: "transitorio", requiereAtencion: true, motivo: "gmail_auth_invalida" };
  if (p.razones.some((r) => RAZONES_CUOTA.has(r))) return { clase: "transitorio", requiereAtencion: false };
  if (p.status.some((s) => s === 401 || s === 403)) return { clase: "transitorio", requiereAtencion: true, motivo: "gmail_auth_invalida" };
  if (
    p.timeout ||
    p.codigos.some((c) => CODIGOS_RED.has(c)) ||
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
