import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { REPARTO_RESERVA_4309860, leerFixture } from "./fixtures/biogreen/caso.js";
import { COLUMNAS_IMPORTAR_PAX, convertirAImportarPax, filasACsv, leerRoomingCliente } from "./importar-pax.js";

const dir = dirname(fileURLToPath(import.meta.url));
const hoja1 = readFileSync(join(dir, "fixtures/biogreen/rooming_sistema_anon_hoja1.csv"), "utf8");
const template = readFileSync(join(dir, "fixtures/biogreen/template_importar_pax_a_reserva.csv"), "utf8").trim();

describe("Biogreen anonimizado", () => {
  const cliente = leerRoomingCliente(leerFixture("rooming_cliente_anon.csv"));

  it("lee 69 pasajeros de ejemplo y no trae documentos", () => {
    expect(cliente.errores).toEqual([]);
    expect(cliente.huespedes).toHaveLength(69);
    expect(cliente.titulo).toMatch(/SINERGIA 2026/);
    expect(cliente.huespedes.every((h) => h.dni === "" && h.huesped.startsWith("Pasajero"))).toBe(true);
    expect(cliente.huespedes.filter((h) => h.restriccion)).toHaveLength(5);
  });

  it("con el reparto de la reserva reproduce la hoja 1", () => {
    const r = convertirAImportarPax({ huespedes: cliente.huespedes, reparto: REPARTO_RESERVA_4309860, anio: 2026 });
    expect(r.filas.filter((f) => f.TipoHab).map((f) => f.TipoHab).filter((t, i, arr) => arr.indexOf(t) === i)).toEqual(["01", "02", "03", "04"]);
    expect(filasACsv(r.filas)).toBe(hoja1);
    expect(COLUMNAS_IMPORTAR_PAX.join(",")).toBe(template);
    expect(r.filas.filter((f) => f.TipoHab === "03")).toHaveLength(3);
    expect(r.filas.filter((f) => f.FechaIngreso === "2026-10-24" && f.FechaSalida === "2026-10-25")).toHaveLength(69);
    expect(r.filas.filter((f) => f.Apellido === "" && f.TipoHab === "")).toHaveLength(34);
  });

  it("sin el reparto no asigna las Doble y avisa las restricciones", () => {
    const r = convertirAImportarPax({ huespedes: cliente.huespedes, reparto: [], anio: 2026 });
    expect(r.filas.filter((f) => f.TipoHab === "01" || f.TipoHab === "02" || f.TipoHab === "04")).toHaveLength(0);
    expect(r.filas.filter((f) => f.TipoHab === "03")).toHaveLength(3);
    expect(r.preguntas.some((p) => p.campo === "tipo_hab" && /Doble/.test(p.pregunta))).toBe(true);
    expect(r.alertas).toHaveLength(5);
    expect(r.alertas.every((a) => a.detalle.includes("No va en el archivo"))).toBe(true);
    expect(r.filas.every((f) => !f.Observaciones.includes("aliment"))).toBe(true);
  });

  it("marca el corte de nombre para revisión", () => {
    const r = convertirAImportarPax({ huespedes: cliente.huespedes, reparto: REPARTO_RESERVA_4309860, anio: 2026 });
    expect(r.revision.some((x) => x.campo === "corte_nombre")).toBe(true);
    expect(r.revision.some((x) => x.campo === "reparto_doble")).toBe(true);
    expect(r.revision.some((x) => x.campo === "observaciones")).toBe(true);
  });
});
