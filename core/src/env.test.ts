import { describe, expect, it } from "vitest";
import { cargarEnvOpcional } from "./env.js";

describe("cargarEnvOpcional", () => {
  it("llama al cargador con la ruta indicada (por defecto .env)", () => {
    const rutas: string[] = [];
    cargarEnvOpcional((r) => rutas.push(r));
    cargarEnvOpcional((r) => rutas.push(r), "otro.env");
    expect(rutas).toEqual([".env", "otro.env"]);
  });

  it("si el archivo no existe (ENOENT) no hace nada ni lanza", () => {
    expect(() =>
      cargarEnvOpcional(() => {
        throw Object.assign(new Error("no such file"), { code: "ENOENT" });
      }),
    ).not.toThrow();
  });

  it("cualquier otro error (archivo ilegible, permisos) SÍ se propaga: no se arranca con un .env roto", () => {
    expect(() =>
      cargarEnvOpcional(() => {
        throw Object.assign(new Error("permiso"), { code: "EACCES" });
      }),
    ).toThrow("permiso");
  });
});
