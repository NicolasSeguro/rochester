import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PgDialect, getTableConfig } from "drizzle-orm/pg-core";
import { describe, expect, it } from "vitest";
import { sqlUltimoRebote } from "../mensajes/sql.js";
import { mensajesEntrantes } from "./schema.js";

const NOMBRE_INDICE = "mensajes_entrantes_cooldown_expr_idx";
const EXPRESION = "regexp_replace(lower(remitente), '\\+[^@]*@', '@')";

/** El planner solo usa un índice por expresión si el texto de la expresión coincide: se compara sin comillas ni prefijo de tabla. */
const normalizar = (s: string) => s.replace(/"/g, "").replace(/\bmensajes_entrantes\./g, "").replace(/\s+/g, " ");

describe("índice por expresión del cooldown", () => {
  it("la consulta de sqlUltimoRebote emite exactamente la expresión del índice", () => {
    const { sql } = new PgDialect().sqlToQuery(sqlUltimoRebote("t1", "a@b.com"));
    expect(normalizar(sql)).toContain(EXPRESION);
  });

  it("schema.ts define el índice (tenant_id, <expresión>, rebote_enviado_en) con la misma expresión", () => {
    const idx = getTableConfig(mensajesEntrantes).indexes.find((i) => i.config.name === NOMBRE_INDICE);
    expect(idx, "falta el índice en schema.ts").toBeDefined();
    const cols = idx!.config.columns;
    expect(cols).toHaveLength(3);
    const expr = new PgDialect().sqlToQuery(cols[1] as never).sql;
    expect(normalizar(expr)).toBe(EXPRESION);
  });

  it("la migración generada contiene el índice con la misma expresión", () => {
    const dir = join(import.meta.dirname, "../../drizzle");
    const archivos = readdirSync(dir).filter((f) => f.endsWith(".sql"));
    const contenido = archivos.map((f) => readFileSync(join(dir, f), "utf8")).find((c) => c.includes(NOMBRE_INDICE));
    expect(contenido, "falta la migración").toBeDefined();
    expect(normalizar(contenido!)).toContain(`(tenant_id,${EXPRESION},rebote_enviado_en)`);
  });
});
