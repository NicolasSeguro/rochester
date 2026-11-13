import type { Header } from "../gate/headers.js";

/** Metadata de una parte adjunta. El contenido NO se descarga acá. */
export type AdjuntoGmail = {
  nombre: string;
  mimeType: string;
  /** Id para descargar por attachments.get. Null si Gmail inlineó el contenido en `data`. */
  attachmentId: string | null;
  /** Contenido base64url cuando Gmail lo inlineó (adjuntos chicos). */
  data: string | null;
  /** Header Content-ID (ej. "<logo@firma>"): permite ignorar logos de firma aguas abajo. */
  contentId: string | null;
  /** Content-Disposition inline o con contentId. */
  inline: boolean;
  tamano: number;
};

/** Mensaje de Gmail ya normalizado. Los adjuntos son solo metadata: no se descargan acá. */
export type MensajeGmail = {
  id: string;
  threadId: string;
  /** TODOS los headers (el Gate necesita Authentication-Results, Auto-Submitted, Precedence, From). */
  headers: Header[];
  asunto: string | null;
  from: string | null;
  adjuntos: AdjuntoGmail[];
  fechaInterna: Date;
  /** Partes con attachmentId que parecían adjuntos pero no cumplen el criterio (binario sin nombre ni tipo PDF/imagen). */
  omitidas: number;
};

/** `raw` es el mensaje RFC 2822 codificado en base64url. */
export type RespuestaSaliente = {
  threadId: string;
  raw: string;
};

export type ResultadoListado = {
  /** Solo ids DESCONOCIDOS (los `conocidos` ya se filtraron), del más viejo al más nuevo, hasta `max`. */
  ids: string[];
  /** Instante hasta el que este llamado cubrió la ventana [desde, cotaSuperior]. */
  cotaSuperior: Date;
  /** true sii TODOS los ids desconocidos de [desde, cotaSuperior] están en `ids` (el corte por `max` no recortó nada). */
  ventanaCompleta: boolean;
  /** !ventanaCompleta || cotaSuperior < inicio del ciclo: conviene volver a listar sin esperar el intervalo. */
  hayMas: boolean;
};

/**
 * El adjunto supera el tope de bytes. PERMANENTE: reintentar no lo achica. Sin `code` ni `status`, así que
 * `clasificarError` lo trata como permanente. El mensaje solo lleva números (sin nombres de archivo ni PII).
 */
export class AdjuntoDemasiadoGrandeError extends Error {
  constructor(
    readonly bytes: number,
    readonly maxBytes: number,
  ) {
    super(`adjunto demasiado grande: ${bytes} bytes (máximo ${maxBytes})`);
    this.name = "AdjuntoDemasiadoGrandeError";
  }
}

/**
 * La descarga llegó vacía o con un tamaño distinto del que declara Gmail (truncada/corrupta). PERMANENTE para
 * esta descarga (sin `code` ni `status`). El mensaje solo lleva números.
 */
export class AdjuntoCorruptoError extends Error {
  constructor(
    readonly bytes: number,
    readonly esperado: number | null,
  ) {
    super(
      esperado === null
        ? `adjunto corrupto: se decodificaron ${bytes} bytes`
        : `adjunto corrupto: se decodificaron ${bytes} bytes y Gmail declara ${esperado}`,
    );
    this.name = "AdjuntoCorruptoError";
  }
}

export interface GmailPort {
  /**
   * Mensajes de INBOX desde `desde`, camino hacia adelante por slices de tiempo hasta el inicio del ciclo.
   * `desde` es obligatorio: el puerto nunca recorre el historial completo (el poller lo siembra con el
   * instante de arranque en la primera corrida).
   *
   * `conocidos(ids)` devuelve cuáles de esos ids ya fueron procesados (DB, `gmailMessageId` único); se llama
   * en chunks de <=1000 ids y se aplica ANTES de cortar en `max`. Sin esto, los ya procesados dentro del
   * margen o del mismo segundo desplazarían a los nuevos (livelock).
   *
   * Orden: oldest-first. Dentro de un mismo segundo el orden es indeterminado (Gmail no expone más
   * resolución en la búsqueda); no importa para el cursor porque lo no procesado se relista y sigue siendo
   * desconocido.
   *
   * Tolerancias reales:
   *  - La ventana arranca SIEMPRE 300s antes del cursor. Un mail indexado tarde se encuentra si su
   *    internalDate está a menos de ~300s del cursor, MENOS el desfase del reloj local contra el de Gmail.
   *  - Un internalDate retroactivo (p. ej. importación IMAP) más viejo que cursor-300s NO se recupera
   *    (límite conocido).
   *  - Lanza (nunca falla en silencio) si una llamada necesita más de 500 slices (cursor demasiado viejo) o
   *    si una misma consulta supera 100 páginas.
   *  - Un mensaje "veneno" cuyo procesamiento siempre falla congela el cursor: el poller debe contarlo en
   *    `intentos` y saltearlo tras N intentos dejándolo en un estado de error.
   *
   * REGLA DE AVANCE DEL CURSOR (`syncState.ultimoPollOkEn`) para el poller:
   *  Tras procesar `ids` EN ORDEN:
   *   - ventanaCompleta = true  -> ultimoPollOkEn = cotaSuperior (= inicio del ciclo).
   *   - ventanaCompleta = false -> ultimoPollOkEn = fechaInterna del ÚLTIMO mensaje procesado por completo
   *     (sin restar margen: el margen vive en la query y los conocidos hacen inofensivo el re-listado).
   *   - Si `obtener`/el procesamiento falla a mitad del lote: no avanzar más allá de la fechaInterna del
   *     último mensaje procesado por completo (si no hubo ninguno, no avanzar).
   *   - Nunca retroceder el cursor.
   *  Si hayMas es true, volver a listar de inmediato; si es false, esperar el intervalo.
   *  `cotaSuperior` con ventanaCompleta=false es solo informativa.
   */
  listarNuevos(opts: {
    desde: Date;
    max: number;
    conocidos: (ids: string[]) => Promise<Set<string>>;
  }): Promise<ResultadoListado>;
  obtener(id: string): Promise<MensajeGmail>;
  enviar(r: RespuestaSaliente): Promise<{ id: string }>;
  /**
   * Bytes de un adjunto. Si `adjunto.data` existe (Gmail inlineó el cuerpo) se decodifica sin llamar a la API;
   * si no, `users.messages.attachments.get`. `maxBytes` se exige ANTES de descargar (si `tamano` es conocido,
   * o sea > 0) y DESPUÉS de decodificar; en ambos casos lanza `AdjuntoDemasiadoGrandeError` (permanente).
   * Lanza si no hay ni `data` ni `attachmentId`, o si Gmail no devuelve data.
   */
  descargarAdjunto(messageId: string, adjunto: AdjuntoGmail, opts: { maxBytes: number }): Promise<Buffer>;
}
