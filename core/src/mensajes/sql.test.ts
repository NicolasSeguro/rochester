import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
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

const compilar = (q: SQL) => new PgDialect().sqlToQuery(q);
const T = new Date("2026-03-10T12:00:00.000Z");

describe("sql de mensajes", () => {
  it("registrarSiNuevo: upsert que rellena huecos, solo del mismo tenant", () => {
    const { sql, params } = compilar(
      sqlRegistrarSiNuevo({ tenantId: "t1", gmailMessageId: "g1", threadId: "th", remitente: "a@b.com", asunto: "x" }),
    );
    expect(sql).toContain("insert into mensajes_entrantes");
    expect(sql).toContain("on conflict (gmail_message_id) do update set");
    expect(sql).toContain("remitente = coalesce(mensajes_entrantes.remitente, excluded.remitente)");
    expect(sql).toContain("asunto = coalesce(mensajes_entrantes.asunto, excluded.asunto)");
    expect(sql).toContain("gmail_thread_id = coalesce(nullif(mensajes_entrantes.gmail_thread_id, ''), excluded.gmail_thread_id)");
    expect(sql).toContain("where mensajes_entrantes.tenant_id = excluded.tenant_id");
    expect(sql).not.toContain("do nothing");
    expect(sql).toContain("returning id, estado, intentos");
    expect(sql).not.toContain("undefined");
    expect(params).toEqual(["t1", "g1", "th", "a@b.com", "x"]);
  });

  it("conocidos: solo terminales (no pendiente), con tenant y un parámetro por id", () => {
    const { sql, params } = compilar(sqlConocidos("t1", ["a", "b", "c"]));
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toMatch(/gmail_message_id in \(\$2, \$3, \$4\)/);
    expect(sql).toContain("estado in ('aceptado', 'rebotado', 'ignorado', 'error')");
    expect(sql).not.toContain("pendiente");
    expect(params).toEqual(["t1", "a", "b", "c"]);
  });

  it("ultimoRebote: max(rebote_enviado_en) por tenant+clave normalizada, ignorando nulls", () => {
    const { sql, params } = compilar(sqlUltimoRebote("t1", "A+tag@b.com"));
    expect(sql).toContain("max(rebote_enviado_en)");
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("regexp_replace(lower(remitente), '\\+[^@]*@', '@') = $2");
    expect(sql).toContain("rebote_enviado_en is not null");
    expect(params).toEqual(["t1", "a@b.com"]);
  });

  it("marcar: siempre setea actualizado_en en UTC y solo los campos dados", () => {
    const { sql, params } = compilar(sqlMarcar("t1", "id-1", { estado: "ignorado", motivoIgnorado: "dry_run" }));
    expect(sql).toContain("update mensajes_entrantes set");
    expect(sql).toContain("actualizado_en = (now() at time zone 'utc')");
    expect(sql).toContain("estado = $1");
    expect(sql).toContain("motivo_ignorado = $2");
    expect(sql).not.toContain("causal");
    expect(sql).not.toContain("rebote_enviado_en");
    expect(sql).toContain("where id = $3 and tenant_id = $4");
    expect(sql).toContain("returning id");
    expect(params).toEqual(["ignorado", "dry_run", "id-1", "t1"]);
  });

  it("marcar: fechas como ISO UTC con cast a timestamp; null limpia la columna", () => {
    const a = compilar(sqlMarcar("t1", "id-1", { estado: "rebotado", causal: "remitente_inactivo", reboteEnviadoEn: T }));
    expect(a.sql).toContain("rebote_enviado_en = $3::timestamp");
    expect(a.params).toEqual(["rebotado", "remitente_inactivo", T.toISOString(), "id-1", "t1"]);
    const b = compilar(sqlMarcar("t1", "id-1", { estado: "pendiente", reboteEnviadoEn: null }));
    expect(b.sql).toContain("rebote_enviado_en = null");
    expect(b.params).toEqual(["pendiente", "id-1", "t1"]);
  });

  it("marcar: resultado de extracción como texto y resumen como JSON string con cast ::jsonb", () => {
    const resumen = { adjuntos: 2, elegidos: 1, comprobantes: 1 };
    const a = compilar(sqlMarcar("t1", "id-1", { estado: "aceptado", extraccionResultado: "ok", extraccionResumen: resumen }));
    expect(a.sql).toContain("extraccion_resultado = $2");
    expect(a.sql).toContain("extraccion_resumen = $3::jsonb");
    expect(a.params).toEqual(["aceptado", "ok", JSON.stringify(resumen), "id-1", "t1"]);
  });

  it("marcar: vista previa de respuesta como JSON string con cast ::jsonb", () => {
    const preview = {
      tipo: "rebote" as const, destinatario: "eve@otro.com", asunto: "Re: Factura 1",
      cuerpo: "Hola", causal: "remitente_no_autorizado", dryRun: true, enviado: false,
    };
    const a = compilar(sqlMarcar("t1", "id-1", { estado: "ignorado", motivoIgnorado: "dry_run", respuestaPreview: preview }));
    expect(a.sql).toContain("respuesta_preview = $3::jsonb");
    expect(a.params).toEqual(["ignorado", "dry_run", JSON.stringify(preview), "id-1", "t1"]);
    const b = compilar(sqlMarcar("t1", "id-1", { respuestaPreview: null }));
    expect(b.sql).toContain("respuesta_preview = null");
  });

  it("marcar: extracción undefined no toca las columnas y null las limpia", () => {
    const a = compilar(sqlMarcar("t1", "id-1", { estado: "aceptado" }));
    expect(a.sql).not.toContain("extraccion");
    const b = compilar(sqlMarcar("t1", "id-1", { extraccionResultado: null, extraccionResumen: null }));
    expect(b.sql).toContain("extraccion_resultado = null");
    expect(b.sql).toContain("extraccion_resumen = null");
    expect(b.params).toEqual(["id-1", "t1"]);
  });

  it("incrementarIntentos: un solo UPDATE ... RETURNING atómico, error truncado a 500", () => {
    const { sql, params } = compilar(sqlIncrementarIntentos("t1", "id-1", "e".repeat(900)));
    expect(sql).toContain("intentos = intentos + 1");
    expect(sql).toContain("returning intentos");
    expect(sql).toContain("where id = $2 and tenant_id = $3");
    expect(params[2]).toBe("t1");
    expect((params[0] as string).length).toBe(500);
  });

  it("cursor: lectura filtra tenant y fuente 'gmail'", () => {
    const { sql, params } = compilar(sqlLeerCursor("t1"));
    expect(sql).toContain("tenant_id = $1");
    expect(sql).toContain("fuente = 'gmail'");
    expect(params).toEqual(["t1"]);
  });

  it("guardarCursor: upsert por PK compuesta (tenant_id, fuente) con greatest (monótono)", () => {
    const { sql, params } = compilar(sqlGuardarCursor("t1", T));
    expect(sql).toContain("on conflict (tenant_id, fuente) do update set");
    expect(sql).toContain("ultimo_poll_ok_en = greatest(sync_state.ultimo_poll_ok_en, excluded.ultimo_poll_ok_en)");
    expect(sql).toContain("$2::timestamp");
    expect(sql).not.toContain("undefined");
    expect(params).toEqual(["t1", T.toISOString()]);
  });

  it("maestro y tenant", () => {
    const m = compilar(sqlCargarMaestro("t1"));
    expect(m.sql).toContain("lower(email)");
    expect(m.sql).toContain("tenant_id = $1");
    const t = compilar(sqlResolverTenant("rochester"));
    expect(t.sql).toContain("slug = $1");
    expect(t.params).toEqual(["rochester"]);
  });
});
