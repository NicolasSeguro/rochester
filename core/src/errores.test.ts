import { describe, expect, it } from "vitest";
import { sanitizarError } from "./errores.js";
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
