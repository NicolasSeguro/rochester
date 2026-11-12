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

/** RFC 2231: charset'lang'valor-con-%XX. Null si es inválido. */
function decodificarRfc2231(v: string): string | null {
  const m = /^([^']*)'[^']*'(.*)$/.exec(v);
  if (!m) return null;
  const bytes: number[] = [];
  const texto = m[2]!;
  for (let i = 0; i < texto.length; i++) {
    const hex = texto[i] === "%" ? /^[0-9A-Fa-f]{2}/.exec(texto.slice(i + 1, i + 3))?.[0] : undefined;
    if (texto[i] === "%" && !hex) return null;
    if (hex) {
      bytes.push(parseInt(hex, 16));
      i += 2;
    } else {
      bytes.push(texto.charCodeAt(i) & 0xff);
    }
  }
  try {
    const r = new TextDecoder(m[1] || "utf-8", { fatal: true }).decode(Uint8Array.from(bytes)).trim();
    return r || null;
  } catch {
    return null;
  }
}

function paramDe(valor: string | undefined, nombre: string): string | null {
  if (!valor) return null;
  const ext = new RegExp(`(?:^|;)\\s*${nombre}\\*\\s*=\\s*([^;\\s]+)`, "i").exec(valor)?.[1];
  if (ext) {
    const d = decodificarRfc2231(ext);
    if (d) return d;
  }
  const m = new RegExp(`(?:^|;)\\s*${nombre}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(valor);
  const v = (m?.[1] ?? m?.[2])?.trim();
  return v ? v : null;
}

function headersDe(parte: PartePayloadApi): Header[] {
  return (parte.headers ?? [])
    .filter((h): h is { name: string; value?: string | null } => typeof h.name === "string")
    .map((h) => ({ name: h.name, value: h.value ?? "" }));
}

type Acumulador = { adjuntos: AdjuntoGmail[]; omitidas: number };

/**
 * Una parte NO multipart con attachmentId o data es adjunto si tiene filename, o es PDF, o es imagen.
 * Un binario con attachmentId que no cumple se cuenta en `omitidas` (nunca se descarta sin rastro).
 */
function juntarAdjuntos(parte: PartePayloadApi, acc: Acumulador): void {
  const mimeType = parte.mimeType ?? "application/octet-stream";
  const attachmentId = parte.body?.attachmentId || null;
  const data = parte.body?.data || null;

  if (!mimeType.toLowerCase().startsWith("multipart/") && (attachmentId || data)) {
    const hs = headersDe(parte);
    const disposicion = getHeader(hs, "Content-Disposition");
    const nombre =
      parte.filename ||
      paramDe(getHeader(hs, "Content-Type"), "name") ||
      paramDe(disposicion, "filename") ||
      null;
    const tipo = mimeType.toLowerCase();
    if (nombre || tipo === "application/pdf" || tipo.startsWith("image/")) {
      const contentId = getHeader(hs, "Content-ID")?.trim() || null;
      acc.adjuntos.push({
        nombre: nombre ?? "sin-nombre",
        mimeType,
        attachmentId,
        data,
        contentId,
        inline: /^\s*inline/i.test(disposicion ?? "") || contentId !== null,
        tamano: parte.body?.size ?? 0,
      });
    } else if (attachmentId || (data && !/^text\/(plain|html)$/.test(tipo))) {
      acc.omitidas += 1;
    }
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

  const acc: Acumulador = { adjuntos: [], omitidas: 0 };
  if (api.payload) juntarAdjuntos(api.payload, acc);

  return {
    id: api.id,
    threadId: api.threadId,
    headers,
    asunto: getHeader(headers, "Subject") ?? null,
    from: getHeader(headers, "From") ?? null,
    adjuntos: acc.adjuntos,
    fechaInterna: new Date(ms),
    omitidas: acc.omitidas,
  };
}
