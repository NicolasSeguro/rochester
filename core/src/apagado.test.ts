import { describe, expect, it } from "vitest";
import { crearApagado } from "./apagado.js";

describe("crearApagado", () => {
  it("cierra una sola vez aunque la señal llegue dos veces", async () => {
    let cierres = 0;
    const codigos: number[] = [];
    const apagar = crearApagado(
      async () => {
        cierres++;
      },
      (c) => codigos.push(c),
    );
    await Promise.all([apagar(), apagar()]);
    expect(cierres).toBe(1);
    expect(codigos).toEqual([0]);
  });

  it("sale con código 1 si el cierre falla", async () => {
    const codigos: number[] = [];
    const apagar = crearApagado(
      async () => {
        throw new Error("boom");
      },
      (c) => codigos.push(c),
    );
    await apagar();
    expect(codigos).toEqual([1]);
  });
});
