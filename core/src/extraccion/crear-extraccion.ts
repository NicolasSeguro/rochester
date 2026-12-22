import type { LogMinimo } from "../gate/procesar-mensaje.js";
import type { GmailPort, MensajeGmail } from "../gmail/port.js";
import type { FacturasRepo } from "../facturas/repo.js";
import { crearCacheExtraccion } from "./cache-extraccion.js";
import { crearEscaladorRequestInvalida } from "./escalador-request-invalida.js";
import { extraerFacturasDeBytes, type ClienteExtraccion } from "./extraer.js";
import { procesarAdjuntosDeMensaje } from "./procesar-adjuntos.js";

/**
 * Cableado de producción de la extracción: ata el cliente de Anthropic, el repo de facturas, la caché y el escalador a
 * `procesarAdjuntosDeMensaje`. Vive aparte de index.ts para que los e2e usen EXACTAMENTE esta composición con fakes.
 * La caché y el escalador son por proceso (una instancia por llamada a esta función).
 */
export function crearExtraccion(o: {
  client: ClienteExtraccion;
  modelo: string;
  limites: { maxAdjuntos: number; maxBytes: number };
  gmail: Pick<GmailPort, "descargarAdjunto">;
  facturas: Pick<FacturasRepo, "cargarEmpresas" | "cargarProveedores" | "existeCae" | "guardarFacturasDeMensaje" | "facturasDeMensaje">;
  ahora: () => Date;
  log: LogMinimo;
}) {
  const cache = crearCacheExtraccion({ ahora: o.ahora });
  const escalador = crearEscaladorRequestInvalida();
  return {
    procesar: (args: { tenantId: string; mensajeId: string; msg: MensajeGmail }) =>
      procesarAdjuntosDeMensaje(args, {
        gmail: o.gmail,
        extraer: (bytes, mediaType) => extraerFacturasDeBytes(o.client, o.modelo, { bytes, mediaType }),
        facturas: o.facturas,
        ahora: o.ahora,
        limites: o.limites,
        cache,
        escalador,
        log: o.log,
      }),
  };
}
