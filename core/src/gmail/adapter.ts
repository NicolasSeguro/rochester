import { google } from "googleapis";
import type { Config } from "../config.js";
import { mapearMensaje, type MensajeApi } from "./mapear-mensaje.js";
import { AdjuntoCorruptoError, AdjuntoDemasiadoGrandeError, type GmailPort } from "./port.js";

/** Lo mínimo que usamos de `gmail.users.messages` (googleapis lo satisface estructuralmente). */
export interface GmailClientMinimo {
  users: {
    messages: {
      list(p: {
        userId: string;
        labelIds?: string[];
        q?: string;
        maxResults?: number;
        pageToken?: string;
      }): Promise<{ data: { messages?: { id?: string | null }[] | null; nextPageToken?: string | null } }>;
      get(p: { userId: string; id: string; format?: string }): Promise<{ data: MensajeApi }>;
      send(p: {
        userId: string;
        requestBody: { raw: string; threadId?: string };
      }): Promise<{ data: { id?: string | null } }>;
      /** `gmail.users.messages.attachments.get`: params `userId`, `messageId`, `id`; respuesta `{ attachmentId, data (base64url), size }`. */
      attachments: {
        get(p: { userId: string; messageId: string; id: string }): Promise<{ data: { data?: string | null; size?: number | null } }>;
      };
    };
  };
}

/**
 * Tolerancia a mails indexados tarde: la ventana SIEMPRE arranca 300s antes del cursor y nunca se reduce.
 * Se cubre un mail cuyo internalDate esté a menos de ~300s del cursor MENOS el desfase del reloj local
 * contra el de Gmail. Un internalDate retroactivo (importación IMAP) más viejo que cursor-300s NO se recupera
 * (límite conocido).
 */
export const MARGEN_SEGURIDAD_SEGUNDOS = 300;

/**
 * Query de una slice [loSeg, hiSeg). Overlap de 1s en cada borde porque no se conoce la inclusividad de
 * after:/before: en Gmail; los duplicados que genera se descartan por Set y por `conocidos`.
 */
export function construirQuerySlice(loSeg: number, hiSeg: number): string {
  return `after:${loSeg - 1} before:${hiSeg + 1} -from:me`;
}

const POR_PAGINA = 500;
/** Más ids que esto en una slice -> se achica el ancho y se rehace. */
export const TOPE_IDS_SLICE = 2000;
export const CHUNK_CONOCIDOS = 1000;
export const MAX_SLICES_POR_LLAMADA = 500;
const MAX_PAGINAS_POR_QUERY = 100;
const ANCHO_INICIAL_SEG = 3600;
const ANCHO_MAX_SEG = 86_400;
const SLICE_CHICA = 500;

export function crearGmailPort(client: GmailClientMinimo, ahora: () => Date = () => new Date()): GmailPort {
  const messages = client.users.messages;

  /** Ids de una query, newest-first. Con `tope` corta en tope+1 y marca `excedido`; con null pagina todo. */
  async function listarSlice(q: string, tope: number | null): Promise<{ ids: string[]; excedido: boolean }> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    let paginas = 0;
    do {
      if (++paginas > MAX_PAGINAS_POR_QUERY) {
        throw new Error(`listarNuevos: se superaron ${MAX_PAGINAS_POR_QUERY} páginas para una misma consulta`);
      }
      const { data } = await messages.list({ userId: "me", labelIds: ["INBOX"], q, maxResults: POR_PAGINA, pageToken });
      for (const m of data.messages ?? []) if (m.id) ids.push(m.id);
      if (tope !== null && ids.length > tope) return { ids: ids.slice(0, tope + 1), excedido: true };
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
    return { ids, excedido: false };
  }

  return {
    /**
     * Time slicing hacia adelante desde (desde - 300s) hasta el inicio del ciclo:
     *  - Ancho adaptativo (3600s; x2 si la slice vino con <500 ids, hasta 86400s; /2 si pasó de 2000 ids).
     *    Con ancho 1s y aún >2000, esa slice se pagina COMPLETA (guarda de 100 páginas).
     *  - Dentro de una slice los ids van oldest-first (Gmail da newest-first). Dentro de un mismo segundo el
     *    orden es indeterminado; no importa para el cursor porque lo no procesado se relista y es desconocido.
     *  - `conocidos` se consulta en chunks de <=1000 y se acumulan los desconocidos (deduplicados).
     *  - Al superar `max` desconocidos se corta: ventanaCompleta=false, cotaSuperior=hi (informativa).
     *  - Guarda de 500 slices por llamada: si se excede, lanza (nunca falla en silencio).
     */
    async listarNuevos({ desde, max, conocidos }) {
      if (!Number.isInteger(max) || max <= 0) throw new Error(`listarNuevos: max inválido (${max})`);
      const inicio = ahora();
      const inicioSeg = Math.floor(inicio.getTime() / 1000);
      let lo = Math.floor(desde.getTime() / 1000) - MARGEN_SEGURIDAD_SEGUNDOS;
      let ancho = ANCHO_INICIAL_SEG;
      let slices = 0;

      const vistos = new Set<string>();
      const desconocidos: string[] = [];

      while (lo <= inicioSeg) {
        if (++slices > MAX_SLICES_POR_LLAMADA) {
          throw new Error(`listarNuevos: se superaron ${MAX_SLICES_POR_LLAMADA} slices en una llamada (cursor demasiado viejo)`);
        }
        const hi = Math.min(lo + ancho, inicioSeg + 1);
        const q = construirQuerySlice(lo, hi);
        const r = await listarSlice(q, ancho > 1 ? TOPE_IDS_SLICE : null);
        if (r.excedido) {
          ancho = Math.max(1, Math.floor(ancho / 2));
          continue;
        }

        const nuevos: string[] = [];
        for (const id of r.ids.reverse()) {
          if (!vistos.has(id)) {
            vistos.add(id);
            nuevos.push(id);
          }
        }
        for (let i = 0; i < nuevos.length; i += CHUNK_CONOCIDOS) {
          const chunk = nuevos.slice(i, i + CHUNK_CONOCIDOS);
          const conocidosSet = await conocidos(chunk);
          for (const id of chunk) if (!conocidosSet.has(id)) desconocidos.push(id);
        }

        if (desconocidos.length > max) {
          return {
            ids: desconocidos.slice(0, max),
            ventanaCompleta: false,
            cotaSuperior: new Date(Math.min(hi * 1000, inicio.getTime())),
            hayMas: true,
          };
        }
        lo = hi;
        if (r.ids.length < SLICE_CHICA && ancho < ANCHO_MAX_SEG) ancho = Math.min(ancho * 2, ANCHO_MAX_SEG);
      }

      return { ids: desconocidos, ventanaCompleta: true, cotaSuperior: inicio, hayMas: false };
    },

    async obtener(id) {
      const { data } = await messages.get({ userId: "me", id, format: "full" });
      return mapearMensaje(data);
    },

    async enviar({ raw, threadId }) {
      const { data } = await messages.send({ userId: "me", requestBody: { raw, threadId } });
      if (!data.id) throw new Error("Gmail no devolvió id al enviar el mensaje");
      return { id: data.id };
    },

    async descargarAdjunto(messageId, adjunto, { maxBytes }) {
      if (adjunto.tamano > 0 && adjunto.tamano > maxBytes) throw new AdjuntoDemasiadoGrandeError(adjunto.tamano, maxBytes);
      let base64url: string;
      let declarado: number | null = null;
      if (adjunto.data) {
        base64url = adjunto.data;
      } else if (adjunto.attachmentId) {
        const { data } = await messages.attachments.get({ userId: "me", messageId, id: adjunto.attachmentId });
        if (!data.data) throw new Error("Gmail no devolvió data para el adjunto");
        base64url = data.data;
        if (typeof data.size === "number" && data.size > 0) declarado = data.size;
      } else {
        throw new Error("el adjunto no tiene ni data ni attachmentId");
      }
      const bytes = Buffer.from(base64url, "base64url");
      // Buffer.from con basura NO lanza: devuelve vacío o truncado. Vacío, o más corto que lo declarado por Gmail
      // (truncado), es corrupto; más largo que lo declarado se acepta (la semántica de `size` no está verificada en vivo).
      if (bytes.length === 0 || (declarado !== null && bytes.length < declarado)) {
        throw new AdjuntoCorruptoError(bytes.length, declarado);
      }
      if (bytes.length > maxBytes) throw new AdjuntoDemasiadoGrandeError(bytes.length, maxBytes);
      return bytes;
    },
  };
}

/**
 * Timeout por request. `google.gmail({ version, auth, timeout })`: `timeout` es `GaxiosOptions.timeout` (ms,
 * "No timeout by default"), heredado por GlobalOptions y mezclado en cada llamada (googleapis-common apirequest).
 * Al vencer, gaxios lanza un error con `code = 'TimeoutError'`, que `clasificarError` trata como transitorio.
 */
export const TIMEOUT_REQUEST_MS = 30_000;

export function opcionesGmail(auth: InstanceType<typeof google.auth.OAuth2>) {
  return { version: "v1" as const, auth, timeout: TIMEOUT_REQUEST_MS };
}

/**
 * El refresh del token usa el transporter del OAuth2Client, que NO hereda el timeout de `google.gmail({timeout})`
 * (gaxios no tiene timeout por defecto). `AuthClientOptions.transporterOptions` (GaxiosOptions) se pasa al Gaxios
 * interno, por eso el timeout va ahí.
 */
export function opcionesOAuth(g: Pick<NonNullable<Config["gmail"]>, "clientId" | "clientSecret">) {
  return { clientId: g.clientId, clientSecret: g.clientSecret, transporterOptions: { timeout: TIMEOUT_REQUEST_MS } };
}

/** Cliente real con OAuth2 + refresh token. Wrapper mínimo, sin lógica (no se testea unitariamente). */
export function crearGmailClientDesdeConfig(gmail: NonNullable<Config["gmail"]>): GmailClientMinimo {
  const auth = new google.auth.OAuth2(opcionesOAuth(gmail));
  auth.setCredentials({ refresh_token: gmail.refreshToken });
  return google.gmail(opcionesGmail(auth));
}
