import type { Header } from "../gate/headers.js";

export type AdjuntoGmail = {
  nombre: string;
  mimeType: string;
  attachmentId: string;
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
};

/** `raw` es el mensaje RFC 2822 codificado en base64url. */
export type RespuestaSaliente = {
  threadId: string;
  raw: string;
};

export interface GmailPort {
  /** IDs de mensajes nuevos en INBOX, del más viejo al más nuevo, hasta `max`. */
  listarNuevos(opts: { desde: Date | null; max: number }): Promise<string[]>;
  obtener(id: string): Promise<MensajeGmail>;
  enviar(r: RespuestaSaliente): Promise<{ id: string }>;
}
