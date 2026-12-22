import { sql, type SQL } from "drizzle-orm";
import type { ControlFila, FilaFactura } from "../extraccion/decidir-factura.js";

/**
 * SQL crudo en funciones puras (los tests lo compilan con PgDialect). Todos los valores viajan como parámetros.
 * Los timestamps son `timestamp` sin zona escritos como UTC: ISO + cast `::timestamp` (mismo criterio que mensajes/sql.ts).
 * Los importes ya son strings decimales de 2 decimales: cast `::numeric`, sin pasar por float.
 */

const iso = (d: Date | null) => (d === null ? null : d.toISOString());

export const sqlCargarEmpresas = (tenantId: string): SQL =>
  sql`select id, cuit from empresas where tenant_id = ${tenantId} and activo = true order by creado_en, id`;

export const sqlCargarProveedores = (tenantId: string): SQL => sql`
  select p.id, p.empresa_id, p.cuit, p.nombre, p.codigo,
    coalesce(array_agg(r.email) filter (where r.email is not null), '{}') as emails
  from proveedores p
  left join proveedor_remitentes r on r.proveedor_id = p.id
  where p.tenant_id = ${tenantId} and p.activo = true
  group by p.id, p.empresa_id, p.cuit, p.nombre, p.codigo
  order by p.creado_en, p.id`;

/** `cae = $2` implica `cae is not null`: el planner puede usar el índice parcial facturas_tenant_cae_idx. */
export const sqlExisteCae = (tenantId: string, cae: string): SQL =>
  sql`select 1 as existe from facturas where tenant_id = ${tenantId} and cae = ${cae} limit 1`;

/**
 * Inserta una factura. `on conflict (tenant_id, clave_dedup) where clave_dedup is not null do nothing` infiere el
 * índice único PARCIAL facturas_tenant_clave_dedup_uq (el predicado debe repetirse para que Postgres lo infiera).
 * Una fila con clave_dedup null no cae en el índice parcial: siempre se inserta. Sin fila en `returning` = duplicada.
 */
export const sqlInsertarFactura = (f: FilaFactura): SQL => sql`
  insert into facturas (tenant_id, mensaje_id, canal, remitente, empresa_id, proveedor_id, clave_dedup, tipo, punta_venta, numero, cae, fecha_emision, fecha_vencimiento, neto, iva, total, moneda, estado, causal, raw_json)
  values (${f.tenantId}, ${f.mensajeId}, ${f.canal}, ${f.remitente}, ${f.empresaId}, ${f.proveedorId}, ${f.claveDedup}, ${f.tipo}, ${f.puntoVenta}, ${f.numero}, ${f.cae}, ${iso(f.fechaEmision)}::timestamp, ${iso(f.fechaVencimiento)}::timestamp, ${f.neto}::numeric, ${f.iva}::numeric, ${f.total}::numeric, ${f.moneda}, ${f.estado}, ${f.causal}, ${f.rawJson})
  on conflict (tenant_id, clave_dedup) where clave_dedup is not null do nothing
  returning id`;

/**
 * `controles` no tiene tenant_id: se acota por la factura (`f.id = ... and f.tenant_id = ...`), así un id de otro
 * tenant inserta cero filas. Una sola sentencia para todos los controles de la factura.
 */
export function sqlInsertarControles(tenantId: string, facturaId: string, controles: ControlFila[]): SQL {
  if (controles.length === 0) throw new Error("sqlInsertarControles: se necesita al menos un control");
  const valores = sql.join(controles.map((c) => sql`(${c.nombre}, ${c.resultado}, ${c.detalle})`), sql`, `);
  return sql`
  insert into controles (factura_id, nombre, resultado, detalle)
  select f.id, v.nombre, v.resultado::resultado_control, v.detalle from facturas f,
    (values ${valores}) as v(nombre, resultado, detalle)
  where f.id = ${facturaId} and f.tenant_id = ${tenantId}
  on conflict (factura_id, nombre) do nothing`;
}

/** Orden no especificado a propósito: dentro de una transacción `creado_en` (now()) es igual para todas las filas. */
export const sqlFacturasDeMensaje = (tenantId: string, mensajeId: string): SQL =>
  sql`select id, estado, causal, clave_dedup from facturas where tenant_id = ${tenantId} and mensaje_id = ${mensajeId}`;

/** Lock de fila del mensaje: serializa dos procesos que persisten el mismo mail y prueba que pertenece al tenant. */
export const sqlBloquearMensaje = (tenantId: string, mensajeId: string): SQL =>
  sql`select id from mensajes_entrantes where id = ${mensajeId} and tenant_id = ${tenantId} for update`;

export const sqlHayFacturasDeMensaje = (tenantId: string, mensajeId: string): SQL =>
  sql`select 1 as existe from facturas where tenant_id = ${tenantId} and mensaje_id = ${mensajeId} limit 1`;
