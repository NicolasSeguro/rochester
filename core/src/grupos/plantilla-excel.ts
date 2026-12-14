import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Columnas que el convertidor sabe completar. El template real de CQR se carga
 * cambiando encabezados y orden; una clave desconocida se rechaza para no escribir una columna muda.
 */
export const CLAVES_COLUMNA = [
  "apellido",
  "nombre",
  "tipdoc",
  "documento",
  "sexo",
  "nacimiento",
  "estadocivil",
  "fecha_ingreso",
  "fecha_salida",
  "tipo_hab",
  "observaciones",
] as const;

export type ClaveColumna = (typeof CLAVES_COLUMNA)[number];

/** Sin estas columnas el Excel no sirve para revisar la asignación ni la tarifa free. */
const CLAVES_OBLIGATORIAS = [
  "apellido",
  "nombre",
  "tipdoc",
  "fecha_ingreso",
  "fecha_salida",
  "tipo_hab",
] as const satisfies readonly ClaveColumna[];

const esquema = z.object({
  provisorio: z.boolean(),
  aviso: z.string().min(1),
  hoja: z.string().min(1).max(31),
  columnas: z.array(z.object({
    clave: z.enum(CLAVES_COLUMNA),
    encabezado: z.string().min(1),
  })).min(1),
});

export type PlantillaExcel = z.infer<typeof esquema>;
export type FilaExcel = Record<ClaveColumna, string>;

export function parsearPlantilla(raw: unknown): PlantillaExcel {
  const parsed = esquema.safeParse(raw);
  if (!parsed.success) {
    const detalle = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Plantilla de Excel inválida -> ${detalle}`);
  }
  const plantilla = parsed.data;
  const claves = plantilla.columnas.map((c) => c.clave);
  if (new Set(claves).size !== claves.length) {
    throw new Error("Plantilla de Excel inválida -> hay claves repetidas");
  }
  const faltan = CLAVES_OBLIGATORIAS.filter((c) => !claves.includes(c));
  if (faltan.length > 0) {
    throw new Error(`Plantilla de Excel inválida -> faltan columnas: ${faltan.join(", ")}`);
  }
  return plantilla;
}

export function cargarPlantillaEjemplo(): PlantillaExcel {
  const raw = JSON.parse(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), "datos", "plantilla-excel.ejemplo.json"), "utf8"),
  ) as unknown;
  return parsearPlantilla(raw);
}

export function filaVacia(): FilaExcel {
  return {
    apellido: "",
    nombre: "",
    tipdoc: "",
    documento: "",
    sexo: "",
    nacimiento: "",
    estadocivil: "",
    fecha_ingreso: "",
    fecha_salida: "",
    tipo_hab: "",
    observaciones: "",
  };
}

export function filaImportarEnBlanco(fila: FilaExcel): boolean {
  return Object.values(fila).every((v) => v.trim() === "");
}
