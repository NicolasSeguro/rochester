import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cargarCatalogo } from "./catalogo.js";
import { armarDemoGrupos, serializarDemo } from "./demo-datos.js";
import { EMPRESA_GRUPOS_ACTIVA } from "./catalogo.js";
import { construirCatalogos, esFicticio, FUENTES_CATALOGO } from "./importar-catalogo.js";
import { mapearUno } from "./mapear-tipos.js";

const raizCsv = join(dirname(fileURLToPath(import.meta.url)), "../../catalogos-cqr");
const demoJs = join(dirname(fileURLToPath(import.meta.url)), "../../../grupos-demo-datos.js");

describe("catálogos reales de CQR", () => {
  const generados = construirCatalogos(raizCsv);

  it("el alcance activo es solo RH Concept; la demo no lista los otros hoteles", () => {
    expect(FUENTES_CATALOGO.filter((f) => f.activo).map((f) => f.empresaSlug)).toEqual([EMPRESA_GRUPOS_ACTIVA]);
    expect(FUENTES_CATALOGO.filter((f) => !f.activo)).toHaveLength(4);
    const demo = armarDemoGrupos(generados);
    expect(demo.hoteles.map((h) => h.slug)).toEqual(["concept"]);
    expect(demo.razonSocial).toBe("E BALONGA SACIFI");
    expect(demo.hoteles[0]?.tarifaFree).toBe("COM2");
  });

  it("el JSON commiteado coincide con lo que arma el importador", () => {
    for (const catalogo of generados) {
      expect(cargarCatalogo(catalogo.empresaSlug)).toEqual(catalogo);
    }
  });

  it("la demo visual sale del mismo armado", () => {
    expect(readFileSync(demoJs, "utf8")).toBe(serializarDemo(armarDemoGrupos(generados)));
  });

  it("excluye FIC y 99 y no tiene la tarifa 001", () => {
    expect(esFicticio("FIC", "FICTICIA", "FIC")).toBe(true);
    expect(esFicticio("99", "MASTER FOLIOS/FICTICIAS", "FICT")).toBe(true);
    for (const catalogo of generados) {
      expect(catalogo.tiposHabitacion.some((t) => t.tiphab === "FIC" || t.tiphab === "99")).toBe(false);
      expect(catalogo.tarifas.some((t) => t.codigo === "001")).toBe(false);
      expect(catalogo.tarifas.find((t) => t.codigo === catalogo.tarifaFree)?.clase).toBe("complimentary");
    }
  });

  it("la complimentary es COM2 salvo en Calafate, que es COM", () => {
    expect(cargarCatalogo("concept").tarifaFree).toBe("COM2");
    expect(cargarCatalogo("classic").tarifaFree).toBe("COM2");
    expect(cargarCatalogo("bariloche").tarifaFree).toBe("COM2");
    expect(cargarCatalogo("lobos").tarifaFree).toBe("COM2");
    expect(cargarCatalogo("calafate").tarifaFree).toBe("COM");
  });

  it("rochecan queda como Lobos sin código de hotel", () => {
    const lobos = cargarCatalogo("lobos");
    expect(lobos.base).toBe("rochecan");
    expect(lobos.codigoHotel).toBeNull();
    expect(lobos.codigoHotelConfirmado).toBe(false);
    expect(lobos.notaHotel).toMatch(/no está en el alcance/i);
  });

  it("en Classic un matrimonial es ambiguo y no elige el primero", () => {
    const m = mapearUno("matrimonial", cargarCatalogo("classic"));
    expect(m.estado).toBe("ambiguo");
    expect(m.elegido).toBeNull();
    expect(m.candidatos.map((t) => t.descripcion)).toEqual(expect.arrayContaining([
      "Standard Matrimonial",
      "Deluxe Matrimonial",
    ]));
    expect(m.candidatos.length).toBeGreaterThan(1);
  });

  it("en Bariloche no adivina un twin entre loft y suite", () => {
    const m = mapearUno("twin", cargarCatalogo("bariloche"));
    expect(m.estado).toBe("sin_candidato");
    expect(m.elegido).toBeNull();
  });
});
