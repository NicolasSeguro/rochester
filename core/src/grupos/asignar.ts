import { codigosTarifaFree, tarifaPorCodigo, type Catalogo, type TipoCqr } from "./catalogo.js";
import { mapearLineas, type MapeoTipo } from "./mapear-tipos.js";
import type { Faltante, HabitacionAsignada, LineaSolicitud, Pasajero, PropuestaAsignacion, TipoHabitacion } from "./tipos.js";

/**
 * Arma una PROPUESTA de habitaciones. No confirma nada: la revisión humana va después.
 * El TIPHAB sale del mapeo: si hay cero o varios candidatos, no se elige uno.
 * La free usa la COMPLIMENTARY del hotel. La tarifa paga solo entra si una persona la pasó.
 */
export function asignar(
  lineas: LineaSolicitud[],
  pasajeros: Pasajero[],
  catalogo: Catalogo,
  tarifaPaga: string | null = null,
  tarifaFreePedido: string | null = null,
): { propuesta: PropuestaAsignacion; preguntas: Faltante[]; mapeo: MapeoTipo[] } {
  const preguntas: Faltante[] = [];
  const usados = new Set<number>();
  const habitaciones: HabitacionAsignada[] = [];
  const tiposPedidos = new Set(lineas.map((l) => l.tipo));
  const mapeo = mapearLineas(lineas, catalogo);
  const hayPagas = lineas.some((l) => {
    const m = mapeo.find((x) => x.tipo === l.tipo);
    return m?.estado === "unico" && l.cantidad > l.free && l.free <= l.cantidad;
  });
  const tarifaPago = hayPagas ? resolverTarifaPaga(tarifaPaga, catalogo, preguntas) : "";
  const tarifaFree = resolverTarifaFree(tarifaFreePedido, catalogo, preguntas);

  for (const linea of lineas) {
    const m = mapeo.find((x) => x.tipo === linea.tipo);
    const tipoCqr = m?.estado === "unico" ? m.elegido : null;
    if (!tipoCqr || tipoCqr.canpax < 1) {
      if (m && m.estado !== "unico") preguntas.push(m.pregunta);
      else if (tipoCqr && tipoCqr.canpax < 1) {
        preguntas.push({
          campo: "mapeo_tipo",
          fila: null,
          pregunta: `${tipoCqr.tiphab} ${tipoCqr.descripcion} tiene CANPAX 0. No se reparte solo.`,
        });
      }
      continue;
    }
    const candidatos = pasajeros.filter((p) => p.tipoHabitacion === linea.tipo && !usados.has(p.orden));
    const incoherente = linea.free > linea.cantidad;
    const conEtiqueta = candidatos.filter((p) => p.habitacion);
    const sinEtiqueta = candidatos.filter((p) => !p.habitacion);

    if (conEtiqueta.length > 0 && sinEtiqueta.length > 0) {
      // Los que no traen número no se meten en un grupo ya etiquetado: quedan sin habitación y se pregunta.
      preguntas.push({
        campo: "habitacion",
        fila: null,
        pregunta: `Parte del rooming de ${linea.tipo} trae número de habitación y parte no. ¿Cómo se agrupan los que no tienen número?`,
      });
    }

    const hechas: HabitacionAsignada[] = [];
    if (conEtiqueta.length > 0) {
      const grupos = agrupar(conEtiqueta);
      let n = 1;
      for (const grupo of grupos.values()) {
        const marca = incoherente ? { free: false, pregunta: null } : marcaFree(grupo);
        if (marca.pregunta) preguntas.push({ campo: "free", fila: grupo[0]?.orden ?? null, pregunta: marca.pregunta });
        hechas.push(crear(linea.tipo, grupo[0]?.habitacion || etiqueta(linea.tipo, n), false, marca.free, grupo, tipoCqr, marca.free ? tarifaFree : tarifaPago));
        n++;
        for (const p of grupo) usados.add(p.orden);
      }
    } else {
      const pack = empaquetar(linea, candidatos, tipoCqr.canpax, incoherente, preguntas, tarifaFree);
      let n = 1;
      for (const grupo of pack) {
        hechas.push(crear(
          linea.tipo,
          etiqueta(linea.tipo, n),
          true,
          grupo.free,
          grupo.pasajeros,
          tipoCqr,
          grupo.free ? tarifaFree : tarifaPago,
        ));
        n++;
        for (const p of grupo.pasajeros) usados.add(p.orden);
      }
    }

    if (!incoherente && conEtiqueta.length > 0) {
      const freeHechas = hechas.filter((h) => h.free).length;
      if (freeHechas !== linea.free) {
        preguntas.push({
          campo: "free",
          fila: null,
          pregunta: freeHechas < linea.free
            ? `La cotización pide ${linea.free} habitación(es) free de ${linea.tipo} y el rooming marca ${freeHechas}. ¿A quiénes corresponde la tarifa ${tarifaFree}? No se elige por descarte.`
            : `El rooming marca ${freeHechas} habitación(es) free de ${linea.tipo} y la cotización pide ${linea.free}. ¿Cuáles corresponden?`,
        });
      }
    }
    habitaciones.push(...hechas);
  }

  const sinHabitacion: Pasajero[] = [];
  for (const p of pasajeros) {
    if (usados.has(p.orden)) continue;
    sinHabitacion.push(p);
    if (p.tipoHabitacion && !tiposPedidos.has(p.tipoHabitacion)) {
      preguntas.push({
        campo: "tipo_habitacion",
        fila: p.orden,
        pregunta: `La fila ${p.orden} es ${p.tipoHabitacion} y el pedido no pide ese tipo. ¿Sobró o falta en la cotización?`,
      });
    }
  }

  return { propuesta: { habitaciones, sinHabitacion }, preguntas: dedupe(preguntas), mapeo };
}

function resolverTarifaFree(codigo: string | null, catalogo: Catalogo, preguntas: Faltante[]): string {
  const pedido = codigo?.trim() || "";
  if (!pedido || pedido === catalogo.tarifaFree) return catalogo.tarifaFree;
  const tarifa = tarifaPorCodigo(catalogo, pedido);
  if (!tarifa?.free) {
    preguntas.push({
      campo: "tarifa_free",
      fila: null,
      pregunta: `"${pedido}" no es una tarifa tipo F de ${catalogo.hotel}. El default es ${catalogo.tarifaFree}. ¿Cuál usan para grupos?`,
    });
    return catalogo.tarifaFree;
  }
  return tarifa.codigo;
}

function resolverTarifaPaga(codigo: string | null, catalogo: Catalogo, preguntas: Faltante[]): string {
  const pedido = codigo?.trim() || "";
  if (!pedido) {
    preguntas.push({
      campo: "tarifa_paga",
      fila: null,
      pregunta: `¿Qué tarifa paga corresponde en ${catalogo.hotel}? No se elige una del listado comercial. La free propuesta es ${catalogo.tarifaFree}.`,
    });
    return "";
  }
  const tarifa = tarifaPorCodigo(catalogo, pedido);
  if (!tarifa || tarifa.free || codigosTarifaFree(catalogo).has(pedido)) {
    preguntas.push({
      campo: "tarifa_paga",
      fila: null,
      pregunta: `La tarifa paga "${pedido}" no está en ${catalogo.hotel} o es una tarifa free (tipo F). ¿Cuál corresponde?`,
    });
    return "";
  }
  return tarifa.codigo;
}

function empaquetar(
  linea: LineaSolicitud,
  pool: Pasajero[],
  plazas: number,
  incoherente: boolean,
  preguntas: Faltante[],
  tarifaFree: string,
): { free: boolean; pasajeros: Pasajero[] }[] {
  const ordenados = [...pool].sort((a, b) => a.orden - b.orden);
  const marcados = incoherente ? [] : ordenados.filter((p) => p.free === true);
  const resto = ordenados.filter((p) => incoherente || p.free !== true);
  const cuartos: { free: boolean; pasajeros: Pasajero[] }[] = [];
  const objetivoFree = incoherente ? 0 : linea.free;

  let i = 0;
  while (cuartos.filter((c) => c.free).length < objetivoFree && i + plazas <= marcados.length) {
    cuartos.push({ free: true, pasajeros: marcados.slice(i, i + plazas) });
    i += plazas;
  }
  const sobranteFree = marcados.slice(i);
  const freeArmadas = cuartos.filter((c) => c.free).length;
  if (freeArmadas < objetivoFree) {
    preguntas.push({
      campo: "free",
      fila: null,
      pregunta: `La cotización pide ${objetivoFree} habitación(es) free de ${linea.tipo} y el rooming no marca pasajeros suficientes para completarlas. ¿A quiénes corresponde la tarifa ${tarifaFree}? No se asigna por descarte.`,
    });
  }
  if (sobranteFree.length > 0) {
    preguntas.push({
      campo: "free",
      fila: sobranteFree[0]?.orden ?? null,
      pregunta: `Quedan ${sobranteFree.length} pasajero(s) marcados free en ${linea.tipo} que no completan una habitación pedida. No se les pone ${tarifaFree} ni se los pasa a tarifa paga.`,
    });
  }

  const pagas = linea.cantidad - freeArmadas;
  let j = 0;
  let armadas = 0;
  while (armadas < pagas && j < resto.length) {
    const grupo = resto.slice(j, j + plazas);
    j += grupo.length;
    cuartos.push({ free: false, pasajeros: grupo });
    armadas++;
  }
  return cuartos;
}

function marcaFree(grupo: Pasajero[]): { free: boolean; pregunta: string | null } {
  const etiquetaHab = grupo[0]?.habitacion ?? "sin número";
  const algunoFree = grupo.some((p) => p.free === true);
  const algunoNo = grupo.some((p) => p.free !== true);
  if (algunoFree && algunoNo) {
    return {
      free: false,
      pregunta: `La habitación ${etiquetaHab} mezcla pasajeros free y no free. No se aplica la tarifa free del hotel hasta que se aclare.`,
    };
  }
  if (grupo.length > 0 && grupo.every((p) => p.free === true)) return { free: true, pregunta: null };
  return { free: false, pregunta: null };
}

function crear(
  tipo: TipoHabitacion,
  habitacion: string,
  etiquetaPropuesta: boolean,
  free: boolean,
  pasajeros: Pasajero[],
  tipoCqr: TipoCqr,
  codigoTarifa: string,
): HabitacionAsignada {
  return {
    habitacion,
    tipo,
    tiphab: tipoCqr.tiphab,
    descripcionTipo: tipoCqr.descripcion,
    canpax: tipoCqr.canpax,
    limpax: tipoCqr.limpax,
    codigoCategoria: tipoCqr.tiphab,
    codigoTarifa,
    free,
    etiquetaPropuesta,
    pasajeros,
  };
}

function agrupar(pasajeros: Pasajero[]): Map<string, Pasajero[]> {
  const grupos = new Map<string, Pasajero[]>();
  for (const p of [...pasajeros].sort((a, b) => a.orden - b.orden)) {
    const clave = p.habitacion ?? "";
    const lista = grupos.get(clave) ?? [];
    lista.push(p);
    grupos.set(clave, lista);
  }
  return grupos;
}

function etiqueta(tipo: TipoHabitacion, n: number): string {
  return `${tipo.toUpperCase()}-${String(n).padStart(2, "0")}`;
}

function dedupe(lista: Faltante[]): Faltante[] {
  const vistos = new Set<string>();
  return lista.filter((p) => {
    const clave = `${p.campo}|${p.fila ?? ""}|${p.pregunta}`;
    if (vistos.has(clave)) return false;
    vistos.add(clave);
    return true;
  });
}
