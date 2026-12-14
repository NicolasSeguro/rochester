import { codigosTarifaFree, tarifaPorCodigo, tipoCqrPorCodigo, type Catalogo } from "./catalogo.js";
import type { ControlGrupo, FichaBloqueo, HabitacionAsignada, LineaSolicitud, Pasajero } from "./tipos.js";
import type { FilaExcel } from "./plantilla-excel.js";
import { TIPOS_HABITACION } from "./tipos.js";

export type EntradaValidacion = {
  ficha: Pick<FichaBloqueo, "fechaEntrada" | "fechaSalida">;
  lineas: LineaSolicitud[];
  pasajeros: Pasajero[];
  habitaciones: HabitacionAsignada[];
  sinHabitacion: Pasajero[];
  filasExcel: FilaExcel[];
  catalogo: Catalogo;
  plantillaProvisoria: boolean;
  erroresRooming: string[];
};

/**
 * Checklist determinístico. Un fail bloquea el Excel. Un warn (catálogo de ejemplo,
 * ocupación parcial) no. Esta función no modifica la ficha ni cancela un plazo vencido.
 */
export function validarGrupo(entrada: EntradaValidacion): ControlGrupo[] {
  const controles: ControlGrupo[] = [];
  const push = (nombre: string, resultado: ControlGrupo["resultado"], detalle: string) => {
    controles.push({ nombre, resultado, detalle });
  };

  if (entrada.erroresRooming.length > 0) {
    push("rooming_legible", "fail", entrada.erroresRooming.join(" "));
  } else {
    push("rooming_legible", "ok", "El rooming se pudo leer.");
  }

  if (entrada.pasajeros.length === 0) {
    push("rooming", "fail", "El rooming no tiene pasajeros. No se arma un Excel vacío.");
  } else {
    push("rooming", "ok", `El rooming trae ${entrada.pasajeros.length} pasajeros.`);
  }

  const nExcel = entrada.filasExcel.length;
  const nRoom = entrada.pasajeros.length;
  if (nExcel > nRoom) {
    push(
      "total_excel",
      "fail",
      `El Excel tiene ${nExcel} filas y el rooming ${nRoom} pasajeros (de más). No se exporta: la diferencia la resuelve una persona, el sistema no cancela a nadie.`,
    );
  } else if (nExcel < nRoom) {
    push(
      "total_excel",
      "fail",
      `El Excel tiene ${nExcel} filas y el rooming ${nRoom} pasajeros (de menos). No se exporta: la diferencia la resuelve una persona, el sistema no incorpora a nadie.`,
    );
  } else {
    push("total_excel", "ok", `El Excel tiene ${nExcel} filas, igual que el rooming.`);
  }

  push("total_habitaciones", ...totalHabitaciones(entrada.lineas, entrada.habitaciones));
  push("pasajero_sin_habitacion", ...sinHabitacion(entrada));
  push("habitacion_vacia", ...habitacionVacia(entrada.habitaciones));
  push("ocupacion", ...ocupacion(entrada.habitaciones, entrada.catalogo));
  push("codigos_catalogo", ...codigos(entrada.habitaciones, entrada.catalogo));
  push("documentos", ...documentos(entrada.pasajeros));
  push("nombres", ...nombres(entrada.pasajeros));
  push("free_tarifa", ...freeTarifa(entrada.habitaciones, entrada.filasExcel, entrada.catalogo));
  push("free_cantidad", ...freeCantidad(entrada.lineas, entrada.habitaciones));
  push("fechas_estadia", ...fechas(entrada.ficha));
  push("insumos_ejemplo", ...insumos(entrada.catalogo.provisorio, entrada.plantillaProvisoria));

  return controles;
}

function totalHabitaciones(lineas: LineaSolicitud[], habitaciones: HabitacionAsignada[]): [ControlGrupo["resultado"], string] {
  const diffs: string[] = [];
  for (const tipo of TIPOS_HABITACION) {
    const pedidas = lineas.find((l) => l.tipo === tipo)?.cantidad ?? 0;
    const hechas = habitaciones.filter((h) => h.tipo === tipo).length;
    if (pedidas === 0 && hechas === 0) continue;
    if (hechas > pedidas) diffs.push(`${tipo}: de más (${hechas} habitaciones contra ${pedidas} pedidas)`);
    else if (hechas < pedidas) diffs.push(`${tipo}: de menos (${hechas} habitaciones contra ${pedidas} pedidas)`);
  }
  if (diffs.length > 0) {
    return ["fail", `Las habitaciones no coinciden con el pedido. ${diffs.join("; ")}. No se ajusta solo.`];
  }
  return ["ok", "Hay una habitación por cada una pedida."];
}

function sinHabitacion(entrada: EntradaValidacion): [ControlGrupo["resultado"], string] {
  const enHabitacion = entrada.habitaciones.flatMap((h) => h.pasajeros);
  const ordenes = enHabitacion.map((p) => p.orden);
  const repetidos = ordenes.filter((o, i) => ordenes.indexOf(o) !== i);
  if (repetidos.length > 0) {
    return ["fail", `Hay pasajeros repetidos en la asignación (fila ${[...new Set(repetidos)].join(", ")}).`];
  }
  if (entrada.sinHabitacion.length > 0) {
    const filas = entrada.sinHabitacion.map((p) => p.orden).join(", ");
    return ["fail", `Hay ${entrada.sinHabitacion.length} pasajero(s) sin habitación (fila ${filas}).`];
  }
  const esperados = new Set(entrada.pasajeros.map((p) => p.orden));
  const asignados = new Set(ordenes);
  if (esperados.size !== asignados.size || [...esperados].some((o) => !asignados.has(o))) {
    return ["fail", "La asignación no cubre exactamente a los pasajeros del rooming."];
  }
  return ["ok", "Cada pasajero tiene una habitación."];
}

function habitacionVacia(habitaciones: HabitacionAsignada[]): [ControlGrupo["resultado"], string] {
  const vacias = habitaciones.filter((h) => h.pasajeros.length === 0);
  if (vacias.length > 0) {
    return ["fail", `Hay habitaciones sin pasajeros (${vacias.map((h) => h.habitacion).join(", ")}). No se exportan camas vacías inventadas.`];
  }
  return ["ok", "No hay habitaciones vacías."];
}

function ocupacion(habitaciones: HabitacionAsignada[], _catalogo: Catalogo): [ControlGrupo["resultado"], string] {
  const deMas: string[] = [];
  const deMenos: string[] = [];
  for (const h of habitaciones) {
    const estandar = h.canpax;
    const maximo = h.limpax > 0 ? h.limpax : h.canpax;
    if (estandar < 1) continue;
    if (h.pasajeros.length > maximo) deMas.push(`${h.habitacion} (${h.pasajeros.length} contra LIMPAX ${maximo})`);
    else if (h.pasajeros.length > estandar) deMenos.push(`${h.habitacion} (${h.pasajeros.length}, CANPAX ${estandar}, LIMPAX ${maximo})`);
    else if (h.pasajeros.length > 0 && h.pasajeros.length < estandar) deMenos.push(`${h.habitacion} (${h.pasajeros.length} de CANPAX ${estandar})`);
  }
  if (deMas.length > 0) {
    return ["fail", `Hay habitaciones por encima de LIMPAX: ${deMas.join(", ")}. No se parte la habitación sola.`];
  }
  if (deMenos.length > 0) {
    return ["warn", `La ocupación no coincide con CANPAX: ${deMenos.join(", ")}. No se inventan acompañantes.`];
  }
  return ["ok", "La ocupación respeta CANPAX y LIMPAX."];
}

function codigos(habitaciones: HabitacionAsignada[], catalogo: Catalogo): [ControlGrupo["resultado"], string] {
  const malos: string[] = [];
  for (const h of habitaciones) {
    if (!tipoCqrPorCodigo(catalogo, h.tiphab)) malos.push(`${h.habitacion}: TIPHAB "${h.tiphab || "vacío"}"`);
    if (!h.codigoTarifa || !tarifaPorCodigo(catalogo, h.codigoTarifa)) malos.push(`${h.habitacion}: tarifa "${h.codigoTarifa || "vacía"}"`);
  }
  if (malos.length > 0) return ["fail", `Hay códigos que no están en el catálogo de ${catalogo.hotel}: ${malos.join("; ")}.`];
  return ["ok", "TIPHAB y tarifas existen en el catálogo del hotel."];
}

function documentos(pasajeros: Pasajero[]): [ControlGrupo["resultado"], string] {
  const faltan = pasajeros.filter((p) => !p.numeroDocumento);
  if (faltan.length > 0) {
    return ["fail", `Falta el documento de ${faltan.length} pasajero(s). Queda como pregunta: no se inventa un número.`];
  }
  if (pasajeros.length === 0) return ["ok", "Sin pasajeros no hay documentos que revisar."];
  return ["ok", "Todos los pasajeros tienen documento."];
}

function nombres(pasajeros: Pasajero[]): [ControlGrupo["resultado"], string] {
  const faltan = pasajeros.filter((p) => !p.apellido || !p.nombre);
  if (faltan.length > 0) return ["fail", `Falta el nombre o el apellido de ${faltan.length} pasajero(s).`];
  return ["ok", "Todos los pasajeros tienen nombre y apellido."];
}

function freeTarifa(habitaciones: HabitacionAsignada[], filas: FilaExcel[], catalogo: Catalogo): [ControlGrupo["resultado"], string] {
  const codigo = catalogo.tarifaFree;
  const otrasFree = codigosTarifaFree(catalogo);
  const malos: string[] = [];
  for (const h of habitaciones) {
    if (h.free && h.codigoTarifa !== codigo) malos.push(`${h.habitacion} es free y no usa ${codigo}`);
    if (!h.free && otrasFree.has(h.codigoTarifa)) malos.push(`${h.habitacion} no es free y usa la tarifa tipo F ${h.codigoTarifa}`);
  }
  for (const [i, fila] of filas.entries()) {
    const esFree = fila.free === "si";
    if (esFree && fila.codigo_tarifa !== codigo) malos.push(`fila ${i + 2} del Excel es free y no usa ${codigo}`);
    if (!esFree && otrasFree.has(fila.codigo_tarifa)) malos.push(`fila ${i + 2} del Excel no es free y usa ${fila.codigo_tarifa}`);
  }
  if (malos.length > 0) return ["fail", `${malos.join("; ")}. La free de ${catalogo.hotel} es ${codigo}; el código 001 no está en el catálogo.`];
  const hayFree = habitaciones.some((h) => h.free);
  return ["ok", hayFree ? `La tarifa free usa ${codigo}. El hotel todavía tiene que confirmar si los grupos usan esa COMPLIMENTARY.` : "No hay habitaciones free."];
}

function freeCantidad(lineas: LineaSolicitud[], habitaciones: HabitacionAsignada[]): [ControlGrupo["resultado"], string] {
  const diffs: string[] = [];
  for (const linea of lineas) {
    const hechas = habitaciones.filter((h) => h.tipo === linea.tipo && h.free).length;
    if (hechas > linea.free) diffs.push(`${linea.tipo}: de más (${hechas} free contra ${linea.free})`);
    else if (hechas < linea.free) diffs.push(`${linea.tipo}: de menos (${hechas} free contra ${linea.free})`);
  }
  if (diffs.length > 0) return ["fail", `Las habitaciones free no coinciden con el pedido. ${diffs.join("; ")}. No se marca la tarifa free por descarte.`];
  return ["ok", "La cantidad de habitaciones free coincide con el pedido."];
}

function fechas(ficha: Pick<FichaBloqueo, "fechaEntrada" | "fechaSalida">): [ControlGrupo["resultado"], string] {
  if (ficha.fechaEntrada && ficha.fechaSalida && ficha.fechaSalida <= ficha.fechaEntrada) {
    return ["fail", `La salida ${ficha.fechaSalida} no es posterior a la entrada ${ficha.fechaEntrada}.`];
  }
  return ["ok", "Las fechas de estadía no se contradicen."];
}

function insumos(catalogoProvisorio: boolean, plantillaProvisoria: boolean): [ControlGrupo["resultado"], string] {
  if (plantillaProvisoria) {
    return ["warn", catalogoProvisorio
      ? "El catálogo y la plantilla de Excel siguen en ejemplo."
      : "Los tipos y las tarifas salen de CQR. La plantilla de Importar Pax a Reserva sigue siendo de ejemplo, y la tarifa free COMPLIMENTARY está propuesta hasta que el hotel la confirme."];
  }
  if (catalogoProvisorio) return ["warn", "El catálogo de habitaciones sigue en ejemplo."];
  return ["ok", "Catálogo y plantilla marcados como definitivos."];
}
