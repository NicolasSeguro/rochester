import { categoriaDe, CODIGO_TARIFA_FREE, tarifaFree, tarifaPorDefecto, type Catalogo } from "./catalogo.js";
import type { Faltante, HabitacionAsignada, LineaSolicitud, Pasajero, PropuestaAsignacion, TipoHabitacion } from "./tipos.js";

/**
 * Arma una PROPUESTA de habitaciones. No confirma nada: la revisión humana va después.
 * Si el rooming no dice quién es free, no se elige una habitación al azar para ponerle 001.
 * Las plazas por tipo salen del catálogo (hoy de ejemplo: twin = 2) y no se inventa otro reparto.
 */
export function asignar(
  lineas: LineaSolicitud[],
  pasajeros: Pasajero[],
  catalogo: Catalogo,
): { propuesta: PropuestaAsignacion; preguntas: Faltante[] } {
  const preguntas: Faltante[] = [];
  const usados = new Set<number>();
  const habitaciones: HabitacionAsignada[] = [];
  const tiposPedidos = new Set(lineas.map((l) => l.tipo));

  for (const linea of lineas) {
    const categoria = categoriaDe(catalogo, linea.tipo);
    if (!categoria) {
      preguntas.push({
        campo: "categoria",
        fila: null,
        pregunta: `El tipo ${linea.tipo} no está en el catálogo. No se arma esa categoría hasta tener el código.`,
      });
      continue;
    }
    const candidatos = pasajeros.filter((p) => p.tipoHabitacion === linea.tipo && !usados.has(p.orden));
    const tarifaPago = tarifaPorDefecto(catalogo)?.codigo ?? "";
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
        hechas.push(crear(linea.tipo, grupo[0]?.habitacion || etiqueta(linea.tipo, n), false, marca.free, grupo, categoria.codigoCategoria, marca.free ? CODIGO_TARIFA_FREE : tarifaPago));
        n++;
        for (const p of grupo) usados.add(p.orden);
      }
    } else {
      const pack = empaquetar(linea, candidatos, categoria.plazas, incoherente, preguntas);
      let n = 1;
      for (const grupo of pack) {
        hechas.push(crear(
          linea.tipo,
          etiqueta(linea.tipo, n),
          true,
          grupo.free,
          grupo.pasajeros,
          categoria.codigoCategoria,
          grupo.free ? tarifaFree(catalogo).codigo : tarifaPago,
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
            ? `La cotización pide ${linea.free} habitación(es) free de ${linea.tipo} y el rooming marca ${freeHechas}. ¿A quiénes corresponde la tarifa 001? No se elige por descarte.`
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

  return { propuesta: { habitaciones, sinHabitacion }, preguntas: dedupe(preguntas) };
}

function empaquetar(
  linea: LineaSolicitud,
  pool: Pasajero[],
  plazas: number,
  incoherente: boolean,
  preguntas: Faltante[],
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
      pregunta: `La cotización pide ${objetivoFree} habitación(es) free de ${linea.tipo} y el rooming no marca pasajeros suficientes para completarlas. ¿A quiénes corresponde la tarifa 001? No se asigna por descarte.`,
    });
  }
  if (sobranteFree.length > 0) {
    preguntas.push({
      campo: "free",
      fila: sobranteFree[0]?.orden ?? null,
      pregunta: `Quedan ${sobranteFree.length} pasajero(s) marcados free en ${linea.tipo} que no completan una habitación pedida. No se les pone 001 ni se los pasa a tarifa paga.`,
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
      pregunta: `La habitación ${etiquetaHab} mezcla pasajeros free y no free. No se aplica la tarifa 001 hasta que se aclare.`,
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
  codigoCategoria: string,
  codigoTarifa: string,
): HabitacionAsignada {
  return {
    habitacion,
    tipo,
    codigoCategoria,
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
