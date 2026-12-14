import type { TipoHabitacion } from "./tipos.js";

/**
 * Caso del Dossier §4.4, con personas inventadas a propósito.
 * No es el caso Biogreen ni un rooming de un cliente: apellido "Ejemplo" y documento "EJ-00xx".
 */
export const TEXTO_CANTIDADES_DOSSIER = "2 sim, 3 matrimoniales, 20 twin —1 free—, 4 triples";

export const PEDIDO_DOSSIER_COMPLETO = `Cliente: Grupo Ejemplo Austral
Empresa: concept
Entrada: 2026-04-10
Salida: 2026-04-14
Seña: 2026-03-01
Saldo: 2026-04-01
Rooming: 2026-03-25
${TEXTO_CANTIDADES_DOSSIER}`;

export const REFERENCIA_EJEMPLO = "EJEMPLO-DOSSIER";

/** Mediodía en Buenos Aires del 20/03/2026: la seña del ejemplo ya venció, el grupo no se cancela. */
export const AHORA_DEMO = new Date("2026-03-20T15:00:00.000Z");

type Cupo = { tipo: TipoHabitacion; habitacion: string; free: boolean; plazas: number };

export function armarCuposDossier(): Cupo[] {
  const cupos: Cupo[] = [];
  for (let i = 1; i <= 2; i++) cupos.push({ tipo: "sim", habitacion: `S${pad(i)}`, free: false, plazas: 1 });
  for (let i = 1; i <= 3; i++) cupos.push({ tipo: "matrimonial", habitacion: `M${pad(i)}`, free: false, plazas: 2 });
  for (let i = 1; i <= 20; i++) cupos.push({ tipo: "twin", habitacion: `T${pad(i)}`, free: i === 1, plazas: 2 });
  for (let i = 1; i <= 4; i++) cupos.push({ tipo: "triple", habitacion: `R${pad(i)}`, free: false, plazas: 3 });
  return cupos;
}

/** CSV de ejemplo. `sinDocumentoEnFila` (1-based, fila de datos) deja el documento vacío a propósito. */
export function roomingDossierCsv(opts?: { sinDocumentoEnFila?: number }): string {
  const lineas = ["habitacion,tipo_habitacion,apellido,nombre,tipo_documento,numero_documento,free"];
  let n = 0;
  for (const cupo of armarCuposDossier()) {
    for (let p = 1; p <= cupo.plazas; p++) {
      n++;
      const documento = opts?.sinDocumentoEnFila === n ? "" : `EJ-${pad(n, 4)}`;
      const nombre = `${etiqueta(cupo.tipo)} ${pad(p)}`;
      lineas.push(
        [cupo.habitacion, cupo.tipo, "Ejemplo", nombre, "DNI", documento, cupo.free ? "si" : "no"].join(","),
      );
    }
  }
  return lineas.join("\n");
}

function etiqueta(tipo: TipoHabitacion): string {
  if (tipo === "sim") return "Sim";
  if (tipo === "matrimonial") return "Mat";
  if (tipo === "twin") return "Twin";
  return "Triple";
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, "0");
}
