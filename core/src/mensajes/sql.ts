import { sql, type SQL } from "drizzle-orm";
import { CHUNK_CONOCIDOS_REPO, MAX_LARGO_ERROR, claveCooldown, type CambiosMensaje, type NuevoMensaje } from "./repo.js";

/**
 * SQL crudo construido en funciones puras (se compilan con PgDialect en los tests).
 * Los timestamps de estas tablas son `timestamp` SIN zona y drizzle los lee/escribe como UTC, por eso las
 * fechas viajan como ISO + cast `::timestamp` y los defaults de tiempo se calculan en UTC.
 */

const AHORA_UTC = sql`(now() at time zone 'utc')`;
const iso = (d: Date) => d.toISOString();

export const sqlCargarMaestro = (tenantId: string): SQL =>
  sql`select lower(email) as email, activo from autorizaciones where tenant_id = ${tenantId} order by creado_en, id`;

export const sqlResolverTenant = (slug: string): SQL => sql`select id from tenants where slug = ${slug}`;

export const sqlRegistrarSiNuevo = (m: NuevoMensaje): SQL => sql`
  insert into mensajes_entrantes (tenant_id, gmail_message_id, gmail_thread_id, remitente, asunto)
  values (${m.tenantId}, ${m.gmailMessageId}, ${m.threadId}, ${m.remitente}, ${m.asunto})
  on conflict (gmail_message_id) do update set
    remitente = coalesce(mensajes_entrantes.remitente, excluded.remitente),
    asunto = coalesce(mensajes_entrantes.asunto, excluded.asunto),
    gmail_thread_id = coalesce(nullif(mensajes_entrantes.gmail_thread_id, ''), excluded.gmail_thread_id)
  where mensajes_entrantes.tenant_id = excluded.tenant_id
  returning id, estado, intentos`;

/** El llamador garantiza <= CHUNK_CONOCIDOS_REPO ids y > 0. */
export function sqlConocidos(tenantId: string, ids: string[]): SQL {
  if (ids.length === 0 || ids.length > CHUNK_CONOCIDOS_REPO) {
    throw new Error(`sqlConocidos: se esperan 1..${CHUNK_CONOCIDOS_REPO} ids (llegaron ${ids.length})`);
  }
  const lista = sql.join(ids.map((id) => sql`${id}`), sql`, `);
  return sql`select gmail_message_id from mensajes_entrantes
    where tenant_id = ${tenantId}
      and gmail_message_id in (${lista})
      and estado in ('aceptado', 'rebotado', 'ignorado', 'error')`;
}

export const sqlUltimoRebote = (tenantId: string, remitente: string): SQL =>
  sql`select max(rebote_enviado_en) as ultimo from mensajes_entrantes
    where tenant_id = ${tenantId}
      and regexp_replace(lower(remitente), '\\+[^@]*@', '@') = ${claveCooldown(remitente)}
      and rebote_enviado_en is not null`;

export function sqlMarcar(tenantId: string, id: string, c: CambiosMensaje): SQL {
  const sets: SQL[] = [];
  if (c.estado !== undefined) sets.push(sql`estado = ${c.estado}`);
  if (c.causal !== undefined) sets.push(c.causal === null ? sql`causal = null` : sql`causal = ${c.causal}`);
  if (c.motivoIgnorado !== undefined) {
    sets.push(c.motivoIgnorado === null ? sql`motivo_ignorado = null` : sql`motivo_ignorado = ${c.motivoIgnorado}`);
  }
  if (c.reboteEnviadoEn !== undefined) {
    sets.push(
      c.reboteEnviadoEn === null
        ? sql`rebote_enviado_en = null`
        : sql`rebote_enviado_en = ${iso(c.reboteEnviadoEn)}::timestamp`,
    );
  }
  if (c.error !== undefined) {
    sets.push(c.error === null ? sql`error = null` : sql`error = ${c.error.slice(0, MAX_LARGO_ERROR)}`);
  }
  if (c.extraccionResultado !== undefined) {
    sets.push(c.extraccionResultado === null ? sql`extraccion_resultado = null` : sql`extraccion_resultado = ${c.extraccionResultado}`);
  }
  if (c.extraccionResumen !== undefined) {
    // jsonb: se manda como string JSON + cast explícito (no se depende de la inferencia del driver).
    sets.push(
      c.extraccionResumen === null
        ? sql`extraccion_resumen = null`
        : sql`extraccion_resumen = ${JSON.stringify(c.extraccionResumen)}::jsonb`,
    );
  }
  if (c.respuestaPreview !== undefined) {
    sets.push(
      c.respuestaPreview === null
        ? sql`respuesta_preview = null`
        : sql`respuesta_preview = ${JSON.stringify(c.respuestaPreview)}::jsonb`,
    );
  }
  sets.push(sql`actualizado_en = ${AHORA_UTC}`);
  return sql`update mensajes_entrantes set ${sql.join(sets, sql`, `)} where id = ${id} and tenant_id = ${tenantId} returning id`;
}

export const sqlIncrementarIntentos = (tenantId: string, id: string, error: string): SQL =>
  sql`update mensajes_entrantes
    set intentos = intentos + 1, error = ${error.slice(0, MAX_LARGO_ERROR)}, actualizado_en = ${AHORA_UTC}
    where id = ${id} and tenant_id = ${tenantId}
    returning intentos`;

export const sqlLeerCursor = (tenantId: string): SQL =>
  sql`select ultimo_poll_ok_en from sync_state where tenant_id = ${tenantId} and fuente = 'gmail'`;

export const sqlGuardarCursor = (tenantId: string, fecha: Date): SQL => sql`
  insert into sync_state (tenant_id, fuente, ultimo_poll_ok_en)
  values (${tenantId}, 'gmail', ${iso(fecha)}::timestamp)
  on conflict (tenant_id, fuente) do update set
    ultimo_poll_ok_en = greatest(sync_state.ultimo_poll_ok_en, excluded.ultimo_poll_ok_en),
    actualizado_en = ${AHORA_UTC}`;
