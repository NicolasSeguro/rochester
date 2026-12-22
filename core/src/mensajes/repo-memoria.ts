import { randomUUID } from "node:crypto";
import type { EntradaMaestro } from "../gate/evaluar-remitente.js";
import {
  MAX_LARGO_ERROR,
  claveCooldown,
  errorOtroTenant,
  errorTenantInexistente,
  esTerminal,
  type CambiosMensaje,
  type EstadoMensaje,
  type MensajesRepo,
  type RespuestaPreview,
} from "./repo.js";

export type FilaMensaje = {
  id: string;
  tenantId: string;
  gmailMessageId: string;
  threadId: string;
  remitente: string | null;
  asunto: string | null;
  estado: EstadoMensaje;
  causal: string | null;
  motivoIgnorado: string | null;
  reboteEnviadoEn: Date | null;
  intentos: number;
  error: string | null;
  extraccionResultado: string | null;
  extraccionResumen: Record<string, unknown> | null;
  respuestaPreview: RespuestaPreview | null;
};

export type MensajesRepoMemoria = MensajesRepo & {
  /** Solo para tests: inspección de la fila por gmailMessageId. */
  fila(gmailMessageId: string): FilaMensaje | undefined;
  filas(): FilaMensaje[];
};

/** Implementación en memoria con la misma semántica que la de Postgres (la usan los tests). */
export function crearMensajesRepoMemoria(
  semilla: { tenants?: Record<string, string>; maestro?: Record<string, EntradaMaestro[]> } = {},
): MensajesRepoMemoria {
  const porGmailId = new Map<string, FilaMensaje>();
  const porId = new Map<string, FilaMensaje>();
  const cursores = new Map<string, Date>();
  const tenants = semilla.tenants ?? {};
  const maestro = semilla.maestro ?? {};

  const porIdOError = (tenantId: string, id: string) => {
    const f = porId.get(id);
    if (!f || f.tenantId !== tenantId) throw new Error(`no existe el mensaje ${id} en ese tenant`);
    return f;
  };

  return {
    async cargarMaestro(tenantId) {
      return (maestro[tenantId] ?? []).map((m) => ({ email: m.email?.toLowerCase() ?? null, activo: m.activo }));
    },

    async registrarSiNuevo(m) {
      const existente = porGmailId.get(m.gmailMessageId);
      if (existente) {
        if (existente.tenantId !== m.tenantId) throw errorOtroTenant(m.gmailMessageId);
        // Mismo upsert que en SQL: solo rellena huecos.
        existente.remitente ??= m.remitente;
        existente.asunto ??= m.asunto;
        if (!existente.threadId) existente.threadId = m.threadId;
        return { id: existente.id, estado: existente.estado, intentos: existente.intentos };
      }
      const fila: FilaMensaje = {
        id: randomUUID(),
        tenantId: m.tenantId,
        gmailMessageId: m.gmailMessageId,
        threadId: m.threadId,
        remitente: m.remitente,
        asunto: m.asunto,
        estado: "pendiente",
        causal: null,
        motivoIgnorado: null,
        reboteEnviadoEn: null,
        intentos: 0,
        error: null,
        extraccionResultado: null,
        extraccionResumen: null,
        respuestaPreview: null,
      };
      porGmailId.set(fila.gmailMessageId, fila);
      porId.set(fila.id, fila);
      return { id: fila.id, estado: fila.estado, intentos: fila.intentos };
    },

    async conocidos(tenantId, ids) {
      const r = new Set<string>();
      for (const id of ids) {
        const f = porGmailId.get(id);
        if (f && f.tenantId === tenantId && esTerminal(f.estado)) r.add(id);
      }
      return r;
    },

    async ultimoReboteA(tenantId, remitente) {
      let max: Date | null = null;
      for (const f of porId.values()) {
        if (f.tenantId !== tenantId || f.remitente === null || claveCooldown(f.remitente) !== claveCooldown(remitente) || !f.reboteEnviadoEn) continue;
        if (!max || f.reboteEnviadoEn > max) max = f.reboteEnviadoEn;
      }
      return max;
    },

    async marcar(tenantId, id, c: CambiosMensaje) {
      const f = porIdOError(tenantId, id);
      if (c.estado !== undefined) f.estado = c.estado;
      if (c.causal !== undefined) f.causal = c.causal;
      if (c.motivoIgnorado !== undefined) f.motivoIgnorado = c.motivoIgnorado;
      if (c.reboteEnviadoEn !== undefined) f.reboteEnviadoEn = c.reboteEnviadoEn;
      if (c.extraccionResultado !== undefined) f.extraccionResultado = c.extraccionResultado;
      if (c.extraccionResumen !== undefined) f.extraccionResumen = c.extraccionResumen;
      if (c.respuestaPreview !== undefined) f.respuestaPreview = c.respuestaPreview;
      if (c.error !== undefined) f.error = c.error === null ? null : c.error.slice(0, MAX_LARGO_ERROR);
    },

    async incrementarIntentos(tenantId, id, error) {
      const f = porIdOError(tenantId, id);
      f.intentos += 1;
      f.error = error.slice(0, MAX_LARGO_ERROR);
      return f.intentos;
    },

    async leerCursor(tenantId) {
      return cursores.get(tenantId) ?? null;
    },

    async guardarCursor(tenantId, fecha) {
      const actual = cursores.get(tenantId);
      if (!actual || fecha > actual) cursores.set(tenantId, fecha);
    },

    async resolverTenantId(slug) {
      const id = tenants[slug];
      if (!id) throw errorTenantInexistente(slug);
      return id;
    },

    fila: (gmailMessageId) => porGmailId.get(gmailMessageId),
    filas: () => [...porGmailId.values()],
  };
}
