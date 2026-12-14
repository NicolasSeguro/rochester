import type { Catalogo } from "./catalogo.js";
import type { MapeoTipo } from "./mapear-tipos.js";
import type { FichaBloqueo, LineaSolicitud } from "./tipos.js";

/**
 * Columnas de HTRBCD, el registro de bloqueo de cupo (no HTRBLO, que es habitación física).
 * NROBLO, NROREG, TIPREG y FCHREG quedan vacíos: CQR los asigna y no están documentados acá.
 */
export const COLUMNAS_HTRBCD = [
  "NROBLO",
  "NROREG",
  "TIPREG",
  "FCHDSD",
  "FCHHST",
  "TIPHAB",
  "CANTHA",
  "FCHREG",
  "OBSERV",
  "IDHOTEL",
] as const;

export type ColumnaHtrbcd = (typeof COLUMNAS_HTRBCD)[number];

export type FilaHtrbcd = Record<ColumnaHtrbcd, string>;

export function filasBloqueo(
  ficha: Pick<FichaBloqueo, "fechaEntrada" | "fechaSalida" | "cliente">,
  lineas: LineaSolicitud[],
  mapeo: MapeoTipo[],
  catalogo: Catalogo,
): FilaHtrbcd[] {
  const filas: FilaHtrbcd[] = [];
  for (const linea of lineas) {
    const m = mapeo.find((x) => x.tipo === linea.tipo);
    if (!m || m.estado !== "unico" || !m.elegido) continue;
    const tipo = m.elegido;
    const observ = [
      "Propuesta, no es un alta en CQR.",
      `${linea.cantidad} ${tipo.descripcion} (${tipo.tiphab}).`,
      linea.free > 0 ? `${linea.free} con tarifa free ${catalogo.tarifaFree}, a confirmar por el hotel.` : "Sin free en esta línea.",
      ficha.cliente ? `Grupo: ${ficha.cliente}.` : "",
    ].filter(Boolean).join(" ");
    filas.push({
      NROBLO: "",
      NROREG: "",
      TIPREG: "",
      FCHDSD: ficha.fechaEntrada ?? "",
      FCHHST: ficha.fechaSalida ?? "",
      TIPHAB: tipo.tiphab,
      CANTHA: String(linea.cantidad),
      FCHREG: "",
      OBSERV: observ,
      IDHOTEL: catalogo.codigoHotel ?? "",
    });
  }
  return filas;
}
