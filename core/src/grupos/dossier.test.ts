import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import { cargarCatalogoEjemplo, CODIGO_TARIFA_FREE } from "./catalogo.js";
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

const catalogo = cargarCatalogoEjemplo();
const plantilla = cargarPlantillaEjemplo();

async function dossier(opts?: { aprobar?: boolean; sinDocumentoEnFila?: number; csvExtra?: string }) {
  const csv = opts?.csvExtra ?? roomingDossierCsv(opts?.sinDocumentoEnFila ? { sinDocumentoEnFila: opts.sinDocumentoEnFila } : undefined);
  return convertirGrupo({
    tenantId: "rochester",
    texto: PEDIDO_DOSSIER_COMPLETO,
    roomingCsv: csv,
    referencia: REFERENCIA_EJEMPLO,
    ahora: AHORA_DEMO,
    catalogo,
    plantilla,
    revision: opts?.aprobar
      ? { aprobada: true, revisor: "Revisor Ejemplo", en: AHORA_DEMO.toISOString() }
      : undefined,
  });
}

describe("cantidades del dossier", () => {
  it("lee 2 sim, 3 matrimoniales, 20 twin con 1 free y 4 triples", () => {
    expect(interpretarCantidades(TEXTO_CANTIDADES_DOSSIER, catalogo)).toEqual([
      { tipo: "sim", cantidad: 2, free: 0 },
      { tipo: "matrimonial", cantidad: 3, free: 0 },
      { tipo: "twin", cantidad: 20, free: 1 },
      { tipo: "triple", cantidad: 4, free: 0 },
    ]);
  });
});

describe("convertir el ejemplo del dossier", () => {
  it("arma 29 habitaciones, 60 pasajeros y la free con tarifa 001, sin aprobar el Excel", async () => {
    const r = await dossier();
    expect(r.pasajeros).toHaveLength(60);
    expect(r.propuesta.habitaciones).toHaveLength(29);
    expect(r.propuesta.sinHabitacion).toEqual([]);
    expect(r.propuesta.habitaciones.filter((h) => h.tipo === "sim")).toHaveLength(2);
    expect(r.propuesta.habitaciones.filter((h) => h.tipo === "matrimonial")).toHaveLength(3);
    expect(r.propuesta.habitaciones.filter((h) => h.tipo === "twin")).toHaveLength(20);
    expect(r.propuesta.habitaciones.filter((h) => h.tipo === "triple")).toHaveLength(4);

    const free = r.propuesta.habitaciones.filter((h) => h.free);
    expect(free).toHaveLength(1);
    expect(free[0]!.tipo).toBe("twin");
    expect(free[0]!.codigoTarifa).toBe(CODIGO_TARIFA_FREE);
    for (const p of free[0]!.pasajeros) expect(p.numeroDocumento).toMatch(/^EJ-/);
    expect(free[0]!.pasajeros).toHaveLength(2);

    const pagas = r.propuesta.habitaciones.filter((h) => !h.free);
    expect(pagas.every((h) => h.codigoTarifa === "TAR-EJEMPLO")).toBe(true);
    expect(pagas.every((h) => h.codigoTarifa !== CODIGO_TARIFA_FREE)).toBe(true);

    expect(r.controles.filter((c) => c.resultado === "fail")).toEqual([]);
    expect(r.controles.find((c) => c.nombre === "free_001")?.detalle).toContain("001");
    expect(r.preguntas).toEqual([]);
    expect(r.puedeExportar).toBe(false);
    expect(r.ficha.estado).toBe("en_revision");
    expect(r.ficha.tenantId).toBe("rochester");
    expect(r.ficha.empresaSlug).toBe("concept");
  });

  it("la seña vencida solo marca el plazo: no cambia el estado ni las habitaciones", async () => {
    const r = await dossier();
    expect(r.ficha.plazos.sena).toEqual({ fecha: "2026-03-01", estado: "vencido" });
    expect(r.ficha.plazos.rooming.estado).toBe("proximo");
    expect(r.ficha.plazos.saldo.estado).toBe("pendiente");
    expect(r.ficha.estado).toBe("en_revision");
    expect(r.ficha.lineas).toEqual([
      { tipo: "sim", cantidad: 2, free: 0 },
      { tipo: "matrimonial", cantidad: 3, free: 0 },
      { tipo: "twin", cantidad: 20, free: 1 },
      { tipo: "triple", cantidad: 4, free: 0 },
    ]);
    expect(JSON.stringify(r.ficha)).not.toMatch(/cancelad/i);
    expect(r.controles.find((c) => c.nombre === "free_cantidad")?.resultado).toBe("ok");
  });

  it("con la aprobación humana habilita el Excel y el vencimiento sigue en la ficha", async () => {
    const r = await dossier({ aprobar: true });
    expect(r.puedeExportar).toBe(true);
    expect(r.ficha.estado).toBe("aprobado");
    expect(r.ficha.plazos.sena.estado).toBe("vencido");
    expect(r.revision).toMatchObject({ aprobada: true, revisor: "Revisor Ejemplo" });

    const filas = filasDesdePropuesta(r.ficha, r.propuesta, catalogo);
    expect(filas).toHaveLength(60);
    expect(filas.filter((f) => f.codigo_tarifa === "001")).toHaveLength(2);
    expect(filas.filter((f) => f.free === "si").every((f) => f.codigo_tarifa === "001")).toBe(true);

    const buf = await exportarExcel(filas, plantilla);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(buf as never);
    const hoja = wb.getWorksheet("Pasajeros");
    expect(hoja).toBeTruthy();
    const encabezados = plantilla.columnas.map((_, i) => String(hoja!.getRow(1).getCell(i + 1).value));
    expect(encabezados).toEqual(plantilla.columnas.map((c) => c.encabezado));
    expect(wb.description).toMatch(/EJEMPLO/);

    const codigos: string[] = [];
    hoja!.eachRow((row, n) => {
      if (n === 1) return;
      const idx = plantilla.columnas.findIndex((c) => c.clave === "codigo_tarifa");
      codigos.push(String(row.getCell(idx + 1).value));
    });
    expect(codigos.filter((c) => c === "001")).toHaveLength(2);
    expect(codigos).toHaveLength(60);
  });

  it("un documento vacío genera una pregunta y no un número inventado", async () => {
    const r = await dossier({ sinDocumentoEnFila: 4 });
    const vacio = r.pasajeros.find((p) => p.orden === 4);
    expect(vacio?.numeroDocumento).toBeNull();
    expect(r.preguntas.some((p) => p.campo === "numero_documento" && p.fila === 4 && /documento/i.test(p.pregunta))).toBe(true);
    expect(r.pasajeros.every((p) => p.numeroDocumento === null || /^EJ-\d+$/.test(p.numeroDocumento))).toBe(true);
    expect(JSON.stringify(vacio)).not.toMatch(/00000000|sin dato|s\/d/i);
    expect(r.puedeExportar).toBe(false);
    expect(r.controles.find((c) => c.nombre === "documentos")?.resultado).toBe("fail");
  });

  it("el pedido sin fechas no inventa una estadía", async () => {
    const r = await convertirGrupo({
      tenantId: "rochester",
      texto: TEXTO_CANTIDADES_DOSSIER,
      roomingCsv: roomingDossierCsv(),
      ahora: AHORA_DEMO,
      catalogo,
      plantilla,
    });
    expect(r.solicitud.fechaEntrada).toBeNull();
    expect(r.solicitud.fechaSalida).toBeNull();
    expect(r.solicitud.plazos).toEqual({ sena: null, saldo: null, rooming: null });
    expect(r.solicitud.cliente).toBeNull();
    expect(r.preguntas.map((p) => p.campo)).toEqual(expect.arrayContaining([
      "cliente",
      "empresa",
      "fecha_entrada",
      "fecha_salida",
      "plazo_sena",
      "plazo_saldo",
      "plazo_rooming",
    ]));
    expect(JSON.stringify(r.solicitud)).not.toMatch(/2026-/);
    expect(r.puedeExportar).toBe(false);
  });
});
