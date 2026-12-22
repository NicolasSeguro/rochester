import type { EmpresaRef, EstadoDecidido, FilaFacturaConControles, ProveedorRef } from "../extraccion/decidir-factura.js";

export type { EmpresaRef, ProveedorRef };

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
  /** Padrón activo del tenant, con los emails habilitados por proveedor. */
  cargarProveedores(tenantId: string): Promise<ProveedorRef[]>;
  /** ¿Hay otra factura del tenant con ese CAE (ya normalizado)? Alimenta el control cae_repetido. */
  existeCae(tenantId: string, cae: string): Promise<boolean>;
  /**
   * Idempotente y ATÓMICO por llamada (todo o nada). Por cada item:
   * - con claveDedup: se inserta si no existe (tenant_id, clave_dedup); si existe va a `duplicadas` y NO se tocan sus controles.
   * - con claveDedup null: SIEMPRE se inserta (sin clave no se puede deduplicar; lo marca el control datos_comprobante).
   * Los controles se guardan solo de las facturas realmente insertadas. Lanza si algún item es de otro tenant.
   */
  guardarFacturas(tenantId: string, items: FilaFacturaConControles[]): Promise<ResultadoGuardar>;
  /**
   * USAR ESTE desde la integración (procesar-mensaje), no `guardarFacturas`: idempotente a nivel MENSAJE.
   * En una transacción: (1) bloquea la fila del mensaje (`for update`; lanza si no existe en ese tenant),
   * (2) si el mensaje ya tiene facturas devuelve `yaPersistido: true` sin insertar nada, (3) si no, inserta como
   * `guardarFacturas` (dedup por clave entre mensajes distintos) y devuelve `yaPersistido: false`.
   * Esto cubre lo que la clave sola no puede: reintentos de un mismo mail con facturas sin clave o con una clave
   * distinta porque la extracción de la IA no es determinística. `items` vacío es válido (no inserta ni marca nada).
   * Todos los items deben traer el mismo tenantId y mensajeId que la llamada.
   */
  guardarFacturasDeMensaje(
    tenantId: string,
    mensajeId: string,
    items: FilaFacturaConControles[],
  ): Promise<ResultadoGuardar & { yaPersistido: boolean }>;
  /** Para tests y diagnóstico. El orden NO está especificado. */
  facturasDeMensaje(tenantId: string, mensajeId: string): Promise<FacturaDeMensaje[]>;
}

export const errorOtroTenantFactura = () => new Error("guardarFacturas: un item pertenece a otro tenant que el de la llamada");
export const errorItemOtroMensaje = () => new Error("guardarFacturasDeMensaje: un item pertenece a otro mensaje que el de la llamada");
export const errorMensajeInexistente = () => new Error("guardarFacturasDeMensaje: el mensaje no existe en ese tenant");
