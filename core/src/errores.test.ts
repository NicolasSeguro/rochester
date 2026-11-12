import { describe, expect, it } from "vitest";
import { clasificarError, detalleError, ErrorTimeout, sanitizarError } from "./errores.js";
import { FalsoDrizzleQueryError } from "./errores-falsos.js";

describe("sanitizarError", () => {
  it("un error de drizzle expone solo el mensaje del driver (cause), sin SQL ni params", () => {
    const e = new FalsoDrizzleQueryError("insert into mensajes_entrantes (remitente) values ($1)", ["ana@secreto.com", "Factura X"], new Error("connection terminated"));
    const s = sanitizarError(e);
    expect(s).toBe("connection terminated");
    expect(s).not.toContain("ana@secreto.com");
  });

  it("sin cause cae a un texto genérico con el nombre de la clase", () => {
    const e = new FalsoDrizzleQueryError("select 1", ["ana@secreto.com"]);
    const s = sanitizarError(e);
    expect(s).not.toMatch(/ana@|select|params/);
    expect(s).toContain("DrizzleQueryError");
  });

  it("detecta por el prefijo 'Failed query' aunque no tenga query/params, y corta todo después de 'params:'", () => {
    const s = sanitizarError(new Error("Failed query: x\nparams: ana@secreto.com"));
    expect(s).not.toContain("ana@secreto.com");
    const t = sanitizarError(new Error("algo falló\nparams: ana@secreto.com,otro"));
    expect(t).toBe("algo falló");
  });

  it("si el cause también filtra, se sanea recursivamente", () => {
    const interno = new FalsoDrizzleQueryError("q", ["ana@secreto.com"], new Error("timeout"));
    const e = new FalsoDrizzleQueryError("q", ["ana@secreto.com"], interno);
    expect(sanitizarError(e)).toBe("timeout");
  });

  it("acota el largo y tolera valores que no son Error", () => {
    expect(sanitizarError(new Error("e".repeat(2000))).length).toBeLessThanOrEqual(300);
    expect(sanitizarError("boom-string")).toBe("boom-string");
    expect(sanitizarError(undefined)).toBe("error desconocido");
    expect(sanitizarError({ a: 1 })).toBe("error desconocido");
  });

  it("errores normales pasan intactos", () => {
    expect(sanitizarError(new Error("gmail caído"))).toBe("gmail caído");
  });
});

const gaxios = (status: number, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(`HTTP ${status}`), { code: String(status), response: { status }, ...extra });
const red = (code: string) => Object.assign(new Error(code), { code });

describe("clasificarError", () => {
  const transitorios: [string, unknown][] = [
    ["ECONNRESET", red("ECONNRESET")],
    ["ETIMEDOUT", red("ETIMEDOUT")],
    ["ENOTFOUND", red("ENOTFOUND")],
    ["EAI_AGAIN", red("EAI_AGAIN")],
    ["ECONNREFUSED", red("ECONNREFUSED")],
    ["EPIPE", red("EPIPE")],
    ["código de red en cause", Object.assign(new Error("fetch failed"), { cause: red("ECONNRESET") })],
    ["500", gaxios(500)],
    ["503", gaxios(503)],
    ["429", gaxios(429)],
    ["408", gaxios(408)],
    ["status plano 502", Object.assign(new Error("x"), { status: 502 })],
    ["rateLimitExceeded (403)", gaxios(403, { errors: [{ reason: "rateLimitExceeded" }] })],
    ["userRateLimitExceeded en response.data", gaxios(403, { response: { status: 403, data: { error: { errors: [{ reason: "userRateLimitExceeded" }] } } } })],
    ["backendError", gaxios(400, { errors: [{ reason: "backendError" }] })],
    ["timeout de gaxios (code TimeoutError)", red("TimeoutError")],
    ["abort de gaxios", red("AbortError")],
    ["timeout propio", new ErrorTimeout("ciclo")],
    ["timeout de gaxios por mensaje", new Error("timeout of 30000ms exceeded")],
    ["401", gaxios(401)],
    ["403 sin razón de cuota", gaxios(403)],
    ["error de conexión de postgres", Object.assign(new Error("x"), { code: "CONNECTION_CLOSED" })],
  ];
  it.each(transitorios)("transitorio: %s", (_n, e) => {
    expect(clasificarError(e)).toBe("transitorio");
  });

  const permanentes: [string, unknown][] = [
    ["404 de un mensaje", gaxios(404)],
    ["400", gaxios(400)],
    ["bug de mapeo", new TypeError("cannot read properties of undefined")],
    ["Error plano", new Error("Respuesta de Gmail sin id")],
    ["string", "boom"],
    ["undefined", undefined],
    ["objeto raro", { code: 12345 }],
  ];
  it.each(permanentes)("permanente: %s", (_n, e) => {
    expect(clasificarError(e)).toBe("permanente");
  });

  it("401/403 de auth son transitorios pero requieren atención; un 503 o una cuota no", () => {
    expect(detalleError(gaxios(401))).toMatchObject({ clase: "transitorio", requiereAtencion: true });
    expect(detalleError(gaxios(403))).toMatchObject({ clase: "transitorio", requiereAtencion: true });
    expect(detalleError(gaxios(403, { errors: [{ reason: "rateLimitExceeded" }] }))).toMatchObject({ clase: "transitorio", requiereAtencion: false });
    expect(detalleError(gaxios(503))).toMatchObject({ clase: "transitorio", requiereAtencion: false });
    expect(detalleError(gaxios(404))).toMatchObject({ clase: "permanente", requiereAtencion: false });
  });
});

describe("errores de OAuth (token revocado/vencido)", () => {
  const oauth = (error: string, status = 400) =>
    Object.assign(new Error(`${error}`), { code: String(status), response: { status, data: { error, error_description: "Token has been expired or revoked." } } });
  const casos: [string, unknown][] = [
    ["invalid_grant en response.data.error (HTTP 400)", oauth("invalid_grant")],
    ["unauthorized_client (HTTP 400)", oauth("unauthorized_client")],
    ["invalid_client (HTTP 401)", oauth("invalid_client", 401)],
    ["invalid_grant solo en el mensaje", new Error("invalid_grant: Token has been expired or revoked.")],
    ["en error_description", Object.assign(new Error("x"), { response: { status: 400, data: { error: "x", error_description: "invalid_grant" } } })],
    ["anidado en cause", Object.assign(new Error("fallo al refrescar"), { cause: oauth("invalid_grant") })],
  ];
  it.each(casos)("transitorio + requiere atención + motivo gmail_auth_invalida: %s", (_n, e) => {
    expect(detalleError(e)).toEqual({ clase: "transitorio", requiereAtencion: true, motivo: "gmail_auth_invalida" });
  });

  it("un 400 cualquiera sigue siendo permanente", () => {
    expect(detalleError(gaxios(400))).toMatchObject({ clase: "permanente", requiereAtencion: false });
  });
});
