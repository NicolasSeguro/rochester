import ExcelJS from "exceljs";
import { normalizarAlias, tipoPorAlias, type Catalogo } from "./catalogo.js";
import type { Faltante, Pasajero, TipoHabitacion } from "./tipos.js";

/** Tope defensivo: un rooming de hotel no llega a esto, y evita guardar un archivo enorme en memoria. */
export const MAX_FILAS_ROOMING = 2000;

export type LecturaRooming = {
  pasajeros: Pasajero[];
  preguntas: Faltante[];
  errores: string[];
};

const CAMPOS = {
  apellido: ["apellido", "apellidos"],
  nombre: ["nombre", "nombres"],
  tipoDocumento: ["tipo_documento", "tipo_doc", "tipodocumento"],
  numeroDocumento: ["numero_documento", "nro_documento", "documento", "dni", "pasaporte"],
  tipoHabitacion: ["tipo_habitacion", "tipo", "categoria"],
  habitacion: ["habitacion", "nro_habitacion", "room", "hab"],
  free: ["free", "cortesia", "tarifa_free"],
} as const;

type Campo = keyof typeof CAMPOS;

export function leerRoomingCsv(csv: string, catalogo: Catalogo): LecturaRooming {
  return filasAPasajeros(parsearCsv(csv), catalogo);
}

export async function leerRoomingXlsx(buf: Buffer, catalogo: Catalogo): Promise<LecturaRooming> {
  const wb = new ExcelJS.Workbook();
  // exceljs declara su propio Buffer (extiende ArrayBuffer) y no acepta el Buffer de Node.
  await wb.xlsx.load(buf as never);
  const hoja = wb.worksheets[0];
  if (!hoja) return { pasajeros: [], preguntas: [], errores: ["El Excel no tiene hojas."] };
  const matriz: string[][] = [];
  hoja.eachRow((row) => {
    const valores = row.values as unknown[];
    const celdas: string[] = [];
    const ultima = Math.max(valores.length - 1, 0);
    for (let i = 1; i <= ultima; i++) celdas.push(celdaATexto(valores[i]));
    matriz.push(celdas);
  });
  return filasAPasajeros(matriz, catalogo);
}

export function parsearCsv(texto: string): string[][] {
  const src = texto.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const filas: string[][] = [];
  let fila: string[] = [];
  let celda = "";
  let entreComillas = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!;
    if (entreComillas) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          celda += '"';
          i++;
        } else entreComillas = false;
      } else celda += c;
    } else if (c === '"') entreComillas = true;
    else if (c === ",") {
      fila.push(celda);
      celda = "";
    } else if (c === "\n") {
      fila.push(celda);
      filas.push(fila);
      fila = [];
      celda = "";
    } else celda += c;
  }
  if (celda.length > 0 || fila.length > 0) {
    fila.push(celda);
    filas.push(fila);
  }
  return filas.filter((f) => f.some((c) => c.trim() !== ""));
}

function filasAPasajeros(matriz: string[][], catalogo: Catalogo): LecturaRooming {
  if (matriz.length === 0) {
    return { pasajeros: [], preguntas: [], errores: ["El rooming está vacío."] };
  }
  const encabezados = matriz[0]!.map(normHeader);
  const columnas = mapearColumnas(encabezados);
  if ("error" in columnas) return { pasajeros: [], preguntas: [], errores: [columnas.error] };
  if (columnas.apellido === undefined && columnas.nombre === undefined) {
    return {
      pasajeros: [],
      preguntas: [],
      errores: ["El rooming no tiene columnas de apellido o nombre reconocibles."],
    };
  }

  const datos = matriz.slice(1);
  if (datos.length > MAX_FILAS_ROOMING) {
    return {
      pasajeros: [],
      preguntas: [],
      errores: [`El rooming tiene ${datos.length} filas y el máximo es ${MAX_FILAS_ROOMING}. No se procesa una parte.`],
    };
  }

  const preguntas: Faltante[] = [];
  const pasajeros: Pasajero[] = [];
  const hayTipo = columnas.tipoHabitacion !== undefined;
  const hayDocumento = columnas.numeroDocumento !== undefined;
  const hayFree = columnas.free !== undefined;
  const headerDocumento = hayDocumento ? encabezados[columnas.numeroDocumento!] : undefined;

  if (!hayTipo) {
    preguntas.push({
      campo: "tipo_habitacion",
      fila: null,
      pregunta: "El rooming no trae el tipo de habitación. ¿Cómo se reparte entre sim, matrimonial, twin y triple? No se reparte por descarte.",
    });
  }
  if (!hayDocumento) {
    preguntas.push({
      campo: "numero_documento",
      fila: null,
      pregunta: "El rooming no trae la columna de documento. ¿En qué columna están? No se inventan los números.",
    });
  }

  datos.forEach((fila, indice) => {
    const orden = indice + 1;
    const apellido = leer(fila, columnas.apellido);
    const nombre = leer(fila, columnas.nombre);
    let tipoDocumento = leer(fila, columnas.tipoDocumento);
    const numeroDocumento = leer(fila, columnas.numeroDocumento);
    const tipoCrudo = leer(fila, columnas.tipoHabitacion);
    const habitacion = leer(fila, columnas.habitacion);
    const freeCrudo = columnas.free === undefined ? undefined : (fila[columnas.free] ?? "");

    if (!tipoDocumento && headerDocumento === "dni" && numeroDocumento) tipoDocumento = "DNI";
    if (!tipoDocumento && headerDocumento === "pasaporte" && numeroDocumento) tipoDocumento = "PASAPORTE";

    let tipo: TipoHabitacion | null = null;
    if (hayTipo) {
      if (!tipoCrudo) {
        preguntas.push({
          campo: "tipo_habitacion",
          fila: orden,
          pregunta: `Falta el tipo de habitación en la fila ${orden}. ¿Sim, matrimonial, twin o triple?`,
        });
      } else {
        tipo = tipoPorAlias(catalogo, tipoCrudo);
        if (!tipo) {
          preguntas.push({
            campo: "tipo_habitacion",
            fila: orden,
            pregunta: `El tipo "${tipoCrudo}" de la fila ${orden} no está en el catálogo. ¿Qué categoría es?`,
          });
        }
      }
    }

    let free: boolean | null = null;
    if (hayFree) {
      free = leerMarcaFree(freeCrudo ?? "");
      if (free === null && (freeCrudo ?? "").trim() !== "") {
        preguntas.push({
          campo: "free",
          fila: orden,
          pregunta: `No se entiende la marca free de la fila ${orden}. ¿Es free o no? No se asume.`,
        });
      }
      if ((freeCrudo ?? "").trim() === "") free = false;
    }

    if (!apellido || !nombre) {
      const quien = [apellido, nombre].filter(Boolean).join(" ");
      preguntas.push({
        campo: "nombre",
        fila: orden,
        pregunta: quien
          ? `Falta el nombre o el apellido de ${quien} (fila ${orden}). ¿Cómo figura en el rooming?`
          : `Falta el nombre y el apellido en la fila ${orden}. ¿Quién es?`,
      });
    }
    if (hayDocumento && !numeroDocumento) {
      const quien = [apellido, nombre].filter(Boolean).join(" ") || `la fila ${orden}`;
      preguntas.push({
        campo: "numero_documento",
        fila: orden,
        pregunta: `Falta el documento de ${quien} (fila ${orden}). ¿Cuál es? No se completa solo.`,
      });
    }

    pasajeros.push({
      orden,
      apellido,
      nombre,
      tipoDocumento,
      numeroDocumento,
      tipoHabitacion: tipo,
      habitacion,
      free,
    });
  });

  return { pasajeros, preguntas, errores: [] };
}

function mapearColumnas(encabezados: string[]): { error: string } | Partial<Record<Campo, number>> {
  const columnas: Partial<Record<Campo, number>> = {};
  for (let i = 0; i < encabezados.length; i++) {
    const header = encabezados[i] ?? "";
    if (!header) continue;
    const campo = (Object.keys(CAMPOS) as Campo[]).find((c) => (CAMPOS[c] as readonly string[]).includes(header));
    if (!campo) continue;
    if (columnas[campo] !== undefined) {
      return { error: `La columna "${header}" está repetida.` };
    }
    columnas[campo] = i;
  }
  return columnas;
}

function leer(fila: string[], indice: number | undefined): string | null {
  if (indice === undefined) return null;
  const valor = (fila[indice] ?? "").trim();
  return valor.length > 0 ? valor : null;
}

function leerMarcaFree(valor: string): boolean | null {
  const v = normalizarAlias(valor);
  if (v === "" || v === "no" || v === "false" || v === "0") return false;
  if (["si", "yes", "true", "1", "free", "x", "gratis", "cortesia"].includes(v)) return true;
  return null;
}

function normHeader(h: string): string {
  return normalizarAlias(h).replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function celdaATexto(valor: unknown): string {
  if (valor == null) return "";
  if (typeof valor === "string" || typeof valor === "number" || typeof valor === "boolean") return String(valor);
  if (valor instanceof Date) return valor.toISOString().slice(0, 10);
  if (typeof valor === "object") {
    const v = valor as { text?: unknown; result?: unknown; richText?: { text?: string }[] };
    if (typeof v.text === "string") return v.text;
    if (Array.isArray(v.richText)) return v.richText.map((p) => p.text ?? "").join("");
    if ("result" in v) return celdaATexto(v.result);
  }
  return "";
}
