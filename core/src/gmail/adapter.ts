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

export function construirQueryListado(desde: Date): string {
  const segundos = Math.floor(desde.getTime() / 1000) - MARGEN_SEGURIDAD_SEGUNDOS;
  return `after:${segundos} -from:me`;
}

const POR_PAGINA = 500;
/** Tope duro de ids en una ventana. Si se supera, es un error explícito: nunca se trunca en silencio. */
export const TOPE_IDS_VENTANA = 2000;

export function crearGmailPort(client: GmailClientMinimo): GmailPort {
  const messages = client.users.messages;
  return {
    /**
     * Pagina la ventana COMPLETA (Gmail lista newest-first y no hay otra forma de saber cuáles son
     * las más viejas), la ordena oldest-first y devuelve las `max` más viejas. `hayMas` indica que
     * quedaron mensajes más nuevos en la ventana. Ver la regla de avance del cursor en port.ts.
     */
    async listarNuevos({ desde, max }) {
      if (!Number.isInteger(max) || max <= 0) throw new Error(`listarNuevos: max inválido (${max})`);
      const q = construirQueryListado(desde);
      const ids: string[] = [];
      let pageToken: string | undefined;
      do {
        const { data } = await messages.list({
          userId: "me",
          labelIds: ["INBOX"],
          q,
          maxResults: POR_PAGINA,
          pageToken,
        });
        for (const m of data.messages ?? []) if (m.id) ids.push(m.id);
        if (ids.length > TOPE_IDS_VENTANA) {
          throw new Error(
            `listarNuevos: la ventana supera el tope de ${TOPE_IDS_VENTANA} mensajes; hay que acortar el intervalo de polling o revisar el cursor`,
          );
        }
        pageToken = data.nextPageToken ?? undefined;
      } while (pageToken);
      ids.reverse();
      return { ids: ids.slice(0, max), hayMas: ids.length > max };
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
