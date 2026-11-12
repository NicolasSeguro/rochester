import { describe, expect, it } from "vitest";
import { clasificarError, detalleError, ErrorTimeout, esFalloPreRed, esHttp404, esRechazoExplicitoHttp, sanitizarError, sinSenales } from "./errores.js";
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

describe("clasificación ampliada (invertida: casi todo con señal de red/db/http es transitorio)", () => {
  const pg = (code: string, message = "pg error") => Object.assign(new Error(message), { name: "PostgresError", code, query: "select 1", parameters: [] });
  const transitorios: [string, unknown][] = [
    ...["UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR", "ENETUNREACH", "EHOSTUNREACH", "ECONNABORTED", "EPROTO", "CONNECTION_ENDED", "CONNECTION_CLOSED", "CONNECT_TIMEOUT", "ENOTFOUND", "EAI_AGAIN"].map((c) => [`código ${c}`, red(c)] as [string, unknown]),
    ...["08003", "08006", "08P01", "40001", "40P01", "25P03", "53200", "53300", "57014", "57P01"].map((c) => [`SQLSTATE ${c}`, pg(c)] as [string, unknown]),
    ["nombre AbortError sin code", Object.assign(new Error("x"), { name: "AbortError" })],
    ["nombre TimeoutError sin code", Object.assign(new Error("x"), { name: "TimeoutError" })],
    ["drizzle cuyo cause es un error de red de pg", new FalsoDrizzleQueryError("select 1", ["a"], pg("08006"))],
    ["drizzle cuyo cause es ECONNRESET", new FalsoDrizzleQueryError("select 1", ["a"], red("ECONNRESET"))],
  ];
  it.each(transitorios)("transitorio: %s", (_n, e) => expect(clasificarError(e)).toBe("transitorio"));

  const permanentes: [string, unknown][] = [
    ["SQLSTATE 22021 (dato inválido)", pg("22021")],
    ["SQLSTATE 22P05", pg("22P05")],
    ["SQLSTATE 23505 (unique)", pg("23505")],
    ["SQLSTATE 23502 (not null)", pg("23502")],
    ["HTTP 404", gaxios(404)],
    ["HTTP 400", gaxios(400)],
    ["HTTP 410", gaxios(410)],
    ["HTTP 413", gaxios(413)],
    ["HTTP 422", gaxios(422)],
    ["TypeError sin señales", new TypeError("x is undefined")],
    ["string", "boom"],
    ["undefined", undefined],
    ["código ERR_ de node", red("ERR_INVALID_ARG_TYPE")],
  ];
  it.each(permanentes)("permanente: %s", (_n, e) => expect(clasificarError(e)).toBe("permanente"));

  it("ADVERSARIAL: el texto de params/asunto jamás influye (asunto 'request timed out' + SQLSTATE 22021 = permanente)", () => {
    const e = new FalsoDrizzleQueryError("insert into mensajes_entrantes (asunto) values ($1)", ["Re: request timed out"], pg("22021", "invalid byte sequence"));
    expect(e.message).toMatch(/timed out/); // el mensaje SÍ lo contiene
    expect(clasificarError(e)).toBe("permanente");
  });

  it("ADVERSARIAL: query error sin cause con 'timeout of 5ms exceeded' o 'invalid_grant' en los params -> permanente y sin atención", () => {
    const e = new FalsoDrizzleQueryError("select 1", ["timeout of 5ms exceeded", "invalid_grant"]);
    expect(detalleError(e)).toEqual({ clase: "permanente", requiereAtencion: false });
  });

  it("ADVERSARIAL: error de pg (con query/parameters) cuyo message contiene 'timed out' tampoco cuenta", () => {
    expect(clasificarError(pg("22021", "value Re: timed out"))).toBe("permanente");
  });

  it("los errores que NO son de consulta siguen usando el texto (timeout de gaxios)", () => {
    expect(clasificarError(new Error("timeout of 30000ms exceeded"))).toBe("transitorio");
  });
});

describe("sanitizarError conserva el diagnóstico de postgres sin PII", () => {
  const pgConPII = () =>
    Object.assign(new Error('duplicate key value violates unique constraint "x"\nKey (remitente)=(victima@ejemplo.com) already exists.'), {
      name: "PostgresError",
      code: "23505",
      detail: "Key (remitente)=(victima@ejemplo.com) already exists.",
      query: "insert into mensajes_entrantes (remitente) values ($1)",
      parameters: ["victima@ejemplo.com"],
    });

  it("agrega el SQLSTATE y nada más", () => {
    expect(sanitizarError(pgConPII())).toBe("PostgresError[23505]: consulta fallida");
  });

  it("también cuando viene envuelto en un DrizzleQueryError", () => {
    const e = new FalsoDrizzleQueryError("insert ...", ["victima@ejemplo.com"], pgConPII());
    const s = sanitizarError(e);
    expect(s).toBe("PostgresError[23505]: consulta fallida");
    expect(s).not.toMatch(/victima|Key|detail|insert/);
  });

  it("sin code queda como antes; un code raro (no alfanumérico) se descarta", () => {
    expect(sanitizarError(Object.assign(new Error("x"), { name: "PostgresError", query: "q" }))).toBe("PostgresError: consulta fallida");
    expect(sanitizarError(Object.assign(new Error("x"), { name: "PostgresError", query: "q", code: "a@b.com" }))).toBe("PostgresError: consulta fallida");
  });
});

describe("errores de configuración de la base (schema/permisos/auth): nunca son culpa del mensaje", () => {
  const pg = (code: string) => Object.assign(new Error("pg"), { name: "PostgresError", code, query: "select 1", parameters: [] });
  const codigos = ["42P01", "42703", "42501", "42601", "28P01", "28000", "3D000", "3F000", "0A000", "55000", "55P03", "58030", "XX000", "XX001", "F0000"];

  it.each(codigos)("SQLSTATE %s -> transitorio + atención + db_config_invalida", (c) => {
    expect(detalleError(pg(c))).toEqual({ clase: "transitorio", requiereAtencion: true, motivo: "db_config_invalida" });
  });

  it.each(codigos)("SQLSTATE %s dentro de la cadena cause de un DrizzleQueryError (con PII en el message)", (c) => {
    const e = new FalsoDrizzleQueryError("insert ...", ["Re: request timed out", "victima@ejemplo.com"], pg(c));
    expect(detalleError(e)).toEqual({ clase: "transitorio", requiereAtencion: true, motivo: "db_config_invalida" });
  });

  it("22xxx y 23xxx siguen PERMANENTES (son del dato del mensaje)", () => {
    for (const c of ["22021", "22P05", "23505", "23502"]) {
      expect(detalleError(pg(c)), c).toEqual({ clase: "permanente", requiereAtencion: false });
    }
  });
});

describe("códigos de node: ERR_* de red/stream y TLS", () => {
  const trans = ["ERR_SOCKET_CONNECTION_TIMEOUT", "ERR_SOCKET_CLOSED", "ERR_HTTP2_STREAM_ERROR", "ERR_HTTP2_ERROR", "ERR_HTTP2_GOAWAY_SESSION", "ERR_STREAM_PREMATURE_CLOSE", "ERR_STREAM_DESTROYED", "ERR_STREAM_WRITE_AFTER_END", "ENOENT", "ERR_ALGO_NUEVO_DE_RED"];
  it.each(trans)("%s -> transitorio sin atención (principio: código con forma de constante y fuera de la lista permanente)", (c) => {
    expect(detalleError(red(c))).toEqual({ clase: "transitorio", requiereAtencion: false });
  });

  const tls = ["CERT_HAS_EXPIRED", "CERT_UNTRUSTED", "CERT_REVOKED", "DEPTH_ZERO_SELF_SIGNED_CERT", "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "ERR_TLS_CERT_ALTNAME_INVALID", "ERR_TLS_HANDSHAKE_TIMEOUT", "ERR_SSL_WRONG_VERSION_NUMBER", "ERR_OSSL_EVP_UNSUPPORTED"];
  it.each(tls)("%s -> transitorio + atención + tls_invalido", (c) => {
    expect(detalleError(red(c))).toEqual({ clase: "transitorio", requiereAtencion: true, motivo: "tls_invalido" });
  });

  const perm = ["ERR_INVALID_ARG_TYPE", "ERR_INVALID_ARG_VALUE", "ERR_STRING_TOO_LONG", "ERR_OUT_OF_RANGE", "ERR_BUFFER_OUT_OF_BOUNDS", "ERR_INVALID_URL", "ERR_UNHANDLED_ERROR", "ERR_ASSERTION", "MODULE_NOT_FOUND", "ERR_MODULE_NOT_FOUND", "ERR_REQUIRE_ESM", "ERR_UNKNOWN_BUILTIN_MODULE", "ERR_INVALID_RETURN_VALUE", "ERR_MISSING_ARGS", "ERR_UNKNOWN_ENCODING"];
  it.each(perm)("%s -> permanente (bug de programación)", (c) => {
    expect(clasificarError(red(c))).toBe("permanente");
  });

  it("un código en minúscula o con formato raro no cuenta como señal", () => {
    expect(clasificarError(red("algo raro"))).toBe("permanente");
    expect(clasificarError(red("a@b.com"))).toBe("permanente");
  });
});

describe("cuota diaria de Gmail", () => {
  it.each(["dailyLimitExceeded", "quotaExceeded", "rateLimitExceeded", "userRateLimitExceeded"])("403 %s -> transitorio SIN etiqueta de auth", (reason) => {
    const d = detalleError(gaxios(403, { errors: [{ reason }] }));
    expect(d.clase).toBe("transitorio");
    expect(d.motivo).toBeUndefined();
    expect(d.requiereAtencion).toBe(false);
  });
});

describe("robustez ante objetos hostiles", () => {
  const getterQueLanza = (campo: string) => Object.defineProperty(new Error("x"), campo, { get() { throw new Error("getter hostil"); } });
  const proxyRevocado = () => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    return proxy;
  };
  const hostiles: [string, unknown][] = [
    ["getter de code que lanza", getterQueLanza("code")],
    ["getter de message que lanza", getterQueLanza("message")],
    ["getter de cause que lanza", getterQueLanza("cause")],
    ["getter de response que lanza", getterQueLanza("response")],
    ["proxy revocado", proxyRevocado()],
    ["proxy que lanza en todo", new Proxy({}, { get() { throw new Error("hostil"); }, has() { throw new Error("hostil"); } })],
  ];

  it.each(hostiles)("%s: ninguna función lanza", (_n, e) => {
    expect(() => sanitizarError(e)).not.toThrow();
    expect(() => detalleError(e)).not.toThrow();
    expect(() => clasificarError(e)).not.toThrow();
    expect(() => esRechazoExplicitoHttp(e)).not.toThrow();
    expect(() => esFalloPreRed(e)).not.toThrow();
    expect(() => esHttp404(e)).not.toThrow();
    expect(() => sinSenales(e)).not.toThrow();
  });

  it.each(hostiles)("%s: resultado genérico y seguro", (_n, e) => {
    expect(detalleError(e)).toEqual({ clase: "permanente", requiereAtencion: false });
    expect(sinSenales(e)).toBe(true);
    expect(esHttp404(e)).toBe(false);
    expect(sanitizarError(e)).toMatch(/^(Error ilegible|error desconocido|x)$/); // nunca el texto hostil
  });
});

describe("formas adicionales de error", () => {
  it("response.status / status como string numérico", () => {
    expect(clasificarError(Object.assign(new Error("x"), { response: { status: "503" } }))).toBe("transitorio");
    expect(clasificarError(Object.assign(new Error("x"), { status: "429" }))).toBe("transitorio");
    expect(detalleError(Object.assign(new Error("x"), { response: { status: "401" } }))).toMatchObject({ requiereAtencion: true });
    expect(esHttp404(Object.assign(new Error("x"), { response: { status: "404" } }))).toBe(true);
  });

  it("sigue AggregateError.errors[] (p. ej. happy-eyeballs de node 20: ECONNREFUSED en cada IP)", () => {
    const e = new AggregateError([red("ECONNREFUSED"), red("ECONNREFUSED")], "fetch failed");
    expect(clasificarError(e)).toBe("transitorio");
    expect(esFalloPreRed(e)).toBe(true);
  });

  it("la cadena de causes llega hasta profundidad 10 y es segura ante ciclos", () => {
    let e: Error = red("ECONNRESET");
    for (let i = 0; i < 8; i++) e = Object.assign(new Error(`n${i}`), { cause: e });
    expect(clasificarError(e)).toBe("transitorio");
    const a: Error & { cause?: unknown } = new Error("a");
    const b: Error & { cause?: unknown } = new Error("b");
    a.cause = b;
    b.cause = a;
    expect(clasificarError(a)).toBe("permanente");
  });
});
