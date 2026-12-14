import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = dirname(fileURLToPath(import.meta.url));

/** Reparto de la reserva 4309860. Es una decisión del hotel, no se deduce de la palabra "Doble". */
export const REPARTO_RESERVA_4309860: { tiphab: string; habitaciones: string[] }[] = [
  { tiphab: "01", habitaciones: habs([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12]) },
  { tiphab: "02", habitaciones: habs(rango(13, 27)) },
  { tiphab: "03", habitaciones: ["RHCO-08"] },
  { tiphab: "04", habitaciones: habs(rango(28, 34)) },
];

export const BLOQUEO_4309734 = {
  numero: "4309734",
  hotel: "RH Concept",
  razonSocial: "E BALONGA SACIFI",
  base: "rochecon",
  evento: "Sinergia 2026",
  empresa: "20667 BIORIGEN S.A.",
  entrada: "2026-10-24",
  salida: "2026-10-25",
  noches: 1,
  tarifa: "ZZCS2",
  precioUsd: 50,
  totalUsd: 1700,
  totalConIvaUsd: 2057,
  vtoReserva: "2026-09-10",
  habitaciones: [
    { tiphab: "01", descripcion: "Standard Matrimonial", cantidad: 12 },
    { tiphab: "02", descripcion: "Standard Twin", cantidad: 15 },
    { tiphab: "04", descripcion: "Superior", cantidad: 7 },
  ],
} as const;

export const RESERVA_4309860 = {
  numero: "4309860",
  grupo: "4309734",
  pax: 69,
  habitaciones: [
    { tiphab: "01", descripcion: "Standard Matrimonial", cantidad: 11, pax: 22 },
    { tiphab: "02", descripcion: "Standard Twin", cantidad: 15, pax: 30 },
    { tiphab: "03", descripcion: "Standard Triple", cantidad: 1, pax: 3 },
    { tiphab: "04", descripcion: "Superior", cantidad: 7, pax: 14 },
  ],
} as const;

export function leerFixture(nombre: string): string {
  return readFileSync(join(dir, nombre), "utf8");
}

function habs(nums: number[]): string[] {
  return nums.map((n) => `RHCO-${String(n).padStart(2, "0")}`);
}

function rango(desde: number, hasta: number): number[] {
  const out: number[] = [];
  for (let n = desde; n <= hasta; n++) out.push(n);
  return out;
}
