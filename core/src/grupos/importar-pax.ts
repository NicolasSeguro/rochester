import { sumarDias } from "./deadlines.js";
import type { Faltante } from "./tipos.js";

/**
 * Formato de "Importar Pax a Reserva" tomado de la hoja 1 del caso Biogreen.
 * No está confirmado que CQR exija .xls (BIFF); se exporta xlsx con TipoHab como texto.
 * Las filas en blanco separan habitaciones. El significado de Observaciones no está cerrado.
 */
export const COLUMNAS_IMPORTAR_PAX = [
  "Apellido",
  "Nombre",
  "Tipdoc",
  "Documento",
  "Sexo",
  "Nacimiento",
  "Estadocivil",
  "FechaIngreso",
  "FechaSalida",
  "TipoHab",
  "Observaciones",
] as const;

export type ColumnaImportarPax = (typeof COLUMNAS_IMPORTAR_PAX)[number];
export type FilaImportarPax = Record<ColumnaImportarPax, string>;

export type HuespedCliente = {
  orden: number;
  habitacion: string;
  tipoCliente: string;
  huesped: string;
  noches: number;
  nochesQueUsa: string;
  dni: string;
  celular: string;
  restriccion: string;
};

export type RepartoHabitacion = { tiphab: string; habitaciones: string[] };

export type RevisionHumanaMarca = { campo: string; detalle: string };

export type ResultadoImportarPax = {
  filas: FilaImportarPax[];
  revision: RevisionHumanaMarca[];
  alertas: RevisionHumanaMarca[];
  preguntas: Faltante[];
};

const TIPDOC_DEFAULT = "DN";

export function leerRoomingCliente(csv: string): { titulo: string | null; huespedes: HuespedCliente[]; errores: string[] } {
  const matriz = parsearCsvConservandoVacios(csv);
  const headerEn = matriz.findIndex((f) => norm(f[0] ?? "") === "habitacion" && norm(f[1] ?? "").startsWith("tipo"));
  if (headerEn < 0) return { titulo: null, huespedes: [], errores: ["No se encontró la fila de encabezados del rooming del cliente."] };
  const titulo = headerEn > 0 ? (matriz[0]?.[0]?.trim() || null) : null;
  const huespedes: HuespedCliente[] = [];
  matriz.slice(headerEn + 1).forEach((fila, i) => {
    if (fila.every((c) => c.trim() === "")) return;
    const noches = Number.parseInt((fila[3] ?? "").trim(), 10);
    huespedes.push({
      orden: i + 1,
      habitacion: (fila[0] ?? "").trim(),
      tipoCliente: (fila[1] ?? "").trim(),
      huesped: (fila[2] ?? "").trim(),
      noches: Number.isFinite(noches) ? noches : 0,
      nochesQueUsa: (fila[4] ?? "").trim(),
      dni: (fila[5] ?? "").trim(),
      celular: (fila[6] ?? "").trim(),
      restriccion: (fila[7] ?? "").trim(),
    });
  });
  return { titulo, huespedes, errores: [] };
}

/**
 * Arma el archivo de importación. "Doble" no elige 01, 02 ni 04: solo entra el reparto
 * que trae la reserva. El corte de nombre y Observaciones se proponen y quedan marcados.
 */
export function convertirAImportarPax(opts: {
  huespedes: HuespedCliente[];
  reparto: RepartoHabitacion[];
  anio: number | null;
}): ResultadoImportarPax {
  const revision: RevisionHumanaMarca[] = [];
  const alertas: RevisionHumanaMarca[] = [];
  const preguntas: Faltante[] = [];
  const porHabitacion = new Map<string, string>();
  for (const linea of opts.reparto) {
    for (const hab of linea.habitaciones) porHabitacion.set(hab, linea.tiphab);
  }
  if (opts.reparto.length > 0) {
    revision.push({
      campo: "reparto_doble",
      detalle: "Doble puede ser 01, 02 o 04. Se usó el reparto de la reserva, no se dedujo del rooming. Hay que revisarlo.",
    });
  }
  if (opts.anio === null) {
    preguntas.push({
      campo: "anio_estadia",
      fila: null,
      pregunta: "El rooming trae el día y el mes (24/10) sin año. ¿De qué año es el bloqueo?",
    });
  }

  const grupos = new Map<string, HuespedCliente[]>();
  for (const h of opts.huespedes) {
    const lista = grupos.get(h.habitacion) ?? [];
    lista.push(h);
    grupos.set(h.habitacion, lista);
    if (h.restriccion) {
      alertas.push({
        campo: "restriccion_alimentaria",
        detalle: `${h.habitacion} · ${h.huesped}: ${h.restriccion}. No va en el archivo de importación.`,
      });
    }
    if (!h.dni) {
      preguntas.push({
        campo: "documento",
        fila: h.orden,
        pregunta: `Falta el documento de ${h.huesped} (${h.habitacion}). No se inventa.`,
      });
    }
  }

  const asignados: { tiphab: string; habitacion: string; huespedes: HuespedCliente[] }[] = [];
  for (const [habitacion, huespedes] of grupos) {
    const tipoCliente = huespedes[0]?.tipoCliente ?? "";
    const delReparto = porHabitacion.get(habitacion);
    const explicito = tipoExplicito(tipoCliente);
    const tiphab = delReparto ?? explicito;
    if (!tiphab) {
      preguntas.push({
        campo: "tipo_hab",
        fila: null,
        pregunta: `${habitacion} figura como "${tipoCliente}". Doble no se asigna a 01, 02 ni 04 sin el reparto de la reserva.`,
      });
      continue;
    }
    if (delReparto && explicito && delReparto !== explicito) {
      preguntas.push({
        campo: "tipo_hab",
        fila: null,
        pregunta: `${habitacion} dice "${tipoCliente}" (${explicito}) y el reparto dice ${delReparto}. ¿Cuál vale?`,
      });
      continue;
    }
    asignados.push({ tiphab, habitacion, huespedes });
  }

  asignados.sort((a, b) => a.tiphab.localeCompare(b.tiphab) || a.habitacion.localeCompare(b.habitacion));

  const filas: FilaImportarPax[] = [];
  let nombresRevisar = false;
  for (const grupo of asignados) {
    grupo.huespedes.forEach((h, indice) => {
      const nombre = proponerNombre(h.huesped);
      if (nombre.revisar) nombresRevisar = true;
      const ingreso = opts.anio === null ? "" : fechaDesdeDiaMes(h.nochesQueUsa, opts.anio);
      const salida = ingreso && h.noches > 0 ? sumarDias(ingreso, h.noches) : "";
      if (!ingreso && opts.anio !== null) {
        preguntas.push({
          campo: "fecha_ingreso",
          fila: h.orden,
          pregunta: `No se leyó la fecha "${h.nochesQueUsa}" de ${h.huesped}.`,
        });
      }
      filas.push({
        Apellido: nombre.apellido,
        Nombre: nombre.nombre,
        Tipdoc: TIPDOC_DEFAULT,
        Documento: h.dni,
        Sexo: "",
        Nacimiento: "",
        Estadocivil: "",
        FechaIngreso: ingreso,
        FechaSalida: salida,
        TipoHab: grupo.tiphab,
        Observaciones: observacionPropuesta(grupo.tiphab, indice),
      });
    });
    filas.push(filaEnBlanco());
  }

  if (nombresRevisar) {
    revision.push({
      campo: "corte_nombre",
      detalle: "El corte apellido/nombre es una propuesta. En el archivo anonimizado «Pasajero NNN» queda PASAJERO / NNN. En un rooming real hay que revisarlo (apellidos adelante, typos).",
    });
  }
  if (filas.some((f) => f.Observaciones)) {
    revision.push({
      campo: "observaciones",
      detalle: "Observaciones (ARMAR, DOBLE, TWIN, TRIPLE) copian el patrón del archivo del hotel. El significado no está confirmado.",
    });
  }
  return { filas, revision, alertas, preguntas };
}

export function filaEnBlanco(): FilaImportarPax {
  return {
    Apellido: "", Nombre: "", Tipdoc: "", Documento: "", Sexo: "", Nacimiento: "",
    Estadocivil: "", FechaIngreso: "", FechaSalida: "", TipoHab: "", Observaciones: "",
  };
}

export function filasACsv(filas: FilaImportarPax[]): string {
  const lineas = [COLUMNAS_IMPORTAR_PAX.join(",")];
  for (const fila of filas) lineas.push(COLUMNAS_IMPORTAR_PAX.map((c) => fila[c]).join(","));
  return `${lineas.join("\n")}\n`;
}

export function csvImportarPaxAFilas(csv: string): FilaImportarPax[] {
  const matriz = parsearCsvConservandoVacios(csv);
  const cuerpo = matriz.slice(1);
  return cuerpo.map((fila) => {
    const out = filaEnBlanco();
    COLUMNAS_IMPORTAR_PAX.forEach((col, i) => {
      out[col] = fila[i] ?? "";
    });
    return out;
  });
}

/** Triple se reconoce en el texto. Doble no elige un TIPHAB. */
export function tipoExplicito(tipoCliente: string): string | null {
  const t = tipoCliente.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (t.includes("triple")) return "03";
  return null;
}

function proponerNombre(huesped: string): { apellido: string; nombre: string; revisar: boolean } {
  const m = /^pasajero\s+(\d+)$/i.exec(huesped.trim());
  if (m) return { apellido: "PASAJERO", nombre: m[1]!, revisar: true };
  return { apellido: huesped.trim().toUpperCase(), nombre: "", revisar: true };
}

function observacionPropuesta(tiphab: string, indice: number): string {
  if (tiphab === "03") return indice === 1 ? "TRIPLE" : "";
  if (tiphab === "02") return indice === 0 ? "DOBLE" : "TWIN";
  if (tiphab === "01" || tiphab === "04") return indice === 0 ? "ARMAR" : "TWIN";
  return "";
}

function fechaDesdeDiaMes(valor: string, anio: number): string {
  const m = /^(\d{1,2})\/(\d{1,2})$/.exec(valor.trim());
  if (!m) return "";
  const dia = m[1]!.padStart(2, "0");
  const mes = m[2]!.padStart(2, "0");
  const iso = `${anio}-${mes}-${dia}`;
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? iso : "";
}

export function parsearCsvConservandoVacios(texto: string): string[][] {
  const src = texto.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const filas: string[][] = [];
  let fila: string[] = [];
  let celda = "";
  let entreComillas = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (entreComillas) {
      if (c === '"') {
        if (src[i + 1] === '"') { celda += '"'; i++; }
        else entreComillas = false;
      } else celda += c;
    } else if (c === '"') entreComillas = true;
    else if (c === ",") { fila.push(celda); celda = ""; }
    else if (c === "\n") { fila.push(celda); filas.push(fila); fila = []; celda = ""; }
    else celda += c;
  }
  if (celda.length > 0 || fila.length > 0) { fila.push(celda); filas.push(fila); }
  return filas;
}

function norm(valor: string): string {
  return valor.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}
