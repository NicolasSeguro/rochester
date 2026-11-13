import { describe, expect, it } from "vitest";
import { crearEscaladorRequestInvalida } from "./escalador-request-invalida.js";

const MIN = 60_000;
const t = (min: number) => new Date(min * MIN);

describe("escalador de request inválida", () => {
  it("avisa UNA vez al 5.º fallo de mensajes distintos dentro de 15 minutos", () => {
    const e = crearEscaladorRequestInvalida();
    const r = ["m1", "m2", "m3", "m4", "m5", "m6", "m7"].map((id, i) => e.registrar(id, t(i)));
    expect(r).toEqual([false, false, false, false, true, false, false]);
  });

  it("varios adjuntos del MISMO mensaje cuentan como uno", () => {
    const e = crearEscaladorRequestInvalida();
    const r = Array.from({ length: 8 }, (_, i) => e.registrar("m1", t(i * 0.1)));
    expect(r.every((x) => x === false)).toBe(true);
  });

  it("los fallos viejos salen de la ventana", () => {
    const e = crearEscaladorRequestInvalida();
    for (let i = 0; i < 4; i++) e.registrar(`m${i}`, t(i));
    expect(e.registrar("m9", t(30))).toBe(false);
  });

  it("después del silencio de 15 minutos puede avisar de nuevo", () => {
    const e = crearEscaladorRequestInvalida();
    for (let i = 0; i < 5; i++) e.registrar(`a${i}`, t(i));
    expect(e.registrar("a5", t(6))).toBe(false);
    const r = ["b0", "b1", "b2", "b3", "b4"].map((id, i) => e.registrar(id, t(20 + i)));
    expect(r[4]).toBe(true);
  });
});
