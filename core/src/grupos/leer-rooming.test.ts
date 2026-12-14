import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { cargarCatalogoEjemplo } from "./catalogo.js";
import { leerRoomingCsv, leerRoomingXlsx } from "./leer-rooming.js";
import { asignar } from "./asignar.js";

const catalogo = cargarCatalogoEjemplo();

describe("rooming", () => {
  it("respeta un apellido entre comillas y no inventa el tipo si la columna no está", () => {
    const csv = `apellido,nombre,numero_documento\n"Ejemplo, Norte",Uno,EJ-1\n`;
    const l = leerRoomingCsv(csv, catalogo);
    expect(l.errores).toEqual([]);
    expect(l.pasajeros[0]).toMatchObject({ apellido: "Ejemplo, Norte", nombre: "Uno", numeroDocumento: "EJ-1", tipoHabitacion: null });
    expect(l.preguntas.some((p) => p.campo === "tipo_habitacion")).toBe(true);
  });

  it("lee un xlsx y, si nadie está marcado free, no pone 001", async () => {
    const wb = new ExcelJS.Workbook();
    const hoja = wb.addWorksheet("Rooming");
    hoja.addRow(["apellido", "nombre", "tipo_habitacion", "numero_documento"]);
    hoja.addRow(["Ejemplo", "Uno", "twin", "EJ-1"]);
    hoja.addRow(["Ejemplo", "Dos", "twin", "EJ-2"]);
    const buf = Buffer.from(await wb.xlsx.writeBuffer());
    const l = await leerRoomingXlsx(buf, catalogo);
    expect(l.pasajeros.map((p) => p.nombre)).toEqual(["Uno", "Dos"]);
    const { propuesta, preguntas } = asignar([{ tipo: "twin", cantidad: 1, free: 1 }], l.pasajeros, catalogo);
    expect(propuesta.habitaciones.every((h) => h.codigoTarifa !== "001")).toBe(true);
    expect(preguntas.some((p) => p.campo === "free")).toBe(true);
  });
});
