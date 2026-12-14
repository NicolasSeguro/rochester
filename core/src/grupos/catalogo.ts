import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

/**
 * Alcance de esta fase: una sola razón social, la que pidió el cliente.
 * Los otros catálogos se importan y quedan en disco, deshabilitados.
 */
export const EMPRESA_GRUPOS_ACTIVA = "concept";
export const RAZON_SOCIAL_GRUPOS_ACTIVA = "E BALONGA SACIFI";

export function empresaGruposActiva(slug: string | null | undefined): boolean {
  return (slug ?? EMPRESA_GRUPOS_ACTIVA) === EMPRESA_GRUPOS_ACTIVA;
}

/**
 * Catálogo real de un hotel, generado desde los CSV de CQR.
 * La tarifa free no es 001 (ese código no está en ninguna base): es la COMPLIMENTARY
 * del hotel (COM2 o COM), configurable, y tiene que existir en sus tarifas tipo F.
 */
export const CLASES_TARIFA = ["complimentary", "house_use", "canje", "otra"] as const;
export type ClaseTarifa = (typeof CLASES_TARIFA)[number];

const tipoCqr = z.object({
  tiphab: z.string().min(1),
  codnom: z.string().min(1),
  descripcion: z.string().min(1),
  canpax: z.number().int().nonnegative(),
  limpax: z.number().int().nonnegative(),
  cama1p: z.number().int().nonnegative(),
  cama2p: z.number().int().nonnegative(),
});

const esquema = z.object({
  provisorio: z.boolean(),
  aviso: z.string().min(1),
  base: z.string().min(1),
  empresaSlug: z.string().min(1),
  hotel: z.string().min(1),
  codigoHotel: z.string().min(1).nullable(),
  codigoHotelConfirmado: z.boolean(),
  notaHotel: z.string().min(1).nullable(),
  tarifaFree: z.string().min(1),
  notaTarifaFree: z.string().min(1),
  tiposHabitacion: z.array(tipoCqr).min(1),
  categorias: z.array(z.object({
    codigo: z.string().min(1),
    descripcion: z.string().min(1),
  })).min(1),
  tarifas: z.array(z.object({
    codigo: z.string().min(1),
    descripcion: z.string().min(1),
    tiptar: z.string().min(1),
    clase: z.enum(CLASES_TARIFA),
    free: z.boolean(),
  })).min(1),
});

export type TipoCqr = z.infer<typeof tipoCqr>;
export type CategoriaCqr = Catalogo["categorias"][number];
export type TarifaCqr = Catalogo["tarifas"][number];
export type Catalogo = z.infer<typeof esquema>;

export function parsearCatalogo(raw: unknown): Catalogo {
  const parsed = esquema.safeParse(raw);
  if (!parsed.success) {
    const detalle = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Catálogo de grupos inválido -> ${detalle}`);
  }
  const catalogo = parsed.data;
  const tiphabs = catalogo.tiposHabitacion.map((t) => t.tiphab);
  if (new Set(tiphabs).size !== tiphabs.length) throw new Error(`Catálogo ${catalogo.base}: TIPHAB repetido`);
  const cathabs = catalogo.categorias.map((c) => c.codigo);
  if (new Set(cathabs).size !== cathabs.length) throw new Error(`Catálogo ${catalogo.base}: CATHAB repetido`);
  const tarifas = catalogo.tarifas.map((t) => t.codigo);
  if (new Set(tarifas).size !== tarifas.length) throw new Error(`Catálogo ${catalogo.base}: CODTAR repetido`);
  if (catalogo.tiposHabitacion.some((t) => esCodigoFicticio(t.tiphab) || esCodigoFicticio(t.codnom))) {
    throw new Error(`Catálogo ${catalogo.base}: quedó un tipo ficticio (FIC o 99)`);
  }
  const free = catalogo.tarifas.find((t) => t.codigo === catalogo.tarifaFree);
  if (!free) {
    throw new Error(`Catálogo ${catalogo.base}: la tarifa free ${catalogo.tarifaFree} no existe en HTMTAR`);
  }
  if (!free.free || free.tiptar !== "F") {
    throw new Error(`Catálogo ${catalogo.base}: ${catalogo.tarifaFree} no es una tarifa tipo F`);
  }
  if (catalogo.tarifas.some((t) => t.codigo === "001")) {
    throw new Error(`Catálogo ${catalogo.base}: apareció el código 001, que no está en las bases leídas`);
  }
  return catalogo;
}

export function cargarCatalogo(empresaSlug: string): Catalogo {
  const raw = JSON.parse(readFileSync(rutaCatalogo(empresaSlug), "utf8")) as unknown;
  const catalogo = parsearCatalogo(raw);
  if (catalogo.empresaSlug !== empresaSlug) {
    throw new Error(`El archivo de ${empresaSlug} dice empresa ${catalogo.empresaSlug}`);
  }
  return catalogo;
}

/** El caso de la demo es RH Concept. */
export function cargarCatalogoConcept(): Catalogo {
  return cargarCatalogo("concept");
}

export function tipoCqrPorCodigo(catalogo: Catalogo, tiphab: string): TipoCqr | undefined {
  return catalogo.tiposHabitacion.find((t) => t.tiphab === tiphab);
}

export function tarifaPorCodigo(catalogo: Catalogo, codigo: string): TarifaCqr | undefined {
  return catalogo.tarifas.find((t) => t.codigo === codigo);
}

export function codigosTarifaFree(catalogo: Catalogo): Set<string> {
  return new Set(catalogo.tarifas.filter((t) => t.free).map((t) => t.codigo));
}

function esCodigoFicticio(codigo: string): boolean {
  const c = codigo.trim().toUpperCase();
  return c === "FIC" || c === "99" || c === "FICT";
}

function rutaCatalogo(empresaSlug: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), "datos", "catalogos", `${empresaSlug}.json`);
}
