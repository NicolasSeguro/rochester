import { sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import type { ResultadoPlanilla } from "./planilla.js";

export type ResultadoPersistir = {
  proveedoresNuevos: number;
  proveedoresActualizados: number;
  autorizacionesNuevas: number;
  autorizacionesActualizadas: number;
};

/**
 * Upsert del padrón de UNA empresa. Idempotente.
 * - proveedor: conflicto por (tenant, empresa, codigo, lower(nombre))
 * - remitentes: se reemplazan por proveedor (la planilla es la fuente)
 * - autorizaciones Gate 0: upsert por email; `activo` no se toca
 */
export async function persistirPadron(
  db: Db,
  input: { tenantId: string; empresaId: string; padron: ResultadoPlanilla },
): Promise<ResultadoPersistir> {
  const r: ResultadoPersistir = {
    proveedoresNuevos: 0,
    proveedoresActualizados: 0,
    autorizacionesNuevas: 0,
    autorizacionesActualizadas: 0,
  };

  await db.transaction(async (tx) => {
    for (const p of input.padron.proveedores) {
      const filas = (await tx.execute(sql`
        insert into proveedores (tenant_id, empresa_id, codigo, cuit, nombre, email_autorizacion, activo, actualizado_en)
        values (${input.tenantId}, ${input.empresaId}, ${p.codigo}, ${p.cuit}, ${p.nombre}, ${p.emailProveedor}, true, now())
        on conflict (tenant_id, empresa_id, codigo, lower(nombre)) do update set
          cuit = excluded.cuit,
          email_autorizacion = excluded.email_autorizacion,
          actualizado_en = now()
        returning id, (xmax = 0) as insertada
      `)) as unknown as { id: string; insertada: boolean }[];
      const fila = filas[0];
      if (!fila) throw new Error(`No se pudo upsert del proveedor ${p.nombre}`);
      if (fila.insertada) r.proveedoresNuevos++;
      else r.proveedoresActualizados++;

      await tx.execute(sql`delete from proveedor_remitentes where proveedor_id = ${fila.id}::uuid`);
      for (const email of p.emailsInternos) {
        await tx.execute(sql`
          insert into proveedor_remitentes (tenant_id, empresa_id, proveedor_id, email, origen)
          values (${input.tenantId}, ${input.empresaId}, ${fila.id}::uuid, ${email}, 'interno')
        `);
      }
      if (p.emailProveedor) {
        await tx.execute(sql`
          insert into proveedor_remitentes (tenant_id, empresa_id, proveedor_id, email, origen)
          values (${input.tenantId}, ${input.empresaId}, ${fila.id}::uuid, ${p.emailProveedor}, 'proveedor')
        `);
      }
    }

    const cuentas = [
      ...input.padron.emailsInternos.map((email) => ({ email, nombre: email, rubro: "interno" })),
      ...input.padron.emailsProveedor.map((email) => ({ email, nombre: email, rubro: "proveedor" })),
    ];
    const vistos = new Set<string>();
    for (const c of cuentas) {
      if (vistos.has(c.email)) continue;
      vistos.add(c.email);
      const filas = (await tx.execute(sql`
        insert into autorizaciones (tenant_id, nombre, email, rubro)
        values (${input.tenantId}, ${c.nombre}, ${c.email}, ${c.rubro})
        on conflict (tenant_id, lower(email)) do update set
          nombre = excluded.nombre,
          rubro = coalesce(excluded.rubro, autorizaciones.rubro)
        returning (xmax = 0) as insertada
      `)) as unknown as { insertada: boolean }[];
      if (filas[0]?.insertada) r.autorizacionesNuevas++;
      else r.autorizacionesActualizadas++;
    }
  });

  return r;
}
