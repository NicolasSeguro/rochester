import { randomUUID } from "node:crypto";
import { aplicarRevision } from "./exportar-excel.js";
import type { ResultadoConversion } from "./tipos.js";

/**
 * Memoria del proceso, no una tabla. Los pasajeros no se persisten: la retención
 * todavía no está definida. No loguear el contenido de `resultado`.
 */
export type GrupoGuardado = {
  id: string;
  resultado: ResultadoConversion;
};

export type ResultadoConfirmacion =
  | { ok: true; grupo: GrupoGuardado }
  | { ok: false; motivo: "no_encontrado" }
  | { ok: false; motivo: "no_confirmable"; grupo: GrupoGuardado };

export type RepoGrupos = {
  crear(resultado: ResultadoConversion): GrupoGuardado;
  obtener(id: string): GrupoGuardado | null;
  confirmar(id: string, revisor: string, ahora: Date): ResultadoConfirmacion;
};

export function crearRepoGruposMemoria(): RepoGrupos {
  const grupos = new Map<string, GrupoGuardado>();
  return {
    crear(resultado) {
      const grupo = { id: randomUUID(), resultado };
      grupos.set(grupo.id, grupo);
      return grupo;
    },
    obtener(id) {
      return grupos.get(id) ?? null;
    },
    confirmar(id, revisor, ahora) {
      const actual = grupos.get(id);
      if (!actual) return { ok: false, motivo: "no_encontrado" };
      if (actual.resultado.revision.aprobada && actual.resultado.puedeExportar) {
        return { ok: true, grupo: actual };
      }
      const resultado = aplicarRevision(actual.resultado, {
        aprobada: true,
        revisor: revisor.trim(),
        en: ahora.toISOString(),
      });
      if (!resultado.puedeExportar) return { ok: false, motivo: "no_confirmable", grupo: actual };
      const grupo = { id, resultado };
      grupos.set(id, grupo);
      return { ok: true, grupo };
    },
  };
}
