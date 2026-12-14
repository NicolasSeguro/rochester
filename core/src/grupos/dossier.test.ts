import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { cargarCatalogoConcept } from "./catalogo.js";
import { convertirGrupo } from "./convertir.js";
import {
  AHORA_DEMO,
  PEDIDO_DOSSIER_COMPLETO,
  REFERENCIA_EJEMPLO,
  TEXTO_CANTIDADES_DOSSIER,
  roomingDossierCsv,
} from "./ejemplos-dossier.js";
import { exportarExcel, filasDesdePropuesta } from "./exportar-excel.js";
import { interpretarCantidades } from "./interpretar-solicitud.js";
import { cargarPlantillaEjemplo } from "./plantilla-excel.js";

const catalogo = cargarCatalogoConcept();
const plantilla = cargarPlantillaEjemplo();

async function dossier(opts?: { aprobar?: boolean; sinDocumentoEnFila?: number; tarifaPaga?: string | null }) {
  return convertirGrupo({
    tenantId: "rochester",
    texto: PEDIDO_DOSSIER_COMPLETO,
    roomingCsv: roomingDossierCsv(opts?.sinDocumentoEnFila ? { sinDocumentoEnFila: opts.sinDocumentoEnFila } : undefined),
    referencia: REFERENCIA_EJEMPLO,
    ahora: AHORA_DEMO,
    catalogo,
    plantilla,
    tarifaPaga: opts?.tarifaPaga === undefined ? "BB1" : opts.tarifaPaga,
    revision: opts?.aprobar
      ? { aprobada: true, revisor: "Revisor Ejemplo", en: AHORA_DEMO.toISOString() }
      : undefined,
  });
}

describe("cantidades del dossier", () => {
  it("lee 2 sim, 3 matrimoniales, 20 twin con 1 free y 4 triples", () => {
    expect(interpretarCantidades(TEXTO_CANTIDADES_DOSSIER)).toEqual([
      { tipo: "sim", cantidad: 2, free: 0 },
      { tipo: "matrimonial", cantidad: 3, free: 0 },
      { tipo: "twin", cantidad: 20, free: 1 },
      { tipo: "triple", cantidad: 4, free: 0 },
    ]);
  });
});

describe("convertir el dossier contra RH Concept", () => {
  it("mapea matrimonial, twin y triple a TIPHAB reales y deja el sim para una persona", async () => {
    const r = await dossier();
    expect(r.pasajeros).toHaveLength(60);
    expect(r.ficha.empresaSlug).toBe("concept");
    expect(r.propuesta.habitaciones.filter((h) => h.tipo === "sim")).toHaveLength(0);
    expect(r.propuesta.sinHabitacion.map((p) => p.tipoHabitacion).every((t) => t === "sim")).toBe(true);
    expect(r.propuesta.sinHabitacion).toHaveLength(2);

    const mat = r.propuesta.habitaciones.filter((h) => h.tipo === "matrimonial");
    const twin = r.propuesta.habitaciones.filter((h) => h.tipo === "twin");
    const tri = r.propuesta.habitaciones.filter((h) => h.tipo === "triple");
    expect(mat).toHaveLength(3);
    expect(twin).toHaveLength(20);
    expect(tri).toHaveLength(4);
    expect(new Set(mat.map((h) => h.tiphab))).toEqual(new Set(["01"]));
    expect(new Set(twin.map((h) => h.tiphab))).toEqual(new Set(["02"]));
    expect(new Set(tri.map((h) => h.tiphab))).toEqual(new Set(["03"]));

    const free = twin.filter((h) => h.free);
    expect(free).toHaveLength(1);
    expect(free[0]!.codigoTarifa).toBe("COM2");
    expect(free[0]!.pasajeros).toHaveLength(2);
    expect(twin.filter((h) => !h.free).every((h) => h.codigoTarifa === "BB1")).toBe(true);
    expect(JSON.stringify(r.propuesta)).not.toContain("\"001\"");

    const sim = r.mapeo.find((m) => m.tipo === "sim");
    expect(sim?.estado).toBe("sin_candidato");
    expect(sim?.elegido).toBeNull();
    expect(r.preguntas.some((p) => p.campo === "mapeo_tipo" && /sim/.test(p.pregunta))).toBe(true);
    expect(r.puedeExportar).toBe(false);
    expect(r.controles.find((c) => c.nombre === "total_excel")?.detalle).toContain("de menos");
  });

  it("la vista previa HTRBCD usa TIPHAB y CANTHA y no inventa NROBLO", async () => {
    const r = await dossier();
    expect(r.bloqueo.map((f) => [f.TIPHAB, f.CANTHA, f.IDHOTEL, f.NROBLO, f.NROREG, f.TIPREG])).toEqual([
      ["01", "3", "CONCEP", "", "", ""],
      ["02", "20", "CONCEP", "", "", ""],
      ["03", "4", "CONCEP", "", "", ""],
    ]);
    expect(r.bloqueo.every((f) => f.FCHDSD === "2026-04-10" && f.FCHHST === "2026-04-14")).toBe(true);
    expect(r.bloqueo.find((f) => f.TIPHAB === "02")?.OBSERV).toContain("COM2");
    expect(r.bloqueo.some((f) => f.TIPHAB === "FIC")).toBe(false);
  });

  it("la seña vencida solo marca el plazo", async () => {
    const r = await dossier();
    expect(r.ficha.plazos.sena).toEqual({ fecha: "2026-03-01", estado: "vencido" });
    expect(r.ficha.plazos.rooming.estado).toBe("proximo");
    expect(r.ficha.plazos.saldo.estado).toBe("pendiente");
    expect(r.ficha.estado).toBe("en_revision");
    expect(r.ficha.lineas.map((l) => l.tipo)).toEqual(["sim", "matrimonial", "twin", "triple"]);
    expect(JSON.stringify(r.ficha)).not.toMatch(/cancelad/i);
  });

  it("un twin free con tarifa paga elegida exporta COM2 y las columnas de la plantilla", async () => {
    const texto = `Cliente: Grupo Ejemplo Austral
Empresa: concept
Entrada: 2026-06-01
Salida: 2026-06-03
Seña: 2026-05-01
Saldo: 2026-05-20
Rooming: 2026-05-25
1 twin —1 free—`;
    const csv = `habitacion,tipo_habitacion,apellido,nombre,tipo_documento,numero_documento,free
T01,twin,Ejemplo,Uno,DNI,EJ-0001,si
T01,twin,Ejemplo,Dos,DNI,EJ-0002,si`;
    const r = await convertirGrupo({
      tenantId: "rochester",
      texto,
      roomingCsv: csv,
      referencia: REFERENCIA_EJEMPLO,
      ahora: new Date("2026-04-01T15:00:00.000Z"),
      catalogo,
      plantilla,
      tarifaPaga: "BB1",
      revision: { aprobada: true, revisor: "Revisor Ejemplo", en: "2026-04-01T15:00:00.000Z" },
    });
    expect(r.puedeExportar).toBe(true);
    expect(r.propuesta.habitaciones).toHaveLength(1);
    expect(r.propuesta.habitaciones[0]).toMatchObject({ tiphab: "02", codigoTarifa: "COM2", free: true });
    const filas = filasDesdePropuesta(r.ficha, r.propuesta, catalogo);
    expect(filas.filter((f) => f.tipo_hab).map((f) => f.tipo_hab)).toEqual(["02", "02"]);
    expect(filas.at(-1)?.tipo_hab).toBe("");
    const buf = await exportarExcel(filas, plantilla);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    const hoja = wb.getWorksheet("hoja 1");
    const encabezados = plantilla.columnas.map((_, i) => String(hoja!.getRow(1).getCell(i + 1).value));
    expect(encabezados).toEqual(plantilla.columnas.map((c) => c.encabezado));
    const idx = plantilla.columnas.findIndex((c) => c.clave === "tipo_hab");
    expect(String(hoja!.getRow(2).getCell(idx + 1).value)).toBe("02");
  });

  it("un documento vacío genera una pregunta y no un número inventado", async () => {
    const r = await dossier({ sinDocumentoEnFila: 4 });
    const vacio = r.pasajeros.find((p) => p.orden === 4);
    expect(vacio?.numeroDocumento).toBeNull();
    expect(r.preguntas.some((p) => p.campo === "numero_documento" && p.fila === 4)).toBe(true);
    expect(JSON.stringify(vacio)).not.toMatch(/00000000|sin dato|s\/d/i);
    expect(r.puedeExportar).toBe(false);
  });

  it("el pedido sin fechas no inventa una estadía", async () => {
    const r = await convertirGrupo({
      tenantId: "rochester",
      texto: TEXTO_CANTIDADES_DOSSIER,
      roomingCsv: roomingDossierCsv(),
      ahora: AHORA_DEMO,
      catalogo,
      plantilla,
      tarifaPaga: "BB1",
    });
    expect(r.solicitud.fechaEntrada).toBeNull();
    expect(r.solicitud.fechaSalida).toBeNull();
    expect(r.solicitud.plazos).toEqual({ sena: null, saldo: null, rooming: null });
    expect(r.preguntas.map((p) => p.campo)).toEqual(expect.arrayContaining(["fecha_entrada", "plazo_sena"]));
    expect(JSON.stringify(r.solicitud)).not.toMatch(/2026-/);
    expect(r.puedeExportar).toBe(false);
  });
});
