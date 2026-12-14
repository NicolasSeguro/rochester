import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EMPRESAS } from "../config/empresas.js";
import { EMPRESA_GRUPOS_ACTIVA, parsearCatalogo, type Catalogo, type CategoriaCqr, type ClaseTarifa, type TarifaCqr, type TipoCqr } from "./catalogo.js";

/**
 * De qué base de CQR sale cada razón social. `codigoHotel` es el RM_HOTELCODE de HTTSW1.
 * rochecan no trae ese código: se muestra como Lobos a confirmar, no como un hecho.
 * Este archivo no guarda hosts, IPs ni credenciales.
 */
export const FUENTES_CATALOGO = [
  { base: "rochecon", empresaSlug: "concept", hotel: "RH Concept", codigoHotel: "CONCEP", codigoHotelConfirmado: true, notaHotel: null, activo: true },
  { base: "rochebar", empresaSlug: "bariloche", hotel: "Rochester Bariloche", codigoHotel: "BARILO", codigoHotelConfirmado: true, notaHotel: null, activo: false },
  { base: "rochecla", empresaSlug: "classic", hotel: "RH Classic", codigoHotel: "CLASSIC", codigoHotelConfirmado: true, notaHotel: null, activo: false },
  { base: "rochefte", empresaSlug: "calafate", hotel: "Rochester Calafate", codigoHotel: "CALAFATE", codigoHotelConfirmado: true, notaHotel: null, activo: false },
  {
    base: "rochecan",
    empresaSlug: "lobos",
    hotel: "Rochester Lobos",
    codigoHotel: null,
    codigoHotelConfirmado: false,
    notaHotel: "La base rochecan no tiene RM_HOTELCODE. Por descarte sería Rochester Lobos. No está en el alcance de esta fase.",
    activo: false,
  },
] as const;

export type FuenteCatalogo = (typeof FUENTES_CATALOGO)[number];

const NOTA_FREE = "El código 001 no existe en esta base. También pueden existir HOUSE USE y TARIFA CANJE. El hotel tiene que confirmar cuál usan para grupos.";

/** Arma el catálogo de una base a partir de los CSV de HTTTHA, HTTHCA y HTMTAR. */
export function construirCatalogo(dirBase: string, fuente: FuenteCatalogo): Catalogo {
  const tipos = leerTipos(join(dirBase, "HTTTHA.csv")).filter((t) => !esFicticio(t.tiphab, t.descripcion, t.codnom));
  const categorias = leerCategorias(join(dirBase, "HTTHCA.csv")).filter((c) => !esFicticio(c.codigo, c.descripcion, c.codigo));
  const tarifas = leerTarifas(join(dirBase, "HTMTAR.csv"));
  const complimentary = tarifas.filter((t) => t.clase === "complimentary");
  if (complimentary.length !== 1) {
    throw new Error(`Catálogo ${fuente.base}: se esperaba una tarifa COMPLIMENTARY y hay ${complimentary.length}.`);
  }
  const propuesta = complimentary[0]!;
  const otrasFree = tarifas.filter((t) => t.free && t.clase !== "complimentary").map((t) => `${t.codigo} ${t.descripcion}`);
  const notaTarifaFree = `Propuesta de tarifa free: ${propuesta.codigo} ${propuesta.descripcion}. ${NOTA_FREE}${otrasFree.length > 0 ? ` Otras tipo F: ${otrasFree.join("; ")}.` : ""}`;
  const catalogo = parsearCatalogo({
    provisorio: false,
    aviso: `Catálogo leído de la base ${fuente.base} (HTTTHA, HTTHCA, HTMTAR). ${NOTA_FREE}`,
    base: fuente.base,
    empresaSlug: fuente.empresaSlug,
    hotel: fuente.hotel,
    codigoHotel: fuente.codigoHotel,
    codigoHotelConfirmado: fuente.codigoHotelConfirmado,
    notaHotel: fuente.notaHotel,
    tarifaFree: propuesta.codigo,
    notaTarifaFree,
    tiposHabitacion: tipos,
    categorias,
    tarifas,
  });
  const empresa = EMPRESAS.find((e) => e.slug === catalogo.empresaSlug);
  if (!empresa || empresa.nombre !== catalogo.hotel) {
    throw new Error(`Catálogo ${fuente.base}: el hotel no coincide con config/empresas.ts.`);
  }
  return catalogo;
}

export function construirCatalogos(raiz: string): Catalogo[] {
  const bases = new Set(readdirSync(raiz));
  return FUENTES_CATALOGO.map((fuente) => {
    if (!bases.has(fuente.base)) throw new Error(`Falta la carpeta de catálogos ${fuente.base}.`);
    return construirCatalogo(join(raiz, fuente.base), fuente);
  });
}

export function esFicticio(codigo: string, descripcion: string, codnom: string): boolean {
  const c = codigo.trim().toUpperCase();
  const texto = `${descripcion} ${codnom}`.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  return c === "FIC" || c === "99" || c === "FICT" || texto.includes("fictici");
}

function leerTipos(ruta: string): TipoCqr[] {
  return filas(ruta).map((f) => ({
    tiphab: req(f, "TIPHAB"),
    codnom: f.CODNOM?.trim() || req(f, "TIPHAB"),
    descripcion: f.DESCRP?.trim() || req(f, "TIPHAB"),
    canpax: entero(f.CANPAX),
    limpax: entero(f.LIMPAX),
    cama1p: entero(f.CAMA1P),
    cama2p: entero(f.CAMA2P),
  })).sort((a, b) => a.tiphab.localeCompare(b.tiphab));
}

function leerCategorias(ruta: string): CategoriaCqr[] {
  return filas(ruta).map((f) => ({
    codigo: req(f, "CATHAB"),
    descripcion: f.DESCRP?.trim() || req(f, "CATHAB"),
  })).sort((a, b) => a.codigo.localeCompare(b.codigo));
}

function leerTarifas(ruta: string): TarifaCqr[] {
  return filas(ruta).map((f) => {
    const codigo = req(f, "CODTAR");
    const descripcion = f.DESCRP?.trim() || codigo;
    const tiptar = (f.TIPTAR ?? "").trim().toUpperCase();
    const clase = claseTarifa(codigo, descripcion, tiptar);
    return { codigo, descripcion, tiptar, clase, free: tiptar === "F" };
  }).sort((a, b) => a.codigo.localeCompare(b.codigo));
}

export function claseTarifa(codigo: string, descripcion: string, tiptar: string): ClaseTarifa {
  if (tiptar !== "F") return "otra";
  const d = descripcion.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (d.includes("complimentary")) return "complimentary";
  if (d.includes("house use") || codigo.toUpperCase() === "HU") return "house_use";
  if (d.includes("canje") || codigo.toUpperCase() === "CAN1") return "canje";
  return "otra";
}

function filas(ruta: string): Record<string, string>[] {
  const texto = readFileSync(ruta, "utf8").replace(/^\uFEFF/, "");
  const lineas = texto.split(/\r?\n/).filter((l) => l.trim() !== "");
  const encabezado = (lineas.shift() ?? "").split(",");
  return lineas.map((linea) => {
    const celdas = linea.split(",");
    const fila: Record<string, string> = {};
    encabezado.forEach((col, i) => {
      fila[col.trim()] = celdas[i] ?? "";
    });
    return fila;
  });
}

function req(fila: Record<string, string>, col: string): string {
  const v = fila[col]?.trim();
  if (!v) throw new Error(`Falta ${col} en una fila del catálogo.`);
  return v;
}

function entero(valor: string | undefined): number {
  const n = Number.parseInt((valor ?? "").trim(), 10);
  return Number.isFinite(n) ? n : 0;
}
