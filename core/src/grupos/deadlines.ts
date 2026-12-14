import type { EstadoPlazo, FichaBloqueo, Plazo } from "./tipos.js";

/**
 * Los plazos se evalúan en el calendario de Buenos Aires (el operativo del hotel).
 * `aplicarAlertas` solo reescribe el estado de cada plazo. No toca habitaciones,
 * pasajeros ni el estado del grupo: un vencimiento no cancela ni modifica nada.
 */
export const ZONA_PLAZOS = "America/Argentina/Buenos_Aires";

/** Default de la demo. El contrato real puede usar otro margen: se inyecta, no se decide acá. */
export const DIAS_PROXIMO_DEFAULT = 7;

export function fechaCalendario(ahora: Date, zona: string = ZONA_PLAZOS): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: zona,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(ahora);
}

export function estadoDePlazo(fecha: string | null, hoy: string, diasProximo: number): EstadoPlazo {
  if (!fecha || !esFechaIso(fecha)) return "sin_fecha";
  if (fecha < hoy) return "vencido";
  if (fecha <= sumarDias(hoy, diasProximo)) return "proximo";
  return "pendiente";
}

export function aplicarAlertas(ficha: FichaBloqueo, ahora: Date, diasProximo = DIAS_PROXIMO_DEFAULT): FichaBloqueo {
  const hoy = fechaCalendario(ahora);
  return {
    ...ficha,
    estado: ficha.estado,
    lineas: ficha.lineas.map((l) => ({ ...l })),
    plazos: {
      sena: marcar(ficha.plazos.sena.fecha, hoy, diasProximo),
      saldo: marcar(ficha.plazos.saldo.fecha, hoy, diasProximo),
      rooming: marcar(ficha.plazos.rooming.fecha, hoy, diasProximo),
    },
  };
}

function marcar(fecha: string | null, hoy: string, diasProximo: number): Plazo {
  return { fecha, estado: estadoDePlazo(fecha, hoy, diasProximo) };
}

export function esFechaIso(valor: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(valor);
  if (!m) return false;
  const anio = Number(m[1]);
  const mes = Number(m[2]);
  const dia = Number(m[3]);
  if (anio < 1900 || anio > 2100) return false;
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  return d.getUTCFullYear() === anio && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

export function sumarDias(iso: string, dias: number): string {
  const [anio, mes, dia] = iso.split("-").map(Number);
  const d = new Date(Date.UTC(anio!, mes! - 1, dia!));
  d.setUTCDate(d.getUTCDate() + dias);
  return d.toISOString().slice(0, 10);
}
