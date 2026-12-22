import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { controles, facturas, mensajesEntrantes } from "./schema.js";

const dir = join(import.meta.dirname, "../../drizzle");
const compact = (s: string) => s.replace(/"/g, "").replace(/\bfacturas\.(clave_dedup|cae)\b/g, "$1").replace(/\s+/g, " ");
const migracion = (marca: string) => {
  const archivos = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const hallada = archivos.map((f) => ({ f, c: readFileSync(join(dir, f), "utf8") })).find((x) => x.c.includes(marca));
  expect(hallada, `falta una migración con ${marca}`).toBeDefined();
  return hallada!;
};
const where = (idx: { config: { where?: unknown } }) =>
  compact(new PgDialect().sqlToQuery(idx.config.where as never).sql);

describe("facturas: dedup, vínculo al mensaje y moneda (schema.ts)", () => {
  const cfg = getTableConfig(facturas);
  const col = (n: string) => cfg.columns.find((c) => c.name === n);

  it("tiene las columnas nuevas, todas nullable", () => {
    for (const n of ["mensaje_id", "clave_dedup", "moneda"]) {
      expect(col(n), n).toBeDefined();
      expect(col(n)!.notNull, n).toBe(false);
    }
  });

  it("mensaje_id es FK a mensajes_entrantes(id)", () => {
    const fk = cfg.foreignKeys.map((f) => f.reference()).find((r) => r.columns.some((c) => c.name === "mensaje_id"));
    expect(fk).toBeDefined();
    expect(getTableConfig(fk!.foreignTable).name).toBe("mensajes_entrantes");
    expect(fk!.foreignColumns.map((c) => c.name)).toEqual(["id"]);
  });

  it("índice único parcial (tenant_id, clave_dedup) WHERE clave_dedup IS NOT NULL", () => {
    const idx = cfg.indexes.find((i) => i.config.name === "facturas_tenant_clave_dedup_uq");
    expect(idx).toBeDefined();
    expect(idx!.config.unique).toBe(true);
    expect(idx!.config.columns.map((c) => (c as { name: string }).name)).toEqual(["tenant_id", "clave_dedup"]);
    expect(where(idx!)).toBe("clave_dedup is not null");
  });

  it("índice NO único parcial (tenant_id, cae) WHERE cae IS NOT NULL", () => {
    const idx = cfg.indexes.find((i) => i.config.name === "facturas_tenant_cae_idx");
    expect(idx).toBeDefined();
    expect(idx!.config.unique).toBe(false);
    expect(idx!.config.columns.map((c) => (c as { name: string }).name)).toEqual(["tenant_id", "cae"]);
    expect(where(idx!)).toBe("cae is not null");
  });

  it("índice por mensaje_id", () => {
    const idx = cfg.indexes.find((i) => i.config.name === "facturas_mensaje_id_idx");
    expect(idx).toBeDefined();
    expect(idx!.config.columns.map((c) => (c as { name: string }).name)).toEqual(["mensaje_id"]);
  });
});

describe("controles: un control por factura (schema.ts)", () => {
  it("índice único (factura_id, nombre)", () => {
    const idx = getTableConfig(controles).indexes.find((i) => i.config.name === "controles_factura_nombre_uq");
    expect(idx).toBeDefined();
    expect(idx!.config.unique).toBe(true);
    expect(idx!.config.columns.map((c) => (c as { name: string }).name)).toEqual(["factura_id", "nombre"]);
  });
});

describe("mensajes_entrantes: resultado de extracción (schema.ts + migración)", () => {
  it("tiene extraccion_resultado (text) y extraccion_resumen (jsonb), ambas nullable", () => {
    const cols = getTableConfig(mensajesEntrantes).columns;
    const r = cols.find((c) => c.name === "extraccion_resultado");
    const s = cols.find((c) => c.name === "extraccion_resumen");
    expect(r?.getSQLType()).toBe("text");
    expect(s?.getSQLType()).toBe("jsonb");
    expect(r!.notNull).toBe(false);
    expect(s!.notNull).toBe(false);
  });

  it("la migración agrega ambas columnas y está en el journal", () => {
    const { f, c } = migracion("extraccion_resultado");
    const sql = compact(c);
    expect(sql).toContain("ALTER TABLE mensajes_entrantes ADD COLUMN extraccion_resultado text");
    expect(sql).toContain("ALTER TABLE mensajes_entrantes ADD COLUMN extraccion_resumen jsonb");
    const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    expect(journal.entries.map((e) => e.tag)).toContain(f.replace(/\.sql$/, ""));
    expect(f).toMatch(/^0004_/);
  });
});

describe("mensajes_entrantes: vista previa de respuesta (schema.ts + migración)", () => {
  it("tiene respuesta_preview (jsonb) nullable", () => {
    const cols = getTableConfig(mensajesEntrantes).columns;
    const c = cols.find((x) => x.name === "respuesta_preview");
    expect(c?.getSQLType()).toBe("jsonb");
    expect(c!.notNull).toBe(false);
  });

  it("la migración agrega la columna y está en el journal", () => {
    const { f, c } = migracion("respuesta_preview");
    expect(compact(c)).toContain("ALTER TABLE mensajes_entrantes ADD COLUMN respuesta_preview jsonb");
    const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    expect(journal.entries.map((e) => e.tag)).toContain(f.replace(/\.sql$/, ""));
    expect(f).toMatch(/^0006_/);
    expect(readdirSync(join(dir, "meta"))).toContain("0006_snapshot.json");
  });
});

describe("migración de facturas", () => {
  const { f, c } = migracion("facturas_tenant_clave_dedup_uq");
  const sql = compact(c);

  it("es una migración nueva y está en el journal", () => {
    expect(f).not.toMatch(/^000[012]_/);
    const journal = JSON.parse(readFileSync(join(dir, "meta/_journal.json"), "utf8")) as { entries: { tag: string }[] };
    expect(journal.entries.map((e) => e.tag)).toContain(f.replace(/\.sql$/, ""));
    expect(readdirSync(join(dir, "meta"))).toContain(`${f.slice(0, 4)}_snapshot.json`);
  });

  it("agrega las columnas, la FK y los índices con su predicado", () => {
    expect(sql).toContain("ALTER TABLE facturas ADD COLUMN mensaje_id uuid");
    expect(sql).toContain("ALTER TABLE facturas ADD COLUMN clave_dedup text");
    expect(sql).toContain("ALTER TABLE facturas ADD COLUMN moneda text");
    expect(sql).toMatch(/ADD CONSTRAINT facturas_mensaje_id_mensajes_entrantes_id_fk FOREIGN KEY \(mensaje_id\) REFERENCES public.mensajes_entrantes\(id\)/);
    expect(sql).toContain("CREATE UNIQUE INDEX facturas_tenant_clave_dedup_uq ON facturas USING btree (tenant_id,clave_dedup) WHERE clave_dedup is not null");
    expect(sql).toContain("CREATE INDEX facturas_tenant_cae_idx ON facturas USING btree (tenant_id,cae) WHERE cae is not null");
    expect(sql).toContain("CREATE INDEX facturas_mensaje_id_idx ON facturas USING btree (mensaje_id)");
    expect(sql).toContain("CREATE UNIQUE INDEX controles_factura_nombre_uq ON controles USING btree (factura_id,nombre)");
  });
});
