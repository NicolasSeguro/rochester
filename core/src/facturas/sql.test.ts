import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { filaDePrueba } from "./repo-contrato.js";
import {
  sqlBloquearMensaje,
  sqlCargarEmpresas,
  sqlCargarProveedores,
  sqlExisteCae,
  sqlFacturasDeMensaje,
  sqlHayFacturasDeMensaje,
  sqlInsertarControles,
  sqlInsertarFactura,
} from "./sql.js";

const compilar = (q: SQL) => new PgDialect().sqlToQuery(q);
const norm = (s: string) => s.replace(/\s+/g, " ").trim();

describe("sql de facturas", () => {
  it("cargarEmpresas: acotado al tenant y a las activas", () => {
    const { sql, params } = compilar(sqlCargarEmpresas("t1"));
    expect(norm(sql)).toBe("select id, cuit from empresas where tenant_id = $1 and activo = true order by creado_en, id");
    expect(params).toEqual(["t1"]);
  });

  it("cargarProveedores: padrón activo del tenant con emails agregados", () => {
    const { sql, params } = compilar(sqlCargarProveedores("t1"));
    expect(sql).toContain("from proveedores p");
    expect(sql).toContain("proveedor_remitentes");
    expect(sql).toContain("p.activo = true");
    expect(params).toEqual(["t1"]);
  });

  it("existeCae: tenant + cae como parámetros, con limit 1", () => {
    const { sql, params } = compilar(sqlExisteCae("t1", "123"));
    expect(norm(sql)).toBe("select 1 as existe from facturas where tenant_id = $1 and cae = $2 limit 1");
    expect(params).toEqual(["t1", "123"]);
  });

  it("insertarFactura: on conflict con el predicado parcial, do nothing, returning id", () => {
    const f = filaDePrueba("t1", { empresaId: "e1" });
    const { sql, params } = compilar(sqlInsertarFactura(f));
    const t = norm(sql);
    expect(t).toContain("insert into facturas (tenant_id, mensaje_id, canal, remitente, empresa_id, proveedor_id, clave_dedup, tipo, punta_venta, numero, cae, fecha_emision, fecha_vencimiento, neto, iva, total, moneda, estado, causal, raw_json)");
    expect(t).toContain("on conflict (tenant_id, clave_dedup) where clave_dedup is not null do nothing returning id");
    expect(t).toContain("$12::timestamp, $13::timestamp, $14::numeric, $15::numeric, $16::numeric");
    expect(t).not.toContain("undefined");
    expect(params).toHaveLength(20);
    expect(params).toEqual([
      "t1", "msg-1", "email", "ana@prov.com", "e1", null, "30712345671|factura|A|00004|00012345", "factura A", 4, 12345,
      "12345678901234", "2026-10-01T00:00:00.000Z", null, "100.00", "21.00", "121.00", "ARS",
      "en_espera", "pendiente_validacion_cqr", "{}",
    ]);
  });

  it("insertarFactura: estado y causal viajan como parámetros, nunca interpolados", () => {
    const f = filaDePrueba("t1", { estado: "rechazada", causal: "x'; drop table facturas;--", rawJson: "{\"a\":\"' or 1=1\"}" });
    const { sql, params } = compilar(sqlInsertarFactura(f));
    expect(sql).not.toContain("rechazada");
    expect(sql).not.toContain("drop table");
    expect(sql).not.toContain("or 1=1");
    expect(params).toContain("rechazada");
    expect(params).toContain("x'; drop table facturas;--");
  });

  it("insertarFactura: con campos null los manda como null (sin 'null' en el texto de valores)", () => {
    const f = filaDePrueba("t1", { claveDedup: null, mensajeId: null, fechaEmision: null, neto: null, cae: null });
    const { params } = compilar(sqlInsertarFactura(f));
    expect(params.slice(0, 2)).toEqual(["t1", null]);
    expect(params[6]).toBeNull();
    expect(params[10]).toBeNull();
    expect(params[11]).toBeNull();
    expect(params[13]).toBeNull();
  });

  it("insertarControles: una sola sentencia acotada al tenant vía la factura, con on conflict do nothing", () => {
    const { sql, params } = compilar(
      sqlInsertarControles("t1", "f1", [
        { nombre: "sumas", resultado: "ok", detalle: "d1" },
        { nombre: "cae", resultado: "fail", detalle: "d2" },
      ]),
    );
    const t = norm(sql);
    expect(t).toContain("insert into controles (factura_id, nombre, resultado, detalle)");
    expect(t).toContain("select f.id, v.nombre, v.resultado::resultado_control, v.detalle from facturas f");
    expect(t).toContain("(values ($1, $2, $3), ($4, $5, $6)) as v(nombre, resultado, detalle)");
    expect(t).toContain("where f.id = $7 and f.tenant_id = $8");
    expect(t).toContain("on conflict (factura_id, nombre) do nothing");
    expect(params).toEqual(["sumas", "ok", "d1", "cae", "fail", "d2", "f1", "t1"]);
  });

  it("insertarControles: exige al menos un control", () => {
    expect(() => sqlInsertarControles("t1", "f1", [])).toThrow(/al menos/);
  });

  it("facturasDeMensaje: tenant y mensaje como parámetros", () => {
    const { sql, params } = compilar(sqlFacturasDeMensaje("t1", "m1"));
    expect(norm(sql)).toBe("select id, estado, causal, clave_dedup from facturas where tenant_id = $1 and mensaje_id = $2");
    expect(params).toEqual(["t1", "m1"]);
  });

  it("bloquearMensaje: select ... for update acotado al tenant", () => {
    const { sql, params } = compilar(sqlBloquearMensaje("t1", "m1"));
    expect(norm(sql)).toBe("select id from mensajes_entrantes where id = $1 and tenant_id = $2 for update");
    expect(params).toEqual(["m1", "t1"]);
  });

  it("hayFacturasDeMensaje: existencia por (tenant_id, mensaje_id)", () => {
    const { sql, params } = compilar(sqlHayFacturasDeMensaje("t1", "m1"));
    expect(norm(sql)).toBe("select 1 as existe from facturas where tenant_id = $1 and mensaje_id = $2 limit 1");
    expect(params).toEqual(["t1", "m1"]);
  });

  it("todas las sentencias llevan tenant_id", () => {
    const f = filaDePrueba("t1");
    for (const q of [
      sqlCargarEmpresas("t1"),
      sqlExisteCae("t1", "1"),
      sqlInsertarFactura(f),
      sqlInsertarControles("t1", "f1", f.controles),
      sqlFacturasDeMensaje("t1", "m1"),
      sqlBloquearMensaje("t1", "m1"),
      sqlHayFacturasDeMensaje("t1", "m1"),
    ]) {
      expect(compilar(q).sql).toContain("tenant_id");
    }
  });
});
