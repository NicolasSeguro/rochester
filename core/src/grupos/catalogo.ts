import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { TIPOS_HABITACION, type TipoHabitacion } from "./tipos.js";

/**
 * Código de la tarifa free. Regla de negocio confirmada (Dossier §4.4): no es un dato de ejemplo.
 * El resto del catálogo sí es reemplazable. Si el archivo real no trae 001 como tarifa free, se rechaza al cargar.
 */
export const CODIGO_TARIFA_FREE = "001";

const esquema = z.object({
  provisorio: z.boolean(),
  aviso: z.string().min(1),
  tarifaPorDefecto: z.string().min(1),
  categorias: z.array(z.object({
    tipo: z.enum(TIPOS_HABITACION),
    nombre: z.string().min(1),
    aliases: z.array(z.string().min(1)).min(1),
    plazas: z.number().int().positive(),
    codigoCategoria: z.string().min(1),
    ejemplo: z.boolean(),
  })).min(1),
  tarifas: z.array(z.object({
    codigo: z.string().min(1),
    nombre: z.string().min(1),
    free: z.boolean(),
    ejemplo: z.boolean(),
  })).min(1),
});

export type CategoriaCatalogo = z.infer<typeof esquema>["categorias"][number];
export type TarifaCatalogo = z.infer<typeof esquema>["tarifas"][number];
export type Catalogo = z.infer<typeof esquema>;

export function parsearCatalogo(raw: unknown): Catalogo {
  const parsed = esquema.safeParse(raw);
  if (!parsed.success) {
    const detalle = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Catálogo de grupos inválido -> ${detalle}`);
  }
  const catalogo = parsed.data;
  const tipos = new Set(catalogo.categorias.map((c) => c.tipo));
  if (tipos.size !== catalogo.categorias.length) {
    throw new Error("Catálogo de grupos inválido -> hay tipos de habitación repetidos");
  }
  const codigosCat = new Set(catalogo.categorias.map((c) => c.codigoCategoria));
  if (codigosCat.size !== catalogo.categorias.length) {
    throw new Error("Catálogo de grupos inválido -> hay códigos de categoría repetidos");
  }
  const codigosTar = new Set(catalogo.tarifas.map((t) => t.codigo));
  if (codigosTar.size !== catalogo.tarifas.length) {
    throw new Error("Catálogo de grupos inválido -> hay códigos de tarifa repetidos");
  }
  const free = catalogo.tarifas.filter((t) => t.free);
  if (free.length !== 1 || free[0]!.codigo !== CODIGO_TARIFA_FREE) {
    throw new Error(`Catálogo de grupos inválido -> la tarifa free tiene que ser exactamente el código ${CODIGO_TARIFA_FREE}`);
  }
  if (!catalogo.tarifas.some((t) => t.codigo === catalogo.tarifaPorDefecto && !t.free)) {
    throw new Error("Catálogo de grupos inválido -> tarifaPorDefecto no existe o es la tarifa free");
  }
  const aliasVistos = new Set<string>();
  for (const c of catalogo.categorias) {
    for (const alias of c.aliases) {
      const clave = normalizarAlias(alias);
      if (aliasVistos.has(clave)) throw new Error(`Catálogo de grupos inválido -> alias repetido "${alias}"`);
      aliasVistos.add(clave);
    }
  }
  return catalogo;
}

export function cargarCatalogoEjemplo(): Catalogo {
  const raw = JSON.parse(readFileSync(rutaDato("catalogo.ejemplo.json"), "utf8")) as unknown;
  return parsearCatalogo(raw);
}

export function normalizarAlias(valor: string): string {
  return valor
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

export function tipoPorAlias(catalogo: Catalogo, alias: string): TipoHabitacion | null {
  const clave = normalizarAlias(alias);
  const encontrada = catalogo.categorias.find(
    (c) => c.tipo === clave || c.aliases.some((a) => normalizarAlias(a) === clave),
  );
  return encontrada?.tipo ?? null;
}

export function categoriaDe(catalogo: Catalogo, tipo: TipoHabitacion): CategoriaCatalogo | undefined {
  return catalogo.categorias.find((c) => c.tipo === tipo);
}

export function tarifaFree(catalogo: Catalogo): TarifaCatalogo {
  const tarifa = catalogo.tarifas.find((t) => t.free && t.codigo === CODIGO_TARIFA_FREE);
  if (!tarifa) throw new Error(`Catálogo sin tarifa free ${CODIGO_TARIFA_FREE}`);
  return tarifa;
}

export function tarifaPorDefecto(catalogo: Catalogo): TarifaCatalogo | undefined {
  return catalogo.tarifas.find((t) => t.codigo === catalogo.tarifaPorDefecto);
}

export function codigoExiste(catalogo: Catalogo, codigo: string, clase: "categoria" | "tarifa"): boolean {
  if (clase === "categoria") return catalogo.categorias.some((c) => c.codigoCategoria === codigo);
  return catalogo.tarifas.some((t) => t.codigo === codigo);
}

function rutaDato(nombre: string): string {
  return join(dirname(fileURLToPath(import.meta.url)), "datos", nombre);
}
