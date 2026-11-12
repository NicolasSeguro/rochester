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

export interface GmailPort {
  /**
   * Mensajes de INBOX desde `desde` (el adapter resta un margen de seguridad SOLO al armar la query).
   * `desde` es obligatorio: nunca se recorre el historial completo (el poller lo siembra con el
   * instante de arranque en la primera corrida).
   *
   * `conocidos(ids)` devuelve cuáles de esos ids ya fueron procesados (DB, `gmailMessageId` único). Se
   * aplica ANTES de cortar en `max`, así los ya procesados dentro del margen o del mismo segundo no
   * desplazan a los nuevos (sin esto, el poller se queda en livelock).
   *
   * Si la ventana tiene más de 2000 mensajes NO falla: se achica a la sub-ventana más vieja
   * (`cotaSuperior` < inicio, `hayMas` true). Solo lanza si hay más de 2000 en un mismo segundo
   * (prácticamente imposible) o si superan las guardas de páginas/iteraciones.
   *
   * REGLA DE AVANCE DEL CURSOR (`syncState.ultimoPollOkEn`) para el poller:
   *  Tras procesar `ids` EN ORDEN:
   *   - ventanaCompleta = true  -> ultimoPollOkEn = cotaSuperior.
   *   - ventanaCompleta = false -> ultimoPollOkEn = fechaInterna del ÚLTIMO mensaje procesado por completo
   *     (sin restar margen; el margen vive en la query y los conocidos hacen inofensivo el re-listado).
   *   - Si `obtener`/el procesamiento falla a mitad del lote: no avanzar más allá de la fechaInterna del
   *     último mensaje procesado por completo (si no hubo ninguno, no avanzar).
   *   - Nunca retroceder el cursor.
   *  Si hayMas es true, volver a listar de inmediato; si es false, esperar el intervalo.
   */
  listarNuevos(opts: {
    desde: Date;
    max: number;
    conocidos: (ids: string[]) => Promise<Set<string>>;
  }): Promise<ResultadoListado>;
  obtener(id: string): Promise<MensajeGmail>;
  enviar(r: RespuestaSaliente): Promise<{ id: string }>;
}
