import { describe, expect, it } from "vitest";
import { EMPRESAS } from "./empresas.js";

describe("EMPRESAS", () => {
  it("define las 5 razones sociales de AGENTS.md sección 5", () => {
    expect(EMPRESAS.map((e) => e.slug)).toEqual(["classic", "calafate", "bariloche", "lobos", "concept"]);
    expect(EMPRESAS.map((e) => e.nombre)).toEqual([
      "RH Classic",
      "Rochester Calafate",
      "Rochester Bariloche",
      "Rochester Lobos",
      "RH Concept",
    ]);
  });

  it("no inventa CUITs: están pendientes del cliente", () => {
    expect(EMPRESAS.every((e) => e.cuit === null)).toBe(true);
  });
});
