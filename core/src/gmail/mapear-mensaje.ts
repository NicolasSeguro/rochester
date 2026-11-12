import { getHeader, type Header } from "../gate/headers.js";
import type { AdjuntoGmail, MensajeGmail } from "./port.js";

/** Subconjunto estructural de `users.messages.get` (format=full) que realmente usamos. */
export type PartePayloadApi = {
  partId?: string | null;
  mimeType?: string | null;
  filename?: string | null;
  headers?: { name?: string | null; value?: string | null }[] | null;
  body?: { attachmentId?: string | null; size?: number | null; data?: string | null } | null;
  parts?: PartePayloadApi[] | null;
};

export type MensajeApi = {
  id?: string | null;
  threadId?: string | null;
  internalDate?: string | null;
  payload?: PartePayloadApi | null;
};

function juntarAdjuntos(parte: PartePayloadApi, acc: AdjuntoGmail[]): void {
  const attachmentId = parte.body?.attachmentId;
  if (parte.filename && attachmentId) {
    acc.push({
      nombre: parte.filename,
      mimeType: parte.mimeType ?? "application/octet-stream",
      attachmentId,
      tamano: parte.body?.size ?? 0,
    });
  }
  for (const hija of parte.parts ?? []) juntarAdjuntos(hija, acc);
}

/** Convierte la respuesta cruda de Gmail en un `MensajeGmail`. Pura: sin red. */
export function mapearMensaje(api: MensajeApi): MensajeGmail {
  if (!api.id) throw new Error("Respuesta de Gmail sin id");
  if (!api.threadId) throw new Error("Respuesta de Gmail sin threadId");
  const ms = api.internalDate ? Number(api.internalDate) : NaN;
  if (!Number.isFinite(ms)) throw new Error(`Respuesta de Gmail con internalDate inválida: ${String(api.internalDate)}`);

  const headers: Header[] = (api.payload?.headers ?? [])
    .filter((h): h is { name: string; value?: string | null } => typeof h.name === "string")
    .map((h) => ({ name: h.name, value: h.value ?? "" }));

  const adjuntos: AdjuntoGmail[] = [];
  if (api.payload) juntarAdjuntos(api.payload, adjuntos);

  return {
    id: api.id,
    threadId: api.threadId,
    headers,
    asunto: getHeader(headers, "Subject") ?? null,
    from: getHeader(headers, "From") ?? null,
    adjuntos,
    fechaInterna: new Date(ms),
  };
}
