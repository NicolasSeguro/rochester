import type { SQL } from "drizzle-orm";
import {
  CHUNK_CONOCIDOS_REPO,
  errorOtroTenant,
  errorTenantInexistente,
  type EstadoMensaje,
  type MensajesRepo,
} from "./repo.js";
import {
  sqlCargarMaestro,
  sqlConocidos,
  sqlGuardarCursor,
  sqlIncrementarIntentos,
  sqlLeerCursor,
  sqlMarcar,
  sqlRegistrarSiNuevo,
  sqlResolverTenant,
  sqlUltimoRebote,
} from "./sql.js";

/** Lo único que necesitamos de `db`: ejecutar SQL y recibir filas. `db.execute` lo satisface. */
export interface Ejecutor {
  execute(q: SQL): PromiseLike<ArrayLike<Record<string, unknown>>>;
}

/**
 * `timestamp` sin zona: drizzle instala parsers identidad, así que el raw trae string ("2026-03-10 12:00:00.123")
 * que representa UTC. Si algún driver ya entrega Date, se respeta.
 */
function aFecha(v: unknown): Date | null {
  if (v === null || v === undefined) return null;
  if (v instanceof Date) return v;
  const crudo = String(v).trim();
  let iso = crudo.replace(" ", "T");
  if (/[zZ]$/.test(iso) || /[+-]\d{2}:\d{2}$/.test(iso)) {
    // ya trae zona completa
  } else if (/[+-]\d{2}$/.test(iso.slice(10))) {
    iso += ":00"; // "+00" / "+02" -> "+00:00" / "+02:00"
  } else {
    iso += "Z"; // timestamp sin zona = UTC
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) throw new Error(`Timestamp ilegible desde la DB: ${crudo}`);
  return d;
}

const filas = async (e: Ejecutor, q: SQL) => Array.from(await e.execute(q));

/** Implementación Postgres. Toda lectura/escritura de negocio filtra por tenant_id; las operaciones por `id` usan el uuid ya acotado. */
export function crearMensajesRepoDrizzle(db: Ejecutor): MensajesRepo {
  const aFila = (r: Record<string, unknown>) => ({
    id: String(r.id),
    estado: r.estado as EstadoMensaje,
    intentos: Number(r.intentos),
  });

  return {
    async cargarMaestro(tenantId) {
      const rs = await filas(db, sqlCargarMaestro(tenantId));
      return rs.map((r) => ({ email: (r.email as string | null) ?? null, activo: Boolean(r.activo) }));
    },

    async registrarSiNuevo(m) {
      // NOTA: gmail_message_id es único GLOBAL (no por tenant), decisión previa del esquema: con varias casillas
      // por instalación habría que hacerlo único por (tenant_id, gmail_message_id). Hoy el conflicto cruzado lanza.
      // Upsert que rellena huecos; si el conflicto es con otro tenant el WHERE no actualiza y no vuelve fila.
      const [fila] = await filas(db, sqlRegistrarSiNuevo(m));
      if (!fila) throw errorOtroTenant(m.gmailMessageId);
      return aFila(fila);
    },

    async conocidos(tenantId, ids) {
      const resultado = new Set<string>();
      for (let i = 0; i < ids.length; i += CHUNK_CONOCIDOS_REPO) {
        const rs = await filas(db, sqlConocidos(tenantId, ids.slice(i, i + CHUNK_CONOCIDOS_REPO)));
        for (const r of rs) resultado.add(String(r.gmail_message_id));
      }
      return resultado;
    },

    async ultimoReboteA(tenantId, remitente) {
      const [r] = await filas(db, sqlUltimoRebote(tenantId, remitente));
      return aFecha(r?.ultimo);
    },

    async marcar(tenantId, id, cambios) {
      const rs = await filas(db, sqlMarcar(tenantId, id, cambios));
      if (rs.length === 0) throw new Error(`marcar: no actualizó ninguna fila (el mensaje ${id} no existe en ese tenant)`);
    },

    async incrementarIntentos(tenantId, id, error) {
      const [r] = await filas(db, sqlIncrementarIntentos(tenantId, id, error));
      if (!r) throw new Error(`incrementarIntentos: no existe el mensaje ${id} en ese tenant`);
      return Number(r.intentos);
    },

    async leerCursor(tenantId) {
      const [r] = await filas(db, sqlLeerCursor(tenantId));
      return aFecha(r?.ultimo_poll_ok_en);
    },

    async guardarCursor(tenantId, fecha) {
      await db.execute(sqlGuardarCursor(tenantId, fecha));
    },

    async resolverTenantId(slug) {
      const [r] = await filas(db, sqlResolverTenant(slug));
      if (!r) throw errorTenantInexistente(slug);
      return String(r.id);
    },
  };
}
