import { describe, expect, it } from "vitest";
import { crearContadorAmbiguos } from "./ambiguos.js";

const MIN = 60_000;
const t = (min: number) => new Date(Date.UTC(2026, 2, 10, 12, 0, 0) + min * MIN);

describe("crearContadorAmbiguos", () => {
  it("avisa al llegar a 5 dentro de 15 min y no vuelve a avisar durante el silencio", () => {
    const c = crearContadorAmbiguos();
    expect([1, 2, 3, 4].map((i) => c.registrar(t(i)))).toEqual([false, false, false, false]);
    expect(c.registrar(t(5))).toBe(true);
    expect(c.registrar(t(6))).toBe(false);
    expect(c.registrar(t(7))).toBe(false);
  });

  it("eventos viejos salen de la ventana", () => {
    const c = crearContadorAmbiguos();
    for (let i = 0; i < 4; i++) c.registrar(t(i));
    expect(c.registrar(t(30))).toBe(false); // los 4 anteriores ya expiraron
  });

  it("pasado el silencio y con el umbral otra vez superado, vuelve a avisar", () => {
    const c = crearContadorAmbiguos();
    for (let i = 0; i < 5; i++) c.registrar(t(i));
    for (let i = 40; i < 44; i++) expect(c.registrar(t(i))).toBe(false);
    expect(c.registrar(t(44))).toBe(true);
  });
});
