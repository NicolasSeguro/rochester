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

export interface GmailPort {
  /**
   * Mensajes de INBOX recibidos desde `desde` (con un margen de seguridad hacia atrás), ordenados del
   * más viejo al más nuevo. Devuelve los `max` MÁS VIEJOS; `hayMas` es true si quedaron más nuevos en
   * la ventana. `desde` es obligatorio: el puerto nunca recorre todo el historial (el poller lo siembra).
   * Lanza si la ventana excede el tope duro de ids (nunca trunca en silencio).
   *
   * REGLA DE AVANCE DEL CURSOR (`syncState.ultimoPollOkEn`) para el poller:
   *  - hayMas = true  -> avanzar a la `fechaInterna` del ÚLTIMO mensaje procesado por completo.
   *  - hayMas = false -> avanzar al instante de INICIO del ciclo, capturado ANTES de listar.
   *  - Si `obtener` (o el procesamiento) falla a mitad del lote, NO avanzar más allá del último
   *    mensaje procesado por completo. Avanzar acá perdería mensajes sin que nadie se entere.
   */
  listarNuevos(opts: { desde: Date; max: number }): Promise<{ ids: string[]; hayMas: boolean }>;
  obtener(id: string): Promise<MensajeGmail>;
  enviar(r: RespuestaSaliente): Promise<{ id: string }>;
}
