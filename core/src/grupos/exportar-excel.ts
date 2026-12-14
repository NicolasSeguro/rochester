import ExcelJS from "exceljs";
import { categoriaDe, type Catalogo } from "./catalogo.js";
import { filaVacia, type FilaExcel, type PlantillaExcel } from "./plantilla-excel.js";
import type { ControlGrupo, Faltante, FichaBloqueo, PropuestaAsignacion, ResultadoConversion, RevisionHumana } from "./tipos.js";

/** Una fila por pasajero asignado. Quien quedó sin habitación no entra: el total deja de cerrar y el checklist lo marca. */
export function filasDesdePropuesta(
  ficha: FichaBloqueo,
  propuesta: PropuestaAsignacion,
  catalogo: Catalogo,
): FilaExcel[] {
  const filas: FilaExcel[] = [];
  for (const h of propuesta.habitaciones) {
    const categoria = categoriaDe(catalogo, h.tipo);
    for (const p of h.pasajeros) {
      const fila = filaVacia();
      fila.empresa = ficha.empresaSlug ?? "";
      fila.referencia_grupo = ficha.referencia ?? "";
      fila.habitacion = h.habitacion;
      fila.categoria = categoria?.nombre ?? "";
      fila.codigo_categoria = h.codigoCategoria;
      fila.codigo_tarifa = h.codigoTarifa;
      fila.apellido = p.apellido ?? "";
      fila.nombre = p.nombre ?? "";
      fila.tipo_documento = p.tipoDocumento ?? "";
      fila.numero_documento = p.numeroDocumento ?? "";
      fila.fecha_entrada = ficha.fechaEntrada ?? "";
      fila.fecha_salida = ficha.fechaSalida ?? "";
      fila.free = h.free ? "si" : "no";
      filas.push(fila);
    }
  }
  return filas;
}

export async function exportarExcel(filas: FilaExcel[], plantilla: PlantillaExcel): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "Rochester Grupos";
  wb.description = plantilla.aviso;
  const hoja = wb.addWorksheet(plantilla.hoja);
  const header = hoja.getRow(1);
  plantilla.columnas.forEach((col, j) => {
    header.getCell(j + 1).value = col.encabezado;
  });
  header.commit();

  filas.forEach((fila, i) => {
    const row = hoja.getRow(i + 2);
    plantilla.columnas.forEach((col, j) => {
      const cell = row.getCell(j + 1);
      const valor = fila[col.clave] ?? "";
      // Texto forzado: "001" y los documentos no pueden convertirse en número (001 → 1).
      cell.value = valor;
      cell.numFmt = "@";
    });
    row.commit();
  });

  const crudo = await wb.xlsx.writeBuffer();
  return Buffer.from(crudo);
}

export function evaluarExportacion(resultado: {
  revision: RevisionHumana;
  preguntas: Faltante[];
  controles: ControlGrupo[];
}): { puedeExportar: boolean; motivo: string | null } {
  if (resultado.controles.some((c) => c.resultado === "fail")) {
    return { puedeExportar: false, motivo: "El checklist tiene errores. No se exporta." };
  }
  if (resultado.preguntas.length > 0) {
    return { puedeExportar: false, motivo: "Hay datos faltantes. No se inventan ni se exporta hasta responderlos." };
  }
  if (!resultado.revision.aprobada) {
    return { puedeExportar: false, motivo: "Falta la aprobación humana de la asignación." };
  }
  return { puedeExportar: true, motivo: null };
}

export function aplicarRevision(resultado: ResultadoConversion, revision: RevisionHumana): ResultadoConversion {
  const evaluacion = evaluarExportacion({ ...resultado, revision });
  if (!evaluacion.puedeExportar) {
    return {
      ...resultado,
      revision: { aprobada: false, revisor: null, en: null },
      puedeExportar: false,
      ficha: { ...resultado.ficha, estado: "en_revision" },
    };
  }
  return {
    ...resultado,
    revision,
    puedeExportar: true,
    ficha: { ...resultado.ficha, estado: "aprobado" },
  };
}
