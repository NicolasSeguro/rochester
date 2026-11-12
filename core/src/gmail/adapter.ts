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

/** `antesDeSegundos` (opcional) agrega `before:` para acotar la ventana por arriba. */
export function construirQueryListado(
  desde: Date,
  antesDeSegundos?: number | null,
  margenSegundos: number = MARGEN_SEGURIDAD_SEGUNDOS,
): string {
  const segundos = Math.floor(desde.getTime() / 1000) - margenSegundos;
  const antes = antesDeSegundos == null ? "" : ` before:${antesDeSegundos}`;
  return `after:${segundos}${antes} -from:me`;
}

/**
 * Margen reducido para el caso patológico de backlog > TOPE: si la sub-ventana más vieja cae entera
 * dentro del margen (solo ya-procesados), no habría progreso; se relista sin el margen grande.
 * 1s cubre los empates de segundo (after: no es inclusivo).
 */
export const MARGEN_MINIMO_SEGUNDOS = 1;

const POR_PAGINA = 500;
/** Tope de ids por ventana. Si se supera, la ventana se achica (no se rechaza). */
export const TOPE_IDS_VENTANA = 2000;
const MAX_PAGINAS_POR_QUERY = 100;
const MAX_ITERACIONES_ACHICADO = 10;

export function crearGmailPort(client: GmailClientMinimo, ahora: () => Date = () => new Date()): GmailPort {
  const messages = client.users.messages;

  /** Ids de la query, newest-first. Corta en TOPE+1 y marca `excedido`. */
  async function listarVentana(q: string): Promise<{ ids: string[]; excedido: boolean }> {
    const ids: string[] = [];
    let pageToken: string | undefined;
    let paginas = 0;
    do {
      if (++paginas > MAX_PAGINAS_POR_QUERY) {
        throw new Error(`listarNuevos: se superaron ${MAX_PAGINAS_POR_QUERY} páginas para una misma consulta`);
      }
      const { data } = await messages.list({ userId: "me", labelIds: ["INBOX"], q, maxResults: POR_PAGINA, pageToken });
      for (const m of data.messages ?? []) if (m.id) ids.push(m.id);
      if (ids.length > TOPE_IDS_VENTANA) return { ids: ids.slice(0, TOPE_IDS_VENTANA + 1), excedido: true };
      pageToken = data.nextPageToken ?? undefined;
    } while (pageToken);
    return { ids, excedido: false };
  }

  return {
    /**
     * Ver el contrato y la regla de cursor en port.ts. Resumen del algoritmo:
     *  1. Lista la ventana [desde - margen, ahora]. Si tiene más de TOPE ids, toma el más viejo de los
     *     TOPE+1 más nuevos, pone una cota superior justo encima (`before:` = ceil(seg)+1, así los del
     *     mismo segundo quedan adentro) y relista la sub-ventana más vieja. Repite hasta que entra.
     *  2. Filtra con `conocidos` ANTES de cortar en `max` (los ya procesados dentro del margen no
     *     desplazan a los nuevos).
     */
    async listarNuevos({ desde, max, conocidos }) {
      if (!Number.isInteger(max) || max <= 0) throw new Error(`listarNuevos: max inválido (${max})`);
      const inicio = ahora();
      let antes: number | null = null;
      let margen = MARGEN_SEGURIDAD_SEGUNDOS;
      let ventana: string[] = [];

      for (let i = 0; ; i++) {
        if (i > MAX_ITERACIONES_ACHICADO) {
          throw new Error(`listarNuevos: la ventana no entró en el tope tras ${MAX_ITERACIONES_ACHICADO} achicados`);
        }
        const r = await listarVentana(construirQueryListado(desde, antes, margen));
        if (!r.excedido) {
          ventana = r.ids;
          break;
        }
        const masViejo = r.ids[r.ids.length - 1]!;
        const { data } = await messages.get({ userId: "me", id: masViejo, format: "minimal" });
        const ms = Number(data.internalDate);
        if (!Number.isFinite(ms)) throw new Error(`listarNuevos: internalDate inválida para ${masViejo}`);
        const nuevaCota = Math.ceil(ms / 1000) + 1;
        if (nuevaCota <= Math.floor(desde.getTime() / 1000)) {
          // La sub-ventana más vieja quedó entera dentro del margen (solo mensajes ya vistos).
          if (margen === MARGEN_MINIMO_SEGUNDOS) {
            throw new Error(
              `listarNuevos: más de ${TOPE_IDS_VENTANA} mensajes en un solo segundo; no se puede achicar más la ventana`,
            );
          }
          margen = MARGEN_MINIMO_SEGUNDOS;
          antes = null;
          continue;
        }
        if (antes !== null && nuevaCota >= antes) {
          // Prácticamente imposible: más de TOPE mensajes dentro de un mismo segundo.
          throw new Error(
            `listarNuevos: más de ${TOPE_IDS_VENTANA} mensajes en un solo segundo; no se puede achicar más la ventana`,
          );
        }
        antes = nuevaCota;
      }

      ventana.reverse(); // Gmail: newest-first -> oldest-first
      const conocidosSet = ventana.length > 0 ? await conocidos(ventana) : new Set<string>();
      const desconocidos = ventana.filter((id) => !conocidosSet.has(id));
      const ventanaCompleta = desconocidos.length <= max;
      const cotaSuperior = antes === null ? inicio : new Date(antes * 1000);
      return {
        ids: desconocidos.slice(0, max),
        ventanaCompleta,
        cotaSuperior,
        hayMas: !ventanaCompleta || cotaSuperior.getTime() < inicio.getTime(),
      };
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
