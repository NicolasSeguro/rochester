import { describe, expect, it } from "vitest";
import { limpiarCadenas, limpiarTexto } from "./limpiar-cadenas.js";

describe("limpiarTexto", () => {
  it("quita NUL y otros caracteres de control pero conserva \\t \\n \\r", () => {
    expect(limpiarTexto("a\u0000b\u0001c\u0008d\u000be\u000cf\u000eg\u001fh\u007fi")).toBe("abcdefghi");
    expect(limpiarTexto("a\tb\nc\rd")).toBe("a\tb\nc\rd");
  });

  it("reemplaza sustitutos UTF-16 sueltos por U+FFFD y respeta los pares válidos", () => {
    expect(limpiarTexto("a\ud800b")).toBe("a�b");
    expect(limpiarTexto("a\udc00b")).toBe("a�b");
    expect(limpiarTexto("x😀y")).toBe("x😀y");
    expect(limpiarTexto("fin\ud83d")).toBe("fin�");
  });
});

describe("limpiarCadenas", () => {
  it("recorre objetos y arrays anidados y deja intactos los no-string", () => {
    const entrada = { a: "x\u0000y", n: 3, b: true, z: null, arr: ["\u0000", { k: "k\u0000" }, 5], u: undefined };
    expect(limpiarCadenas(entrada)).toEqual({ a: "xy", n: 3, b: true, z: null, arr: ["", { k: "k" }, 5], u: undefined });
  });

  it("no muta la entrada", () => {
    const entrada = { a: "x\u0000y", arr: ["\u0000"] };
    const copia = JSON.parse(JSON.stringify(entrada));
    const salida = limpiarCadenas(entrada);
    expect(entrada).toEqual(copia);
    expect(salida).not.toBe(entrada);
    expect(salida.arr).not.toBe(entrada.arr);
  });

  it("también limpia las claves de objeto", () => {
    expect(limpiarCadenas({ "k\u0000": 1 })).toEqual({ k: 1 });
  });
});
