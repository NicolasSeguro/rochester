import { describe, expect, it } from "vitest";
import { cargarConfigGrupos } from "./config.js";

describe("cargarConfigGrupos", () => {
  it("queda apagado si no se pide lo contrario", () => {
    expect(cargarConfigGrupos({})).toEqual({ habilitado: false, token: null });
    expect(cargarConfigGrupos({ GRUPOS_API_ENABLED: "false" }).habilitado).toBe(false);
    expect(cargarConfigGrupos({ GRUPOS_API_ENABLED: "" }).habilitado).toBe(false);
  });

  it("encendido exige un token y no acepta otro valor de flag", () => {
    expect(() => cargarConfigGrupos({ GRUPOS_API_ENABLED: "true" })).toThrow(/GRUPOS_API_TOKEN/);
    expect(() => cargarConfigGrupos({ GRUPOS_API_ENABLED: "true", GRUPOS_API_TOKEN: "corto" })).toThrow(/16/);
    expect(() => cargarConfigGrupos({ GRUPOS_API_ENABLED: "si" })).toThrow(/true o false/);
    expect(cargarConfigGrupos({ GRUPOS_API_ENABLED: "true", GRUPOS_API_TOKEN: "token-de-prueba-grupos" })).toEqual({
      habilitado: true,
      token: "token-de-prueba-grupos",
    });
  });
});
