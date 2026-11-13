import type { EmpresaRef, EstadoDecidido, FilaFacturaConControles } from "../extraccion/decidir-factura.js";

export type { EmpresaRef };

export type FacturaGuardada = { id: string; claveDedup: string | null };
export type FacturaDuplicada = { claveDedup: string };
export type ResultadoGuardar = { insertadas: FacturaGuardada[]; duplicadas: FacturaDuplicada[] };

export type FacturaDeMensaje = {
  id: string;
  estado: EstadoDecidido | "autorizada";
  causal: string | null;
  claveDedup: string | null;
};

export interface FacturasRepo {
  /** Empresas activas del tenant (id + cuit, que hoy puede ser null). Alimenta el control empresa_por_cuit. */
  cargarEmpresas(tenantId: string): Promise<EmpresaRef[]>;
  /** ¿Hay otra factura del tenant con ese CAE (ya normalizado)? Alimenta el control cae_repetido. */
  existeCae(tenantId: string, cae: string): Promise<boolean>;
  /**
   * Idempotente y ATÓMICO por llamada (todo o nada). Por cada item:
   * - con claveDedup: se inserta si no existe (tenant_id, clave_dedup); si existe va a `duplicadas` y NO se tocan sus controles.
   * - con claveDedup null: SIEMPRE se inserta (sin clave no se puede deduplicar; lo marca el control datos_comprobante).
   * Los controles se guardan solo de las facturas realmente insertadas. Lanza si algún item es de otro tenant.
   */
  guardarFacturas(tenantId: string, items: FilaFacturaConControles[]): Promise<ResultadoGuardar>;
  /** Para tests y diagnóstico. */
  facturasDeMensaje(tenantId: string, mensajeId: string): Promise<FacturaDeMensaje[]>;
}

export const errorOtroTenantFactura = () => new Error("guardarFacturas: un item pertenece a otro tenant que el de la llamada");
