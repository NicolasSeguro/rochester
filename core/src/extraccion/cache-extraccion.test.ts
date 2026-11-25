import { describe, expect, it } from "vitest";
import { crearCacheExtraccion } from "./cache-extraccion.js";
import type { ResultadoExtraccion } from "./extraer.js";

const res = (n: number): ResultadoExtraccion => ({ lote: { facturas: [] }, modelo: "m", tokensEntrada: n, tokensSalida: n });

describe("cache de extracción", () => {
  it("guarda y devuelve por clave; clave desconocida => undefined", () => {
    const c = crearCacheExtraccion({ ahora: () => new Date(0) });
    c.set("a", res(1), "g1");
    expect(c.get("a")?.valor.tokensEntrada).toBe(1);
    expect(c.get("a")?.origen).toBe("g1");
    expect(c.get("b")).toBeUndefined();
    expect(c.claves()).toEqual(["a"]);
  });

  it("vence a la hora (TTL) según el reloj inyectado", () => {
    let t = 0;
    const c = crearCacheExtraccion({ ahora: () => new Date(t) });
    c.set("a", res(1), "g1");
    t = 3_600_000 - 1;
    expect(c.get("a")).toBeDefined();
    t = 3_600_000 + 1;
    expect(c.get("a")).toBeUndefined();
    expect(c.size()).toBe(0);
  });

  it("se acota a 100 entradas y expulsa la menos usada (LRU)", () => {
    const c = crearCacheExtraccion({ ahora: () => new Date(0) });
    for (let i = 0; i < 100; i++) c.set(`k${i}`, res(i), "g1");
    c.get("k0"); // k0 pasa a ser la más reciente; k1 queda como la menos usada
    c.set("nueva", res(999), "g1");
    expect(c.size()).toBe(100);
    expect(c.get("k1")).toBeUndefined();
    expect(c.get("k0")).toBeDefined();
    expect(c.get("nueva")).toBeDefined();
  });

  it("respeta max configurable y pisar una clave no crece el tamaño", () => {
    const c = crearCacheExtraccion({ max: 2, ahora: () => new Date(0) });
    c.set("a", res(1), "g1");
    c.set("a", res(2), "g1");
    c.set("b", res(3), "g1");
    expect(c.size()).toBe(2);
    expect(c.get("a")?.valor.tokensEntrada).toBe(2);
    c.set("c", res(4), "g1");
    expect(c.size()).toBe(2);
  });
});
