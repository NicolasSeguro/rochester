import { EMPRESAS } from "../config/empresas.js";
import { normalizarAlias, tipoPorAlias, type Catalogo } from "./catalogo.js";
import { esFechaIso } from "./deadlines.js";
import {
  TIPOS_HABITACION,
  type Faltante,
  type LineaSolicitud,
  type PropuestaLectura,
  type SolicitudCerrada,
  type TipoHabitacion,
} from "./tipos.js";

/**
 * Lee solo lo que está escrito con una forma explícita (cantidades, etiquetas, fechas ISO).
 * Una fecha en prosa ("10 de abril") no se convierte: queda como pregunta para una persona.
 */
export function interpretarTexto(texto: string, catalogo: Catalogo): PropuestaLectura {
  return {
    origen: "texto",
    cliente: valorEtiquetado(texto, ["cliente", "grupo"]),
    empresaSlug: empresaDesdeEtiqueta(texto),
    referencia: valorEtiquetado(texto, ["referencia", "ref"]),
    fechaEntrada: fechaEtiquetada(texto, ["entrada", "check in", "checkin", "in"]),
    fechaSalida: fechaEtiquetada(texto, ["salida", "check out", "checkout", "out"]),
    plazos: {
      sena: fechaEtiquetada(texto, ["sena", "senia"]),
      saldo: fechaEtiquetada(texto, ["saldo"]),
      rooming: fechaEtiquetada(texto, ["rooming", "rooming list"]),
    },
    lineas: interpretarCantidades(texto, catalogo),
  };
}

export type AportesHumanos = {
  cliente: string | null;
  empresaSlug: string | null;
  referencia: string | null;
  fechaEntrada: string | null;
  fechaSalida: string | null;
  plazos: { sena: string | null; saldo: string | null; rooming: string | null };
};

/**
 * Decide la solicitud. Las cantidades salen SIEMPRE del texto (no de la IA).
 * Un dato de la IA se acepta solo si el mismo valor está escrito en el pedido.
 * Si texto, formulario y IA no coinciden, no se elige uno: se pregunta.
 */
export function decidirSolicitud(
  texto: string,
  desdeTexto: PropuestaLectura,
  desdeIa: PropuestaLectura | null,
  aportes: AportesHumanos,
): { solicitud: SolicitudCerrada; preguntas: Faltante[] } {
  const preguntas: Faltante[] = [];

  const lineas = desdeTexto.lineas;
  if (lineas.length === 0) {
    preguntas.push({
      campo: "cantidades",
      fila: null,
      pregunta: "No se encontraron cantidades de habitaciones en el pedido (por ejemplo \"2 sim, 20 twin —1 free—\"). ¿Cuántas de cada tipo son?",
    });
  } else if (desdeIa && desdeIa.lineas.length > 0 && !mismasLineas(lineas, desdeIa.lineas)) {
    preguntas.push({
      campo: "cantidades",
      fila: null,
      pregunta: `La lectura automática (${resumenLineas(desdeIa.lineas)}) no coincide con el texto (${resumenLineas(lineas)}). Se usan las cantidades escritas. ¿El texto se leyó bien?`,
    });
  }
  for (const linea of lineas) {
    if (linea.free > linea.cantidad) {
      preguntas.push({
        campo: "free",
        fila: null,
        pregunta: `En ${linea.tipo} hay ${linea.free} free y solo ${linea.cantidad} habitaciones. ¿Cuál de los dos números vale? No se aplica la tarifa 001 hasta aclararlo.`,
      });
    }
  }

  const cliente = elegirTexto(
    "cliente",
    "¿Cómo se llama el grupo o el cliente? No figura en el pedido.",
    texto,
    [aportes.cliente, desdeTexto.cliente, iaSiEstaEnElTexto(texto, desdeIa?.cliente ?? null)],
    preguntas,
  );
  const empresaSlug = elegirEmpresa(texto, desdeTexto.empresaSlug, desdeIa?.empresaSlug ?? null, aportes.empresaSlug, preguntas);
  const referencia = elegirTexto(
    "referencia",
    null,
    texto,
    [aportes.referencia, desdeTexto.referencia, iaSiEstaEnElTexto(texto, desdeIa?.referencia ?? null)],
    preguntas,
  );

  const fechaEntrada = elegirFecha("fecha_entrada", "¿Cuál es la fecha de entrada (YYYY-MM-DD)? No figura en el pedido.", texto, aportes.fechaEntrada, desdeTexto.fechaEntrada, desdeIa?.fechaEntrada ?? null, preguntas);
  const fechaSalida = elegirFecha("fecha_salida", "¿Cuál es la fecha de salida (YYYY-MM-DD)? No figura en el pedido.", texto, aportes.fechaSalida, desdeTexto.fechaSalida, desdeIa?.fechaSalida ?? null, preguntas);
  const sena = elegirFecha("plazo_sena", "¿Cuál es la fecha límite de la seña (YYYY-MM-DD)? No figura en el pedido.", texto, aportes.plazos.sena, desdeTexto.plazos.sena, desdeIa?.plazos.sena ?? null, preguntas);
  const saldo = elegirFecha("plazo_saldo", "¿Cuál es la fecha límite del saldo (YYYY-MM-DD)? No figura en el pedido.", texto, aportes.plazos.saldo, desdeTexto.plazos.saldo, desdeIa?.plazos.saldo ?? null, preguntas);
  const rooming = elegirFecha("plazo_rooming", "¿Cuál es la fecha límite del rooming (YYYY-MM-DD)? No figura en el pedido.", texto, aportes.plazos.rooming, desdeTexto.plazos.rooming, desdeIa?.plazos.rooming ?? null, preguntas);

  if (fechaEntrada && fechaSalida && fechaSalida <= fechaEntrada) {
    preguntas.push({
      campo: "fechas_estadia",
      fila: null,
      pregunta: `La salida ${fechaSalida} no es posterior a la entrada ${fechaEntrada}. ¿Qué fechas son?`,
    });
  }

  return {
    solicitud: {
      cliente,
      empresaSlug,
      referencia,
      fechaEntrada,
      fechaSalida,
      plazos: { sena, saldo, rooming },
      lineas,
    },
    preguntas,
  };
}

export function interpretarCantidades(texto: string, catalogo: Catalogo): LineaSolicitud[] {
  const normalizado = normalizarAlias(texto).replace(/[—–]/g, "-");
  const aliases = catalogo.categorias
    .flatMap((c) => c.aliases.map((alias) => ({ alias, tipo: c.tipo })))
    .sort((a, b) => b.alias.length - a.alias.length);
  if (aliases.length === 0) return [];
  const alternados = aliases.map((a) => escaparRegex(a.alias)).join("|");
  const re = new RegExp(
    `(\\d+)\\s*(${alternados})\\b(?:\\s*-\\s*(\\d+)\\s*(?:free|gratis|cortesia)\\s*-|\\s*\\(\\s*(\\d+)\\s*(?:free|gratis|cortesia)\\s*\\)|\\s+(\\d+)\\s*(?:free|gratis|cortesia)\\b)?`,
    "gi",
  );
  const acumulado = new Map<TipoHabitacion, LineaSolicitud>();
  for (const m of normalizado.matchAll(re)) {
    const tipo = tipoPorAlias(catalogo, m[2] ?? "");
    if (!tipo) continue;
    const cantidad = Number(m[1]);
    const free = Number(m[3] ?? m[4] ?? m[5] ?? "0");
    if (!Number.isInteger(cantidad) || cantidad < 1) continue;
    if (!Number.isInteger(free) || free < 0) continue;
    const previa = acumulado.get(tipo) ?? { tipo, cantidad: 0, free: 0 };
    previa.cantidad += cantidad;
    previa.free += free;
    acumulado.set(tipo, previa);
  }
  return TIPOS_HABITACION.filter((t) => acumulado.has(t)).map((t) => acumulado.get(t)!);
}

export function mismasLineas(a: LineaSolicitud[], b: LineaSolicitud[]): boolean {
  return resumenLineas(a) === resumenLineas(b);
}

export function resumenLineas(lineas: LineaSolicitud[]): string {
  if (lineas.length === 0) return "sin cantidades";
  return lineas.map((l) => `${l.cantidad} ${l.tipo}${l.free ? ` (${l.free} free)` : ""}`).join(", ");
}

function elegirFecha(
  campo: string,
  preguntaSiFalta: string,
  texto: string,
  explicita: string | null,
  enTexto: string | null,
  deIa: string | null,
  preguntas: Faltante[],
): string | null {
  const deIaAceptada = deIa && texto.includes(deIa) ? deIa : null;
  return elegirUnico(campo, preguntaSiFalta, [explicita, enTexto, deIaAceptada], esFechaIso, preguntas);
}

function elegirTexto(
  campo: string,
  preguntaSiFalta: string | null,
  texto: string,
  candidatos: Array<string | null>,
  preguntas: Faltante[],
): string | null {
  const validos = candidatos
    .map((c) => c?.trim() || null)
    .filter((c): c is string => !!c && c.length <= 160 && textoIncluyeOAporte(texto, c, candidatos[0] ?? null));
  return cerrarEleccion(campo, preguntaSiFalta, validos, preguntas);
}

/**
 * El primer candidato es el aporte humano (formulario / CLI): vale aunque no esté en el mail.
 * El resto tiene que aparecer escrito en el pedido, para no aceptar un nombre inventado.
 */
function textoIncluyeOAporte(texto: string, valor: string, aporte: string | null): boolean {
  if (aporte && valor === aporte.trim()) return true;
  return texto.toLowerCase().includes(valor.toLowerCase());
}

function iaSiEstaEnElTexto(texto: string, valor: string | null): string | null {
  if (!valor?.trim()) return null;
  return texto.toLowerCase().includes(valor.trim().toLowerCase()) ? valor.trim() : null;
}

function elegirUnico(
  campo: string,
  preguntaSiFalta: string,
  candidatos: Array<string | null>,
  aceptar: (v: string) => boolean,
  preguntas: Faltante[],
): string | null {
  const validos = candidatos.filter((c): c is string => !!c && aceptar(c));
  return cerrarEleccion(campo, preguntaSiFalta, validos, preguntas);
}

function cerrarEleccion(campo: string, preguntaSiFalta: string | null, validos: string[], preguntas: Faltante[]): string | null {
  const unicos = [...new Set(validos)];
  if (unicos.length === 1) return unicos[0]!;
  if (unicos.length > 1) {
    preguntas.push({
      campo,
      fila: null,
      pregunta: `Hay más de un valor para ${campo.replaceAll("_", " ")} (${unicos.join(" y ")}). ¿Cuál vale?`,
    });
    return null;
  }
  if (preguntaSiFalta) preguntas.push({ campo, fila: null, pregunta: preguntaSiFalta });
  return null;
}

function elegirEmpresa(
  texto: string,
  enTexto: string | null,
  deIa: string | null,
  explicita: string | null,
  preguntas: Faltante[],
): string | null {
  const explicitaOk = slugEmpresa(explicita);
  const textoOk = enTexto;
  const iaOk = deIa && empresaMencionada(texto, deIa) ? slugEmpresa(deIa) : null;
  const unicos = [...new Set([explicitaOk, textoOk, iaOk].filter((s): s is string => !!s))];
  if (unicos.length === 1) return unicos[0]!;
  if (unicos.length > 1) {
    preguntas.push({
      campo: "empresa",
      fila: null,
      pregunta: `La empresa no cierra (${unicos.join(" y ")}). ¿A cuál de las razones sociales va el grupo?`,
    });
    return null;
  }
  preguntas.push({
    campo: "empresa",
    fila: null,
    pregunta: "¿A cuál de las razones sociales va el grupo (classic, calafate, bariloche, lobos o concept)? No figura en el pedido.",
  });
  return null;
}

function empresaDesdeEtiqueta(texto: string): string | null {
  return slugEmpresa(valorEtiquetado(texto, ["empresa", "hotel"]));
}

export function slugEmpresa(valor: string | null | undefined): string | null {
  if (!valor?.trim()) return null;
  const clave = normalizarAlias(valor);
  const porSlug = EMPRESAS.find((e) => e.slug === clave);
  if (porSlug) return porSlug.slug;
  const porNombre = EMPRESAS.find((e) => normalizarAlias(e.nombre) === clave);
  return porNombre?.slug ?? null;
}

function empresaMencionada(texto: string, slugONombre: string): boolean {
  const slug = slugEmpresa(slugONombre);
  if (!slug) return false;
  const empresa = EMPRESAS.find((e) => e.slug === slug);
  if (!empresa) return false;
  const t = normalizarAlias(texto);
  return t.includes(slug) || t.includes(normalizarAlias(empresa.nombre));
}

function valorEtiquetado(texto: string, etiquetas: string[]): string | null {
  for (const linea of texto.split(/\n/)) {
    const m = /^([^:=]{1,40})\s*[:=]\s*(.+)$/.exec(linea.trim());
    if (!m) continue;
    const et = normalizarAlias(m[1] ?? "");
    if (etiquetas.some((o) => et === o || et.endsWith(` ${o}`))) {
      const valor = (m[2] ?? "").trim();
      return valor.length > 0 ? valor : null;
    }
  }
  return null;
}

function fechaEtiquetada(texto: string, etiquetas: string[]): string | null {
  const valor = valorEtiquetado(texto, etiquetas);
  if (!valor) return null;
  const fechas = valor.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
  if (fechas.length !== 1) return null;
  return esFechaIso(fechas[0]!) ? fechas[0]! : null;
}

function escaparRegex(valor: string): string {
  return valor.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
