import { asignar } from "./asignar.js";
import { filasBloqueo } from "./bloqueo-htrbcd.js";
import { cargarCatalogoConcept, empresaGruposActiva, type Catalogo } from "./catalogo.js";
import { armarFicha } from "./ficha-bloqueo.js";
import { aplicarRevision, filasDesdePropuesta } from "./exportar-excel.js";
import { decidirSolicitud, interpretarTexto, type AportesHumanos } from "./interpretar-solicitud.js";
import { LecturaIaInvalidaError, proponerSolicitudConIa, type ClienteLecturaIa } from "./interpretar-ia.js";
import { leerRoomingCsv, leerRoomingXlsx, type LecturaRooming } from "./leer-rooming.js";
import { cargarPlantillaEjemplo, type PlantillaExcel } from "./plantilla-excel.js";
import type { Faltante, ResultadoConversion, RevisionHumana } from "./tipos.js";
import { validarGrupo } from "./validar.js";

const SIN_REVISION: RevisionHumana = { aprobada: false, revisor: null, en: null };

/**
 * Pipeline de Grupos. La lectura (texto y, si se inyecta, la IA) propone.
 * Validar decide. Sin aprobación humana `puedeExportar` queda en false.
 * El rooming no se manda a la IA: el cliente de IA solo recibe `texto`.
 */
export type EntradaConversion = {
  tenantId: string;
  texto: string;
  roomingCsv?: string | null;
  roomingXlsx?: Buffer | null;
  cliente?: string | null;
  empresaSlug?: string | null;
  referencia?: string | null;
  fechaEntrada?: string | null;
  fechaSalida?: string | null;
  plazos?: { sena?: string | null; saldo?: string | null; rooming?: string | null };
  ahora: Date;
  diasProximo?: number;
  catalogo?: Catalogo;
  /** Código de HTMTAR elegido por una persona. Vacío: no se inventa una tarifa paga. */
  tarifaPaga?: string | null;
  /** Si viene, tiene que ser tipo F del hotel. Si no, se usa la COMPLIMENTARY del catálogo. */
  tarifaFree?: string | null;
  plantilla?: PlantillaExcel;
  clienteIa?: ClienteLecturaIa | null;
  modeloIa?: string;
  revision?: RevisionHumana;
};

export async function convertirGrupo(entrada: EntradaConversion): Promise<ResultadoConversion> {
  const catalogo = entrada.catalogo ?? cargarCatalogoConcept();
  if (!empresaGruposActiva(catalogo.empresaSlug)) {
    throw new Error(`Grupos está habilitado solo para RH Concept. Llegó ${catalogo.empresaSlug}.`);
  }
  const plantilla = entrada.plantilla ?? cargarPlantillaEjemplo();
  const texto = entrada.texto ?? "";
  const preguntas: Faltante[] = [];

  const desdeTexto = interpretarTexto(texto);
  let desdeIa = null;
  if (entrada.clienteIa) {
    try {
      // Solo el pedido. El CSV/Excel de pasajeros no entra en esta llamada.
      desdeIa = await proponerSolicitudConIa(entrada.clienteIa, entrada.modeloIa ?? "claude-sonnet-5-5", texto);
    } catch (e) {
      if (e instanceof LecturaIaInvalidaError) {
        preguntas.push({
          campo: "lectura_ia",
          fila: null,
          pregunta: "No se pudo usar la lectura automática del pedido. Se usa solo lo que está escrito de forma explícita. Revisá las cantidades.",
        });
      } else throw e;
    }
  }

  const aportes: AportesHumanos = {
    cliente: vacio(entrada.cliente),
    empresaSlug: vacio(entrada.empresaSlug),
    referencia: vacio(entrada.referencia),
    fechaEntrada: vacio(entrada.fechaEntrada),
    fechaSalida: vacio(entrada.fechaSalida),
    plazos: {
      sena: vacio(entrada.plazos?.sena),
      saldo: vacio(entrada.plazos?.saldo),
      rooming: vacio(entrada.plazos?.rooming),
    },
  };
  const decidida = decidirSolicitud(texto, desdeTexto, desdeIa, aportes);
  preguntas.push(...decidida.preguntas);

  const lectura = await leerRooming(entrada, preguntas);
  preguntas.push(...lectura.preguntas);

  const asignacion = asignar(
    decidida.solicitud.lineas,
    lectura.pasajeros,
    catalogo,
    entrada.tarifaPaga ?? null,
    entrada.tarifaFree ?? null,
  );
  preguntas.push(...asignacion.preguntas);

  const bloqueo = filasBloqueo(decidida.solicitud, decidida.solicitud.lineas, asignacion.mapeo, catalogo);
  const ficha = armarFicha({
    tenantId: entrada.tenantId,
    solicitud: decidida.solicitud,
    ahora: entrada.ahora,
    ...(entrada.diasProximo !== undefined ? { diasProximo: entrada.diasProximo } : {}),
  });
  const filas = filasDesdePropuesta(ficha, asignacion.propuesta, catalogo);
  const controles = validarGrupo({
    ficha,
    lineas: decidida.solicitud.lineas,
    pasajeros: lectura.pasajeros,
    habitaciones: asignacion.propuesta.habitaciones,
    sinHabitacion: asignacion.propuesta.sinHabitacion,
    filasExcel: filas,
    catalogo,
    plantillaProvisoria: plantilla.provisorio,
    erroresRooming: lectura.errores,
  });

  const borrador: ResultadoConversion = {
    solicitud: decidida.solicitud,
    ficha,
    pasajeros: lectura.pasajeros,
    propuesta: asignacion.propuesta,
    controles,
    preguntas: dedupe(preguntas),
    revision: SIN_REVISION,
    puedeExportar: false,
    catalogoProvisorio: catalogo.provisorio,
    plantillaProvisoria: plantilla.provisorio,
    mapeo: asignacion.mapeo,
    bloqueo,
  };
  return aplicarRevision(borrador, entrada.revision ?? SIN_REVISION);
}

async function leerRooming(entrada: EntradaConversion, preguntas: Faltante[]): Promise<LecturaRooming> {
  const hayCsv = !!entrada.roomingCsv?.trim();
  const hayXlsx = !!entrada.roomingXlsx && entrada.roomingXlsx.length > 0;
  if (hayCsv && hayXlsx) {
    preguntas.push({
      campo: "rooming",
      fila: null,
      pregunta: "Llegaron un CSV y un Excel juntos. ¿Cuál es el rooming que vale?",
    });
    return { pasajeros: [], preguntas: [], errores: ["Llegaron dos rooming a la vez."] };
  }
  if (hayXlsx) return leerRoomingXlsx(entrada.roomingXlsx!);
  if (hayCsv) return leerRoomingCsv(entrada.roomingCsv!);
  preguntas.push({
    campo: "rooming",
    fila: null,
    pregunta: "Falta el rooming list. ¿Dónde están los pasajeros?",
  });
  return { pasajeros: [], preguntas: [], errores: [] };
}

function vacio(valor: string | null | undefined): string | null {
  const t = valor?.trim();
  return t ? t : null;
}

function dedupe(lista: Faltante[]): Faltante[] {
  const vistos = new Set<string>();
  const out: Faltante[] = [];
  for (const p of lista) {
    const clave = `${p.campo}|${p.fila ?? ""}|${p.pregunta}`;
    if (vistos.has(clave)) continue;
    vistos.add(clave);
    out.push(p);
  }
  return out;
}
