import { sql } from "drizzle-orm";
import type { FilaAutorizacion } from "./autorizaciones-csv.js";

/**
 * Upsert por (tenant_id, lower(email)) en SQL crudo: drizzle 0.44 no acepta
 * expresiones en el `target` de onConflictDoUpdate.
 *
 * Reglas de re-importación:
 * - celda vacía (null) => se CONSERVA el valor guardado (coalesce).
 * - nombre es obligatorio => siempre se sobrescribe.
 * - `activo` nunca se toca.
 * Devuelve `insertada` (xmax = 0) para distinguir nuevas de actualizadas.
 */
export function construirUpsertAutorizacion(tenantId: string, f: FilaAutorizacion) {
  return sql`
    insert into autorizaciones
      (tenant_id, nombre, email, whatsapp, rubro, cc, tope_por_factura, tope_mensual)
    values
      (${tenantId}, ${f.nombre}, ${f.email}, ${f.whatsapp}, ${f.rubro}, ${f.cc}, ${f.topePorFactura}, ${f.topeMensual})
    on conflict (tenant_id, lower(email)) do update set
      nombre = excluded.nombre,
      whatsapp = coalesce(excluded.whatsapp, autorizaciones.whatsapp),
      rubro = coalesce(excluded.rubro, autorizaciones.rubro),
      cc = coalesce(excluded.cc, autorizaciones.cc),
      tope_por_factura = coalesce(excluded.tope_por_factura, autorizaciones.tope_por_factura),
      tope_mensual = coalesce(excluded.tope_mensual, autorizaciones.tope_mensual)
    returning (xmax = 0) as insertada
  `;
}
