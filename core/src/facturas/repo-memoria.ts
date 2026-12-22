import { randomUUID } from "node:crypto";
import type { ControlFila, FilaFacturaConControles } from "../extraccion/decidir-factura.js";
import { errorItemOtroMensaje, errorMensajeInexistente, errorOtroTenantFactura, type EmpresaRef, type FacturaDeMensaje, type FacturasRepo, type ProveedorRef, type ResultadoGuardar } from "./repo.js";

export type FilaFacturaMemoria = FilaFacturaConControles & { id: string };

export type FacturasRepoMemoria = FacturasRepo & {
  /** Solo tests. */
  controlesDe(facturaId: string): ControlFila[];
  filas(): FilaFacturaMemoria[];
};

/**
 * Implementación en memoria con la misma semántica que Postgres: dedup por (tenant, claveDedup) solo si la clave no
 * es null, controles únicos por (factura, nombre) y llamadas atómicas (se stagea y se confirma al final).
 * `antesDe` es un hook de test para inyectar fallas a mitad de la llamada.
 */
export function crearFacturasRepoMemoria(
  semilla: {
    empresas?: Record<string, EmpresaRef[]>;
    proveedores?: Record<string, ProveedorRef[]>;
    /** ids de mensaje que existen, por tenant. Si se omite, cualquier mensaje "existe". */
    mensajes?: Record<string, string[]>;
    antesDe?: (evento: "factura" | "controles") => void;
  } = {},
): FacturasRepoMemoria {
  const guardadas: FilaFacturaMemoria[] = [];
  const empresas = semilla.empresas ?? {};
  const proveedores = semilla.proveedores ?? {};

  /** Stagea y confirma al final: si algo lanza, no queda nada (atomicidad). */
  function insertar(tenantId: string, items: FilaFacturaConControles[]): ResultadoGuardar {
    const staged: FilaFacturaMemoria[] = [];
    const r: ResultadoGuardar = { insertadas: [], duplicadas: [] };
    const claves = new Set(guardadas.filter((f) => f.tenantId === tenantId && f.claveDedup !== null).map((f) => f.claveDedup));
    for (const item of items) {
      semilla.antesDe?.("factura");
      if (item.claveDedup !== null && claves.has(item.claveDedup)) {
        r.duplicadas.push({ claveDedup: item.claveDedup });
        continue;
      }
      if (item.claveDedup !== null) claves.add(item.claveDedup);
      semilla.antesDe?.("controles");
      const vistos = new Set<string>();
      const controles = item.controles.filter((c) => !vistos.has(c.nombre) && vistos.add(c.nombre));
      const fila: FilaFacturaMemoria = { ...item, controles, id: randomUUID() };
      staged.push(fila);
      r.insertadas.push({ id: fila.id, claveDedup: item.claveDedup });
    }
    guardadas.push(...staged); // commit
    return r;
  }

  return {
    async cargarEmpresas(tenantId) {
      return (empresas[tenantId] ?? []).map((e) => ({ ...e }));
    },

    async cargarProveedores(tenantId) {
      return (proveedores[tenantId] ?? []).map((p) => ({ ...p, emails: [...p.emails] }));
    },

    async existeCae(tenantId, cae) {
      return guardadas.some((f) => f.tenantId === tenantId && f.cae === cae);
    },

    async guardarFacturas(tenantId, items) {
      if (items.some((i) => i.tenantId !== tenantId)) throw errorOtroTenantFactura();
      return insertar(tenantId, items);
    },

    // Sin awaits entre el chequeo y el commit: equivale al lock de fila de Postgres (llamadas concurrentes se serializan).
    async guardarFacturasDeMensaje(tenantId, mensajeId, items) {
      if (items.some((i) => i.tenantId !== tenantId)) throw errorOtroTenantFactura();
      if (items.some((i) => i.mensajeId !== mensajeId)) throw errorItemOtroMensaje();
      if (semilla.mensajes && !semilla.mensajes[tenantId]?.includes(mensajeId)) throw errorMensajeInexistente();
      if (guardadas.some((f) => f.tenantId === tenantId && f.mensajeId === mensajeId)) {
        return { yaPersistido: true, insertadas: [], duplicadas: [] };
      }
      return { yaPersistido: false, ...insertar(tenantId, items) };
    },

    async facturasDeMensaje(tenantId, mensajeId) {
      return guardadas
        .filter((f) => f.tenantId === tenantId && f.mensajeId === mensajeId)
        .map((f): FacturaDeMensaje => ({ id: f.id, estado: f.estado, causal: f.causal, claveDedup: f.claveDedup }));
    },

    controlesDe: (facturaId) => guardadas.find((f) => f.id === facturaId)?.controles ?? [],
    filas: () => [...guardadas],
  };
}
