import type { SQL } from "drizzle-orm";
import { errorOtroTenantFactura, type FacturaDeMensaje, type FacturasRepo, type ResultadoGuardar } from "./repo.js";
import { sqlCargarEmpresas, sqlExisteCae, sqlFacturasDeMensaje, sqlInsertarControles, sqlInsertarFactura } from "./sql.js";

/** Lo único que necesitamos de `db`: ejecutar SQL y recibir filas. `db.execute` y una transacción lo satisfacen. */
export interface Ejecutor {
  execute(q: SQL): PromiseLike<ArrayLike<Record<string, unknown>>>;
}

/** `db.transaction(async (tx) => ...)` de drizzle: si el callback lanza, hace rollback y propaga el error. */
export interface EjecutorTx extends Ejecutor {
  transaction<T>(fn: (tx: Ejecutor) => Promise<T>): Promise<T>;
}

const filas = async (e: Ejecutor, q: SQL) => Array.from(await e.execute(q));

/**
 * Implementación Postgres. Los errores del driver se propagan tal cual (el llamador usa sanitizarError antes de
 * loguear o persistir: el mensaje de drizzle arrastra SQL y params, que incluyen datos de la factura).
 */
export function crearFacturasRepoDrizzle(db: EjecutorTx): FacturasRepo {
  return {
    async cargarEmpresas(tenantId) {
      const rs = await filas(db, sqlCargarEmpresas(tenantId));
      return rs.map((r) => ({ id: String(r.id), cuit: (r.cuit as string | null) ?? null }));
    },

    async existeCae(tenantId, cae) {
      return (await filas(db, sqlExisteCae(tenantId, cae))).length > 0;
    },

    async guardarFacturas(tenantId, items) {
      if (items.some((i) => i.tenantId !== tenantId)) throw errorOtroTenantFactura();
      const vacio: ResultadoGuardar = { insertadas: [], duplicadas: [] };
      if (items.length === 0) return vacio;

      return db.transaction(async (tx) => {
        const r: ResultadoGuardar = { insertadas: [], duplicadas: [] };
        for (const item of items) {
          const [fila] = await filas(tx, sqlInsertarFactura(item));
          if (!fila) {
            // `do nothing` sin fila: solo ocurre por conflicto de clave_dedup (las filas con clave null siempre insertan).
            if (item.claveDedup !== null) r.duplicadas.push({ claveDedup: item.claveDedup });
            continue;
          }
          const id = String(fila.id);
          r.insertadas.push({ id, claveDedup: item.claveDedup });
          if (item.controles.length > 0) await tx.execute(sqlInsertarControles(tenantId, id, item.controles));
        }
        return r;
      });
    },

    async facturasDeMensaje(tenantId, mensajeId) {
      const rs = await filas(db, sqlFacturasDeMensaje(tenantId, mensajeId));
      return rs.map(
        (r): FacturaDeMensaje => ({
          id: String(r.id),
          estado: r.estado as FacturaDeMensaje["estado"],
          causal: (r.causal as string | null) ?? null,
          claveDedup: (r.clave_dedup as string | null) ?? null,
        }),
      );
    },
  };
}
