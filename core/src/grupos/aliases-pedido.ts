import { TIPOS_HABITACION, type TipoHabitacion } from "./tipos.js";

/**
 * Palabras del pedido del cliente. No salen de CQR: el hotel nombra los tipos distinto
 * (TIPHAB / DESCRP). El mapeo a esos códigos está en mapear-tipos.ts.
 */
export const ALIAS_PEDIDO: Record<TipoHabitacion, readonly string[]> = {
  sim: ["sim", "single", "singles", "sgl"],
  matrimonial: ["matrimoniales", "matrimonial", "mat"],
  twin: ["twins", "twin"],
  triple: ["triples", "triple", "tpl"],
};

export function aliasesOrdenados(): { alias: string; tipo: TipoHabitacion }[] {
  return TIPOS_HABITACION.flatMap((tipo) => ALIAS_PEDIDO[tipo].map((alias) => ({ alias, tipo })))
    .sort((a, b) => b.alias.length - a.alias.length);
}

export function tipoPorAlias(alias: string): TipoHabitacion | null {
  const clave = alias.trim().toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  for (const tipo of TIPOS_HABITACION) {
    if (tipo === clave || ALIAS_PEDIDO[tipo].some((a) => a === clave)) return tipo;
  }
  return null;
}
