import { PgDialect } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { construirUpsertAutorizacion } from "./autorizaciones-sql.js";

const fila = {
  nombre: "Ana",
  email: "ana@example.com",
  whatsapp: null,
  rubro: "Limpieza",
  cc: null,
  topePorFactura: "100.50",
  topeMensual: null,
};

const compilar = () => new PgDialect().sqlToQuery(construirUpsertAutorizacion("tenant-1", fila));

describe("construirUpsertAutorizacion", () => {
  it("usa el índice funcional (tenant_id, lower(email)) como target del conflicto", () => {
    const { sql } = compilar();
    expect(sql).toContain("on conflict (tenant_id, lower(email))");
    expect(sql).not.toContain("undefined");
  });

  it("conserva el valor guardado cuando la celda viene vacía (coalesce) y sobrescribe nombre", () => {
    const { sql } = compilar();
    for (const col of ["whatsapp", "rubro", "cc", "tope_por_factura", "tope_mensual"]) {
      expect(sql).toContain(`${col} = coalesce(excluded.${col}, autorizaciones.${col})`);
    }
    expect(sql).toContain("nombre = excluded.nombre");
  });

  it("nunca toca activo en el update", () => {
    const { sql } = compilar();
    const parteUpdate = sql.slice(sql.indexOf("do update set"));
    expect(parteUpdate).not.toContain("activo");
  });

  it("devuelve si la fila fue insertada (xmax = 0) para contar nuevas/actualizadas", () => {
    expect(compilar().sql).toContain("(xmax = 0) as insertada");
  });

  it("parametriza los valores en el orden de las columnas", () => {
    expect(compilar().params).toEqual(["tenant-1", "Ana", "ana@example.com", null, "Limpieza", null, "100.50", null]);
  });
});
