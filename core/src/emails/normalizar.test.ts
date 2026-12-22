import { describe, expect, it } from "vitest";
import { emailValido, normalizarEmail } from "./normalizar.js";

describe("normalizarEmail", () => {
  it("pasa a minúsculas y recorta espacios", () => {
    expect(normalizarEmail("  Ana@Proveedor.COM ")).toBe("ana@proveedor.com");
  });

  it("saca la tilde de tesorería y deja tesoreria", () => {
    expect(normalizarEmail("tesorería@rochester-hotel.com")).toBe("tesoreria@rochester-hotel.com");
    expect(normalizarEmail("  TESORERÍA@Rochester-Hotel.COM ")).toBe("tesoreria@rochester-hotel.com");
  });

  it("no altera puntos ni +alias", () => {
    expect(normalizarEmail("ana.perez+facturas@gmail.com")).toBe("ana.perez+facturas@gmail.com");
  });
});

describe("emailValido", () => {
  it("acepta un mail normalizado y rechaza basura", () => {
    expect(emailValido("tesoreria@rochester-hotel.com")).toBe(true);
    expect(emailValido("sin-arroba")).toBe(false);
  });
});
