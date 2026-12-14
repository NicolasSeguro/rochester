import { describe, expect, it } from "vitest";
import { cargarCatalogoConcept, parsearCatalogo } from "./catalogo.js";
import { filaVacia, type FilaExcel } from "./plantilla-excel.js";
import type { HabitacionAsignada, Pasajero } from "./tipos.js";
import { validarGrupo, type EntradaValidacion } from "./validar.js";

const catalogo = cargarCatalogoConcept();

function pasajero(orden: number, extra: Partial<Pasajero> = {}): Pasajero {
  return {
    orden,
    apellido: "Ejemplo",
    nombre: `Pasajero ${orden}`,
    tipoDocumento: "DNI",
    numeroDocumento: `EJ-${orden}`,
    tipoHabitacion: "sim",
    habitacion: `S${orden}`,
    free: false,
    ...extra,
  };
}

function fila(extra: Partial<FilaExcel> = {}): FilaExcel {
  return { ...filaVacia(), apellido: "Ejemplo", nombre: "Uno", numero_documento: "EJ-1", codigo_tarifa: "BB1", codigo_categoria: "02", free: "no", habitacion: "T01", ...extra };
}

function base(parcial: Partial<EntradaValidacion> = {}): EntradaValidacion {
  const pax = parcial.pasajeros ?? [pasajero(1)];
  return {
    ficha: { fechaEntrada: "2026-04-10", fechaSalida: "2026-04-14" },
    lineas: [{ tipo: "twin", cantidad: 1, free: 0 }],
    pasajeros: pax,
    habitaciones: [{
      habitacion: "T01",
      tipo: "twin",
      tiphab: "02",
      descripcionTipo: "Standard Twin",
      canpax: 2,
      limpax: 2,
      codigoCategoria: "02",
      codigoTarifa: "BB1",
      free: false,
      etiquetaPropuesta: false,
      pasajeros: pax,
    }],
    sinHabitacion: [],
    filasExcel: pax.map(() => fila()),
    catalogo,
    plantillaProvisoria: true,
    erroresRooming: [],
    ...parcial,
  };
}

function control(entrada: EntradaValidacion, nombre: string) {
  return validarGrupo(entrada).find((c) => c.nombre === nombre);
}

describe("total del Excel contra el rooming", () => {
  it("de más: el Excel trae filas que el rooming no tiene", () => {
    const c = control(base({ filasExcel: [fila(), fila()] }), "total_excel");
    expect(c?.resultado).toBe("fail");
    expect(c?.detalle).toContain("de más");
  });

  it("de menos: el Excel se queda corto respecto del rooming", () => {
    const pax = [pasajero(1), pasajero(2)];
    const c = control(base({
      pasajeros: pax,
      filasExcel: [fila()],
      sinHabitacion: [pax[1]!],
      habitaciones: [{
        habitacion: "S1",
        tipo: "sim",
        tiphab: "02",
        descripcionTipo: "Standard Twin",
        canpax: 2,
        limpax: 2,
        codigoCategoria: "02",
        codigoTarifa: "BB1",
        free: false,
        etiquetaPropuesta: false,
        pasajeros: [pax[0]!],
      }],
    }), "total_excel");
    expect(c?.resultado).toBe("fail");
    expect(c?.detalle).toContain("de menos");
  });

  it("de más y de menos en la cantidad de habitaciones pedidas", () => {
    const deMas = control(base({
      lineas: [{ tipo: "twin", cantidad: 1, free: 0 }],
      habitaciones: [base().habitaciones[0]!, { ...base().habitaciones[0]!, habitacion: "T02", pasajeros: [pasajero(2)] }],
      pasajeros: [pasajero(1), pasajero(2)],
      filasExcel: [fila(), fila()],
    }), "total_habitaciones");
    expect(deMas?.resultado).toBe("fail");
    expect(deMas?.detalle).toContain("de más");

    const deMenos = control(base({
      lineas: [{ tipo: "twin", cantidad: 2, free: 0 }],
    }), "total_habitaciones");
    expect(deMenos?.resultado).toBe("fail");
    expect(deMenos?.detalle).toContain("de menos");
  });
});

describe("asignación y catálogo", () => {
  it("una habitación sin pasajeros es un error", () => {
    const vacia: HabitacionAsignada = {
      habitacion: "T09",
      tipo: "twin",
      tiphab: "02",
      descripcionTipo: "Standard Twin",
      canpax: 2,
      limpax: 2,
      codigoCategoria: "02",
      codigoTarifa: "BB1",
      free: false,
      etiquetaPropuesta: true,
      pasajeros: [],
    };
    const c = control(base({ habitaciones: [vacia, ...base().habitaciones] }), "habitacion_vacia");
    expect(c?.resultado).toBe("fail");
  });

  it("un pasajero sin habitación es un error", () => {
    const suelto = pasajero(2);
    const c = control(base({
      pasajeros: [pasajero(1), suelto],
      sinHabitacion: [suelto],
      filasExcel: [fila()],
    }), "pasajero_sin_habitacion");
    expect(c?.resultado).toBe("fail");
  });

  it("un código de tarifa que no está en el catálogo es un error", () => {
    const h = { ...base().habitaciones[0]!, codigoTarifa: "999", tiphab: "02" };
    const c = control(base({ habitaciones: [h] }), "codigos_catalogo");
    expect(c?.resultado).toBe("fail");
    expect(c?.detalle).toContain("999");
  });

  it("la tarifa free tiene que existir en el hotel y ser tipo F", () => {
    expect(catalogo.tarifaFree).toBe("COM2");
    expect(catalogo.tarifas.some((t) => t.codigo === "001")).toBe(false);
    expect(() => parsearCatalogo({ ...catalogo, tarifaFree: "001" })).toThrow(/001/);
    expect(() => parsearCatalogo({ ...catalogo, tarifaFree: "BB1" })).toThrow(/tipo F/);
  });
});
