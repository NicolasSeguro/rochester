import { google } from "googleapis";
import type { Config } from "../config.js";
import { mapearMensaje, type MensajeApi } from "./mapear-mensaje.js";
import type { GmailPort } from "./port.js";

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
    };
  };
}

/**
 * Margen que se resta a `desde`. `after:` de Gmail trabaja en segundos y puede haber
 * desfasaje entre el reloj local y la fecha interna del mensaje; mejor re-listar una
 * ventana de más (la idempotencia por gmailMessageId en DB absorbe el solape)
 * que perder un mail en el borde.
 */
export const MARGEN_SEGURIDAD_SEGUNDOS = 300;

export function construirQueryListado(desde: Date | null): string {
  if (!desde) return "-from:me";
  const segundos = Math.floor(desde.getTime() / 1000) - MARGEN_SEGURIDAD_SEGUNDOS;
  return `after:${segundos} -from:me`;
}

export function crearGmailPort(client: GmailClientMinimo): GmailPort {
  const messages = client.users.messages;
  return {
    /**
     * Gmail lista del más nuevo al más viejo. Se toman hasta `max` ids (los más nuevos de la
     * ventana) y se devuelven invertidos. Si la ventana tiene más de `max` mensajes, los más
     * viejos quedan fuera: el caller debe dimensionar `max` según la ventana.
     */
    async listarNuevos({ desde, max }) {
      if (max <= 0) return [];
      const q = construirQueryListado(desde);
      const ids: string[] = [];
      let pageToken: string | undefined;
      do {
        const { data } = await messages.list({
          userId: "me",
          labelIds: ["INBOX"],
          q,
          maxResults: max - ids.length,
          pageToken,
        });
        for (const m of data.messages ?? []) {
          if (m.id && ids.length < max) ids.push(m.id);
        }
        pageToken = ids.length < max ? (data.nextPageToken ?? undefined) : undefined;
      } while (pageToken);
      return ids.reverse();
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
  };
}

/** Cliente real con OAuth2 + refresh token. Wrapper mínimo, sin lógica (no se testea unitariamente). */
export function crearGmailClientDesdeConfig(gmail: NonNullable<Config["gmail"]>): GmailClientMinimo {
  const auth = new google.auth.OAuth2(gmail.clientId, gmail.clientSecret);
  auth.setCredentials({ refresh_token: gmail.refreshToken });
  return google.gmail({ version: "v1", auth });
}
