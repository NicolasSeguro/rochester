import type { Catalogo, TipoCqr } from "./catalogo.js";
import type { Faltante, LineaSolicitud, TipoHabitacion } from "./tipos.js";

export type EstadoMapeo = "unico" | "ambiguo" | "sin_candidato";

export type MapeoTipo = {
  tipo: TipoHabitacion;
  estado: EstadoMapeo;
  elegido: TipoCqr | null;
  candidatos: TipoCqr[];
  pregunta: Faltante;
};

/**
 * Pasa sim / matrimonial / twin / triple al TIPHAB real del hotel.
 * Un solo candidato se propone. Cero o varios quedan para una persona: no se elige el primero.
 * CANPAX es la ocupación estándar, LIMPAX el máximo. Las camas solo suman un candidato
 * cuando el nombre no dice el tipo y el patrón es unívoco (no se mezclan 1P y 2P).
 */
export function mapearLineas(lineas: LineaSolicitud[], catalogo: Catalogo): MapeoTipo[] {
  return lineas.map((linea) => mapearUno(linea.tipo, catalogo));
}

export function mapearUno(tipo: TipoHabitacion, catalogo: Catalogo): MapeoTipo {
  const porNombre = catalogo.tiposHabitacion.filter((t) => coincideNombre(tipo, t));
  const porCamas = catalogo.tiposHabitacion.filter((t) => !coincideNombre(tipo, t) && senalCama(tipo, t));
  const porOcupacion = tipo === "sim"
    ? catalogo.tiposHabitacion.filter((t) => t.canpax === 1 && !porNombre.includes(t))
    : [];
  const candidatos = unicos([...porNombre, ...porCamas, ...porOcupacion]);
  const estado: EstadoMapeo = candidatos.length === 1 ? "unico" : candidatos.length === 0 ? "sin_candidato" : "ambiguo";
  const elegido = estado === "unico" ? candidatos[0]! : null;
  return { tipo, estado, elegido, candidatos, pregunta: preguntaDe(tipo, estado, candidatos, catalogo.hotel) };
}

function preguntaDe(tipo: TipoHabitacion, estado: EstadoMapeo, candidatos: TipoCqr[], hotel: string): Faltante {
  if (estado === "unico") {
    const t = candidatos[0]!;
    return {
      campo: "mapeo_tipo",
      fila: null,
      pregunta: `${tipo} en ${hotel} queda como ${t.tiphab} ${t.descripcion} (CANPAX ${t.canpax}, LIMPAX ${t.limpax}).`,
    };
  }
  if (estado === "sin_candidato") {
    return {
      campo: "mapeo_tipo",
      fila: null,
      pregunta: `En ${hotel} no hay un TIPHAB para "${tipo}" según el nombre, CANPAX o las camas. ¿Qué tipo de HTTTHA corresponde? No se asigna uno parecido.`,
    };
  }
  const lista = candidatos.map((t) => `${t.tiphab} ${t.descripcion} (CANPAX ${t.canpax}, LIMPAX ${t.limpax}${camas(t)})`).join("; ");
  return {
    campo: "mapeo_tipo",
    fila: null,
    pregunta: `"${tipo}" en ${hotel} coincide con más de un tipo: ${lista}. ¿Cuál va al bloqueo? No se elige solo.`,
  };
}

function coincideNombre(tipo: TipoHabitacion, t: TipoCqr): boolean {
  const desc = normalizar(t.descripcion);
  const cod = normalizar(t.codnom);
  if (tipo === "sim") return palabra(desc, "single") || palabra(desc, "sgl") || palabra(cod, "sgl");
  if (tipo === "matrimonial") {
    return palabra(desc, "matrimonial") || palabra(desc, "matrionial") || palabra(desc, "mat") || palabra(cod, "mat");
  }
  if (tipo === "twin") return palabra(desc, "twin") || palabra(cod, "twin");
  return palabra(desc, "triple") || palabra(cod, "triple");
}

/** Cama doble sola → matrimonial. Dos o más camas simples y ninguna doble → twin. El resto no se clasifica. */
function senalCama(tipo: TipoHabitacion, t: TipoCqr): boolean {
  if (tipo === "matrimonial") return t.cama2p >= 1 && t.cama1p === 0 && t.canpax >= 2;
  if (tipo === "twin") return t.cama1p >= 2 && t.cama2p === 0 && t.canpax >= 2;
  return false;
}

function palabra(texto: string, buscada: string): boolean {
  return new RegExp(`(?:^|[^a-z])${buscada}(?:[^a-z]|$)`).test(texto);
}

function normalizar(valor: string): string {
  return valor.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
}

function camas(t: TipoCqr): string {
  if (t.cama1p === 0 && t.cama2p === 0) return "";
  return `, camas 1P ${t.cama1p} / 2P ${t.cama2p}`;
}

function unicos(tipos: TipoCqr[]): TipoCqr[] {
  const vistos = new Set<string>();
  return tipos.filter((t) => {
    if (vistos.has(t.tiphab)) return false;
    vistos.add(t.tiphab);
    return true;
  });
}
