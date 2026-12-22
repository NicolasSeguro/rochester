import { esFalloPreRed, esRechazoExplicitoHttp, sanitizarError, sinSenales } from "../errores.js";
import { DestinatarioNoRespondibleError, componerRebote, decodificarVistaPrevia } from "../gmail/componer-rebote.js";
import type { MensajeGmail, RespuestaSaliente } from "../gmail/port.js";
import { esTerminal, type MensajesRepo, type RespuestaPreview } from "../mensajes/repo.js";
import { resultadosConfiables } from "./auth-results.js";
import { evaluarRemitente, extraerEmail, type Causal, type EntradaMaestro } from "./evaluar-remitente.js";
import { getHeader } from "./headers.js";
import { evaluarReglasPrevias } from "./reglas-previas.js";

/**
 * Orquestador del Gate 0 para UN mensaje. Puro: todo I/O entra por `deps`.
 *
 * DRY-RUN: con `dryRun` se decide y se registra (`ignorado` + motivo `dry_run` + causal) pero NO se envía.
 * Cambiar BOUNCE_DRY_RUN de true a false NO rebota retroactivamente lo ya registrado como `ignorado/dry_run`:
 * esas filas son terminales y el poller no las vuelve a mirar. Solo afecta a los mensajes que lleguen después.
 *
 * SEMÁNTICA DE ENVÍO = AT-MOST-ONCE. En vivo, primero se marca `rebotado` (+ reboteEnviadoEn) y DESPUÉS se envía.
 * Garantía exacta: un rebote se reintenta SOLO si sabemos que no salió:
 *  - crash entre la marca y el envío: se pierde UNA notificación (queda `rebotado` sin envío), nunca se duplica;
 *  - `enviar` falla con rechazo EXPLÍCITO de Gmail (400/401/403/404/429) o en la fase de conexión
 *    (ENOTFOUND, EAI_AGAIN, ECONNREFUSED, ENETUNREACH, EHOSTUNREACH: el request nunca llegó a Gmail): no salió -> se revierte a `pendiente`
 *    (limpiando reboteEnviadoEn para no auto-bloquearse con el cooldown) y se relanza (el poller decide);
 *  - `enviar` falla de forma AMBIGUA (timeout, reset de red, 5xx, forma desconocida): pudo haber salido -> se conserva
 *    `rebotado` + reboteEnviadoEn, se loguea warn `envio_ambiguo` y NO se reintenta. Si el error no trae NINGUNA señal
 *    de red/http (p. ej. un TypeError) se loguea a nivel ERROR con `requiere_atencion: true` (`envio_ambiguo_sin_causa_conocida`).
 * Un rebote enviado no se deshace y duplicarlo a un tercero es peor que no avisar.
 *
 * Privacidad: se loguean ids, dominio del remitente y decisión; nunca headers, cuerpos, asunto ni mails completos.
 */

export type LogMinimo = {
  info(obj: object, msg?: string): void;
  warn(obj: object, msg?: string): void;
  error(obj: object, msg?: string): void;
};

export type DepsProcesar = {
  tenantId: string;
  maestro: EntradaMaestro[];
  casillaPropia: string;
  authservId: string;
  cooldownHoras: number;
  ahora(): Date;
  dryRun: boolean;
  repo: Pick<MensajesRepo, "registrarSiNuevo" | "marcar" | "ultimoReboteA">;
  enviar(r: RespuestaSaliente): Promise<{ id: string }>;
  /** Opcional: detector de envíos ambiguos repetidos (ver ambiguos.ts). */
  ambiguos?: { registrar(ahora: Date): boolean };
  /**
   * Opcional: extracción de facturas de los adjuntos de un mail ACEPTADO (ver extraccion/procesar-adjuntos.ts).
   * Si se omite, el comportamiento es el de siempre. `mensajeId` es el id de la FILA de mensajes_entrantes.
   */
  extraccion?: {
    procesar(args: { tenantId: string; mensajeId: string; msg: MensajeGmail }): Promise<{ resultado: string; resumen: Record<string, unknown> }>;
  };
  log: LogMinimo;
};

export type ResultadoProcesar = {
  accion: "ya_procesado" | "ignorado" | "aceptado" | "rebotado";
  causal?: Causal;
  motivoIgnorado?: string;
};

export async function procesarMensaje(msg: MensajeGmail, deps: DepsProcesar): Promise<ResultadoProcesar> {
  const { repo, log } = deps;
  const remitente = extraerEmail(msg.from ?? "");
  const dominio = remitente?.split("@")[1] ?? null;

  const fila = await repo.registrarSiNuevo({
    tenantId: deps.tenantId,
    gmailMessageId: msg.id,
    threadId: msg.threadId,
    remitente,
    asunto: msg.asunto,
  });
  if (esTerminal(fila.estado)) return { accion: "ya_procesado" };

  const ignorar = async (r: { causal?: Causal; motivoIgnorado?: string }): Promise<ResultadoProcesar> => {
    await repo.marcar(deps.tenantId, fila.id, { estado: "ignorado", causal: r.causal, motivoIgnorado: r.motivoIgnorado });
    log.info({ gmailMessageId: msg.id, dominio, accion: "ignorado", causal: r.causal, motivoIgnorado: r.motivoIgnorado });
    return { accion: "ignorado", causal: r.causal, motivoIgnorado: r.motivoIgnorado };
  };

  const previas = evaluarReglasPrevias(msg.headers, deps.casillaPropia);
  if (previas.ignorar) return ignorar({ motivoIgnorado: previas.motivo });

  const auth = resultadosConfiables(msg.headers, deps.authservId);
  const decision = evaluarRemitente({ from: msg.from ?? "", auth, maestro: deps.maestro });

  if (decision.decision === "ignorar") return ignorar({ causal: decision.causal });

  if (decision.decision === "aceptar") {
    // Extracción (opcional, solo si EXTRACCION_ENABLED): ÚNICO punto donde se descargan adjuntos y se llama a la IA, y solo
    // para mails que el Gate ya aceptó. Corre ANTES de marcar `aceptado`: mientras tanto la fila sigue `pendiente`, así un
    // crash o un error transitorio se reintenta por la maquinaria normal del poller (los errores se propagan sin tocarlos).
    // Apagada, la fila queda con las columnas de extracción en NULL.
    let extraccion: { extraccionResultado: string; extraccionResumen: Record<string, unknown> } | undefined;
    if (deps.extraccion) {
      const r = await deps.extraccion.procesar({ tenantId: deps.tenantId, mensajeId: fila.id, msg });
      extraccion = { extraccionResultado: r.resultado, extraccionResumen: r.resumen };
      // Solo contadores y razones estables: nunca nombres de archivo ni datos extraídos.
      log.info({ gmailMessageId: msg.id, evento: "extraccion_resumen", resultado: r.resultado, ...r.resumen });
    }
    await repo.marcar(deps.tenantId, fila.id, { estado: "aceptado", ...extraccion });
    log.info({ gmailMessageId: msg.id, dominio, accion: "aceptado" });
    return { accion: "aceptado" };
  }

  // decision.decision === "rebotar"
  const causal = decision.causal;
  if (causal === "remitente_no_verificado" || remitente === null) {
    // Inalcanzable (el Gate ya lo ignora); defensa en profundidad: jamás se responde a un From no verificado.
    return ignorar({ causal });
  }

  const ultimo = await repo.ultimoReboteA(deps.tenantId, remitente);
  if (ultimo && deps.ahora().getTime() - ultimo.getTime() < deps.cooldownHoras * 3_600_000) {
    return ignorar({ causal, motivoIgnorado: "cooldown_rebote" });
  }

  let aviso: RespuestaSaliente;
  try {
    aviso = componerRebote({
      causal,
      from: msg.from ?? "",
      asunto: msg.asunto,
      messageIdOriginal: getHeader(msg.headers, "Message-ID") ?? null,
      referencesOriginal: getHeader(msg.headers, "References") ?? null,
      casillaPropia: deps.casillaPropia,
      threadId: msg.threadId,
    });
  } catch (e) {
    // SKIP deliberado: no hay a quién (o no se debe) contestar. Reintentar nunca lo arreglaría.
    if (e instanceof DestinatarioNoRespondibleError) return ignorar({ causal, motivoIgnorado: "destinatario_automatico" });
    throw e;
  }

  const vista = decodificarVistaPrevia(aviso.raw);
  const preview = (dryRun: boolean, enviado: boolean): RespuestaPreview => ({
    tipo: "rebote",
    destinatario: vista.destinatario,
    asunto: vista.asunto,
    cuerpo: vista.cuerpo,
    causal,
    dryRun,
    enviado,
  });

  if (deps.dryRun) {
    log.info({ gmailMessageId: msg.id, dominio, accion: "rebotar", causal, dryRun: true }, "dry-run: rebote NO enviado");
    await repo.marcar(deps.tenantId, fila.id, {
      estado: "ignorado",
      causal,
      motivoIgnorado: "dry_run",
      respuestaPreview: preview(true, false),
    });
    return { accion: "ignorado", causal, motivoIgnorado: "dry_run" };
  }

  // AT-MOST-ONCE: marcar primero, enviar después (ver cabecera).
  await repo.marcar(deps.tenantId, fila.id, {
    estado: "rebotado",
    causal,
    reboteEnviadoEn: deps.ahora(),
    respuestaPreview: preview(false, true),
  });
  try {
    await deps.enviar(aviso);
  } catch (e) {
    if (!esRechazoExplicitoHttp(e) && !esFalloPreRed(e)) {
      // AMBIGUO (timeout, reset, 5xx, forma desconocida): Gmail pudo haber aceptado el mensaje. Se CONSERVA
      // `rebotado` + reboteEnviadoEn y NO se reintenta: preferimos perder un aviso a duplicarlo a un tercero.
      const base = { gmailMessageId: msg.id, dominio, accion: "rebotado", causal, envio_ambiguo: true, err: sanitizarError(e) };
      if (sinSenales(e)) {
        // Sin ninguna señal de red/http: casi seguro un bug nuestro que perdería TODOS los rebotes en silencio.
        log.error({ ...base, requiere_atencion: true }, "envio_ambiguo_sin_causa_conocida");
      } else {
        log.warn(base, "el envío del rebote falló de forma ambigua: se conserva 'rebotado' y no se reintenta");
      }
      // Rastro en la DB: sin esto el aviso perdido solo existiría en los logs.
      try {
        await repo.marcar(deps.tenantId, fila.id, { error: `envio_ambiguo: ${base.err}`.slice(0, 120) });
      } catch (m) {
        log.error({ gmailMessageId: msg.id, err: sanitizarError(m) }, "no se pudo guardar el rastro de envio_ambiguo");
      }
      if (deps.ambiguos?.registrar(deps.ahora())) {
        log.error(
          { gmailMessageId: msg.id, evento: "envio_ambiguo_reiterado", requiere_atencion: true },
          "envio_ambiguo_reiterado: varios rebotes con envío ambiguo en poco tiempo",
        );
      }
      return { accion: "rebotado", causal };
    }
    try {
      await repo.marcar(deps.tenantId, fila.id, { estado: "pendiente", reboteEnviadoEn: null, respuestaPreview: null });
    } catch (revertir) {
      // Queda 'rebotado' sin envío: se pierde este aviso (nunca un duplicado). Debe ser ruidoso.
      log.error(
        { gmailMessageId: msg.id, dominio, accion: "revert_fallido", err: sanitizarError(revertir) },
        "no se pudo revertir a pendiente tras fallar el envío",
      );
    }
    throw e;
  }
  log.info({ gmailMessageId: msg.id, dominio, accion: "rebotado", causal });
  return { accion: "rebotado", causal };
}
