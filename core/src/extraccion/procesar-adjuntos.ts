import { createHash } from "node:crypto";
import { clasificarError } from "../errores.js";
import type { LogMinimo } from "../gate/procesar-mensaje.js";
import { extraerEmail } from "../gate/evaluar-remitente.js";
import {
  AdjuntoCorruptoError,
  AdjuntoDemasiadoGrandeError,
  type AdjuntoGmail,
  type GmailPort,
  type MensajeGmail,
} from "../gmail/port.js";
import {
  MAX_BYTES_IMAGEN,
  detectarTipoPorContenido,
  excedeLimiteImagen,
  seleccionarAdjuntosExtraibles,
  type Elegido,
} from "../gmail/seleccionar-adjuntos.js";
import type { FacturasRepo } from "../facturas/repo.js";
import type { CacheExtraccion } from "./cache-extraccion.js";
import { construirFilaFactura, normalizarCae, type FilaFacturaConControles } from "./decidir-factura.js";
import type { EscaladorRequestInvalida } from "./escalador-request-invalida.js";
import { ExtraccionInvalidaError, type MediaTypeExtraible, type ResultadoExtraccion } from "./extraer.js";
import { verificarFactura } from "./verificar.js";

/**
 * Orquesta, para UN mail que el Gate ya ACEPTÓ, la extracción de sus facturas: descarga adjuntos, los pasa por la IA,
 * corre los controles determinísticos y persiste. La IA solo extrae y propone; quien decide es decidir-factura.ts
 * (este módulo nunca produce `autorizada`). Puro: todo I/O entra por `deps`.
 *
 * ORDEN DE OPERACIONES
 *  1. `facturasDeMensaje`: si el mensaje ya tiene facturas (pasada anterior que persistió y murió antes de marcar
 *     `aceptado`) se corta acá: cero descargas, cero IA.
 *  2. Selección de adjuntos extraíbles (límites `maxAdjuntos`/`maxBytes`). Sin elegidos => `sin_adjuntos`.
 *  3. Por cada elegido, EN SECUENCIA (memoria y rate limit acotados): descarga (con `maxBytes`) -> sniff si hace falta ->
 *     límites de imagen -> caché por sha256(bytes):tipo -> IA. El buffer se suelta al terminar cada adjunto.
 *  4. Se arman las filas (empresas una vez por mensaje, `existeCae` por factura, reloj inyectado) y se persisten TODAS
 *     en UNA llamada a `guardarFacturasDeMensaje` (solo si hay al menos una fila).
 *
 * ERRORES
 *  - Final POR ADJUNTO (se registra y se sigue con los demás; no envenena el mail): ExtraccionInvalidaError, adjunto
 *    demasiado grande/corrupto, y un rechazo permanente del proveedor de IA (status 4xx que `clasificarError` marca
 *    permanente: 400/413/422...).
 *  - Todo lo demás se propaga: transitorios (429, 5xx/529, conexión, 401/403/404 de Anthropic, DB) para que el poller
 *    reintente SIN contar intentos, y errores permanentes sin forma de proveedor (bugs) para que el poller los cuente.
 *
 * Los logs llevan solo ids de mensaje, razones estables y contadores: nunca nombres de archivo ni datos extraídos.
 */

export type ResultadoMensaje = "ok" | "parcial" | "sin_adjuntos" | "sin_comprobantes" | "extraccion_invalida";

export type ResumenExtraccion = {
  adjuntos: number;
  elegidos: number;
  omitidosPorRazon: Record<string, number>;
  fallosPorRazon: Record<string, number>;
  comprobantes: number;
  noComprobantes: number;
  facturasInsertadas: number;
  duplicadas: number;
  yaPersistido: boolean;
  /** Adjuntos resueltos desde el caché en proceso (sin llamar a la IA). */
  cacheHits: number;
  tokensEntrada: number;
  tokensSalida: number;
};

export type DepsProcesarAdjuntos = {
  gmail: Pick<GmailPort, "descargarAdjunto">;
  extraer: (bytes: Buffer, mediaType: MediaTypeExtraible) => Promise<ResultadoExtraccion>;
  facturas: Pick<FacturasRepo, "cargarEmpresas" | "cargarProveedores" | "existeCae" | "guardarFacturasDeMensaje" | "facturasDeMensaje">;
  ahora(): Date;
  limites: { maxAdjuntos: number; maxBytes: number };
  cache: CacheExtraccion;
  escalador: EscaladorRequestInvalida;
  log: LogMinimo;
};

type Salida =
  | { tipo: "ok"; resultado: ResultadoExtraccion; hit: boolean; propio: boolean }
  | { tipo: "omitido"; razon: string }
  | { tipo: "fallo"; razon: string };

const sumar = (m: Record<string, number>, k: string) => void (m[k] = (m[k] ?? 0) + 1);

/** Error permanente del SDK de Anthropic (tiene status HTTP y `clasificarError` lo da por permanente): el request/documento no sirve. */
function esRechazoPermanenteProveedor(e: unknown): boolean {
  return typeof e === "object" && e !== null && typeof (e as { status?: unknown }).status === "number" && clasificarError(e) === "permanente";
}

export async function procesarAdjuntosDeMensaje(
  { tenantId, mensajeId, msg }: { tenantId: string; mensajeId: string; msg: MensajeGmail },
  deps: DepsProcesarAdjuntos,
): Promise<{ resultado: ResultadoMensaje; resumen: ResumenExtraccion }> {
  const { facturas, log } = deps;
  const resumen: ResumenExtraccion = {
    adjuntos: msg.adjuntos.length,
    elegidos: 0,
    omitidosPorRazon: {},
    fallosPorRazon: {},
    comprobantes: 0,
    noComprobantes: 0,
    facturasInsertadas: 0,
    duplicadas: 0,
    yaPersistido: false,
    cacheHits: 0,
    tokensEntrada: 0,
    tokensSalida: 0,
  };

  // 1. Idempotencia barata: una pasada anterior ya persistió => ni descargas ni IA.
  const existentes = await facturas.facturasDeMensaje(tenantId, mensajeId);
  if (existentes.length > 0) {
    resumen.yaPersistido = true;
    resumen.comprobantes = existentes.length;
    return { resultado: "ok", resumen };
  }

  // 2. Selección.
  const seleccion = seleccionarAdjuntosExtraibles(msg.adjuntos, deps.limites);
  resumen.elegidos = seleccion.elegidos.length;
  resumen.omitidosPorRazon = { ...seleccion.resumen.omitidosPorRazon };
  if (seleccion.elegidos.length === 0) return { resultado: "sin_adjuntos", resumen };

  // 3. Descarga + IA, adjunto por adjunto.
  const procesarUno = async (elegido: Elegido): Promise<Salida> => {
    const a: AdjuntoGmail = elegido.adjunto;
    let bytes: Buffer;
    try {
      bytes = await deps.gmail.descargarAdjunto(msg.id, a, { maxBytes: deps.limites.maxBytes });
    } catch (e) {
      if (e instanceof AdjuntoDemasiadoGrandeError) return { tipo: "fallo", razon: "adjunto_demasiado_grande" };
      if (e instanceof AdjuntoCorruptoError) return { tipo: "fallo", razon: "adjunto_corrupto" };
      throw e;
    }

    const tipo = elegido.tipoMedio ?? detectarTipoPorContenido(bytes);
    if (tipo === null) return { tipo: "omitido", razon: "tipo_no_soportado" };
    if (excedeLimiteImagen(tipo, bytes.length)) {
      return { tipo: "omitido", razon: bytes.length > MAX_BYTES_IMAGEN ? "imagen_demasiado_grande" : "imagen_muy_chica" };
    }

    // Caché por contenido (no por attachmentId, que Gmail puede cambiar entre llamadas). La descarga es barata; la IA no.
    const clave = `${createHash("sha256").update(bytes).digest("hex")}:${tipo}`;
    const cacheado = deps.cache.get(clave);
    if (cacheado) return { tipo: "ok", resultado: cacheado.valor, hit: true, propio: cacheado.origen === msg.id };

    try {
      const resultado = await deps.extraer(bytes, tipo);
      deps.cache.set(clave, resultado, msg.id);
      return { tipo: "ok", resultado, hit: false, propio: true };
    } catch (e) {
      if (e instanceof ExtraccionInvalidaError) return { tipo: "fallo", razon: "extraccion_invalida" };
      if (esRechazoPermanenteProveedor(e)) {
        if (deps.escalador.registrar(msg.id, deps.ahora())) {
          log.error(
            { gmailMessageId: msg.id, evento: "anthropic_request_invalida", requiere_atencion: true },
            "anthropic_request_invalida: varios adjuntos de mensajes distintos rechazados por el proveedor de IA (revisar la forma del request o la config)",
          );
        }
        return { tipo: "fallo", razon: "proveedor_rechazo" };
      }
      throw e; // transitorio o bug: lo decide el poller
    }
  };

  const extraidos: ResultadoExtraccion[] = [];
  let fallos = 0;
  for (const elegido of seleccion.elegidos) {
    const s = await procesarUno(elegido);
    if (s.tipo === "ok") {
      extraidos.push(s.resultado);
      if (s.hit) resumen.cacheHits++;
      // Tokens: se cuentan si este mensaje pagó la llamada (en esta pasada o en un intento anterior del MISMO mensaje).
      // Un hit de otro mensaje no gastó nada acá: suma 0.
      if (s.propio) {
        resumen.tokensEntrada += s.resultado.tokensEntrada;
        resumen.tokensSalida += s.resultado.tokensSalida;
      }
    } else if (s.tipo === "omitido") {
      sumar(resumen.omitidosPorRazon, s.razon);
    } else {
      fallos++;
      sumar(resumen.fallosPorRazon, s.razon);
      log.warn({ gmailMessageId: msg.id, razon: s.razon }, "extraccion_adjunto_fallido");
    }
  }

  // 4. Filas + persistencia en UNA llamada.
  const items = extraidos.flatMap((r) => r.lote.facturas);
  const comprobantes = items.filter((f) => f.es_comprobante);
  resumen.comprobantes = comprobantes.length;
  resumen.noComprobantes = items.length - comprobantes.length;

  if (comprobantes.length > 0) {
    const empresas = await facturas.cargarEmpresas(tenantId);
    const proveedores = await facturas.cargarProveedores(tenantId);
    const ahora = deps.ahora();
    const remitente = extraerEmail(msg.from ?? "") ?? "desconocido";
    const filas: FilaFacturaConControles[] = [];
    for (const f of comprobantes) {
      const cae = normalizarCae(f.cae);
      const caeRepetido = cae !== null && (await facturas.existeCae(tenantId, cae));
      const fila = construirFilaFactura(
        f,
        verificarFactura(f),
        { empresas, proveedores, remitente, caeRepetido, ahora },
        { tenantId, mensajeId, remitente, canal: "email" },
      );
      if (fila) filas.push(fila);
    }
    const r = await facturas.guardarFacturasDeMensaje(tenantId, mensajeId, filas);
    resumen.yaPersistido = r.yaPersistido;
    resumen.facturasInsertadas = r.insertadas.length;
    resumen.duplicadas = r.duplicadas.length;
  }

  const procesados = extraidos.length + fallos;
  let resultado: ResultadoMensaje;
  if (procesados === 0) resultado = "sin_adjuntos"; // todo lo elegido se omitió tras descargar (sniff/límites de imagen)
  else if (extraidos.length === 0) resultado = "extraccion_invalida";
  else if (fallos > 0) resultado = "parcial";
  else resultado = comprobantes.length === 0 ? "sin_comprobantes" : "ok";
  return { resultado, resumen };
}
