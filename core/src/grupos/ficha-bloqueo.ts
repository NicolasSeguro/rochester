import { aplicarAlertas, DIAS_PROXIMO_DEFAULT } from "./deadlines.js";
import type { EstadoGrupo, FichaBloqueo, SolicitudCerrada } from "./tipos.js";

/**
 * Arma la ficha y le pone el estado de cada plazo. El estado del grupo no se
 * deriva del vencimiento: entra en revisión y solo pasa a aprobado con una persona.
 */
export function armarFicha(opts: {
  tenantId: string;
  solicitud: SolicitudCerrada;
  ahora: Date;
  diasProximo?: number;
  estado?: EstadoGrupo;
}): FichaBloqueo {
  const base: FichaBloqueo = {
    tenantId: opts.tenantId,
    empresaSlug: opts.solicitud.empresaSlug,
    cliente: opts.solicitud.cliente,
    referencia: opts.solicitud.referencia,
    fechaEntrada: opts.solicitud.fechaEntrada,
    fechaSalida: opts.solicitud.fechaSalida,
    plazos: {
      sena: { fecha: opts.solicitud.plazos.sena, estado: "sin_fecha" },
      saldo: { fecha: opts.solicitud.plazos.saldo, estado: "sin_fecha" },
      rooming: { fecha: opts.solicitud.plazos.rooming, estado: "sin_fecha" },
    },
    estado: opts.estado ?? "en_revision",
    lineas: opts.solicitud.lineas.map((l) => ({ ...l })),
  };
  return aplicarAlertas(base, opts.ahora, opts.diasProximo ?? DIAS_PROXIMO_DEFAULT);
}
