import { randomBytes, timingSafeEqual } from "node:crypto";

/** Mínimo privilegio: leer + enviar. Sin gmail.modify (el "ya procesado" vive en la DB). */
export const SCOPES_GMAIL = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.send",
] as const;

const ENDPOINT_CONSENTIMIENTO = "https://accounts.google.com/o/oauth2/v2/auth";

/** State anti-CSRF: 32 bytes aleatorios en base64url. `bytes` es inyectable para testear. */
export function generarState(bytes: (n: number) => Uint8Array = randomBytes): string {
  return Buffer.from(bytes(32)).toString("base64url");
}

export function construirUrlConsentimiento(p: { clientId: string; redirectUri: string; state: string }): string {
  const url = new URL(ENDPOINT_CONSENTIMIENTO);
  url.searchParams.set("client_id", p.clientId);
  url.searchParams.set("redirect_uri", p.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES_GMAIL.join(" "));
  // offline + consent: sin ambos Google puede no devolver refresh_token.
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("state", p.state);
  return url.toString();
}

export type ResultadoCallback =
  | { tipo: "ok"; code: string }
  | { tipo: "error_google"; error: string }
  | { tipo: "state_invalido" }
  | { tipo: "sin_code" }
  | { tipo: "ruta_desconocida" };

function igualesEnTiempoConstante(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

/**
 * Interpreta la request del callback (`req.url`, ej. "/callback?code=..&state=..").
 * El state se valida ANTES que cualquier otro parámetro: un error o code con state
 * ajeno no es de nuestro flujo y no se confía en él.
 */
export function interpretarCallback(reqUrl: string, stateEsperado: string): ResultadoCallback {
  const url = new URL(reqUrl, "http://127.0.0.1");
  if (url.pathname !== "/callback") return { tipo: "ruta_desconocida" };

  const state = url.searchParams.get("state");
  if (state === null || !igualesEnTiempoConstante(state, stateEsperado)) return { tipo: "state_invalido" };

  const error = url.searchParams.get("error");
  if (error) return { tipo: "error_google", error };

  const code = url.searchParams.get("code");
  if (!code) return { tipo: "sin_code" };
  return { tipo: "ok", code };
}
