import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { crearMensajesRepoDrizzle, type Ejecutor } from "./repo-drizzle.js";

type Fila = Record<string, unknown>;

/** Ejecutor escrito a mano: compila cada query (texto + params) y responde con filas guionadas. */
function crearEjecutor(respuestas: Fila[][]) {
  const llamadas: { sql: string; params: unknown[] }[] = [];
  const cola = [...respuestas];
  const ejecutor: Ejecutor = {
    async execute(q: SQL) {
      const { sql, params } = new PgDialect().sqlToQuery(q);
      llamadas.push({ sql, params });
      return cola.shift() ?? [];
    },
  };
  return { ejecutor, llamadas };
}

const reg = { tenantId: "t1", gmailMessageId: "g1", threadId: "th", remitente: "a@b.com", asunto: "x" };

describe("crearMensajesRepoDrizzle (con ejecutor falso)", () => {
  it("registrarSiNuevo: si el insert devuelve fila, no hace el select", async () => {
    const { ejecutor, llamadas } = crearEjecutor([[{ id: "i1", estado: "pendiente", intentos: 0 }]]);
    const r = await crearMensajesRepoDrizzle(ejecutor).registrarSiNuevo(reg);
    expect(r).toEqual({ id: "i1", estado: "pendiente", intentos: 0 });
    expect(llamadas).toHaveLength(1);
  });

  it("registrarSiNuevo: si hubo conflicto (insert vacío) lee la fila existente del tenant", async () => {
    const { ejecutor, llamadas } = crearEjecutor([[], [{ id: "i9", estado: "aceptado", intentos: "2" }]]);
    const r = await crearMensajesRepoDrizzle(ejecutor).registrarSiNuevo(reg);
    expect(r).toEqual({ id: "i9", estado: "aceptado", intentos: 2 });
    expect(llamadas).toHaveLength(2);
    expect(llamadas[1]!.sql).toContain("tenant_id = $1");
  });

  it("registrarSiNuevo: conflicto con fila de otro tenant -> error claro", async () => {
    const { ejecutor } = crearEjecutor([[], []]);
    await expect(crearMensajesRepoDrizzle(ejecutor).registrarSiNuevo(reg)).rejects.toThrow(/otro tenant/);
  });

  it("conocidos: parte en chunks de <=1000 ids, une resultados y no consulta con lista vacía", async () => {
    const ids = Array.from({ length: 2500 }, (_, i) => `id${i}`);
    const { ejecutor, llamadas } = crearEjecutor([
      [{ gmail_message_id: "id1" }],
      [{ gmail_message_id: "id1500" }],
      [{ gmail_message_id: "id2499" }],
    ]);
    const repo = crearMensajesRepoDrizzle(ejecutor);
    const r = await repo.conocidos("t1", ids);
    expect([...r].sort()).toEqual(["id1", "id1500", "id2499"]);
    expect(llamadas.map((l) => l.params.length - 1)).toEqual([1000, 1000, 500]);
    const vacio = crearEjecutor([]);
    expect((await crearMensajesRepoDrizzle(vacio.ejecutor).conocidos("t1", [])).size).toBe(0);
    expect(vacio.llamadas).toHaveLength(0);
  });

  it("leerCursor: interpreta el timestamp sin zona como UTC (string de postgres) y null si no hay", async () => {
    const a = crearEjecutor([[{ ultimo_poll_ok_en: "2026-03-10 12:00:00.123" }]]);
    expect(await crearMensajesRepoDrizzle(a.ejecutor).leerCursor("t1")).toEqual(new Date("2026-03-10T12:00:00.123Z"));
    const b = crearEjecutor([[{ ultimo_poll_ok_en: null }]]);
    expect(await crearMensajesRepoDrizzle(b.ejecutor).leerCursor("t1")).toBeNull();
    const c = crearEjecutor([[]]);
    expect(await crearMensajesRepoDrizzle(c.ejecutor).leerCursor("t1")).toBeNull();
    const d = crearEjecutor([[{ ultimo_poll_ok_en: new Date("2026-03-10T12:00:00.000Z") }]]);
    expect(await crearMensajesRepoDrizzle(d.ejecutor).leerCursor("t1")).toEqual(new Date("2026-03-10T12:00:00.000Z"));
  });

  it("ultimoReboteA: null cuando max es null", async () => {
    const { ejecutor } = crearEjecutor([[{ ultimo: null }]]);
    expect(await crearMensajesRepoDrizzle(ejecutor).ultimoReboteA("t1", "a@b.com")).toBeNull();
  });

  it("incrementarIntentos: devuelve número; falla fuerte si la fila no existe", async () => {
    const ok = crearEjecutor([[{ intentos: "3" }]]);
    expect(await crearMensajesRepoDrizzle(ok.ejecutor).incrementarIntentos("i", "e")).toBe(3);
    const mal = crearEjecutor([[]]);
    await expect(crearMensajesRepoDrizzle(mal.ejecutor).incrementarIntentos("i", "e")).rejects.toThrow(/i/);
  });

  it("resolverTenantId: error claro si falta el tenant", async () => {
    const { ejecutor } = crearEjecutor([[]]);
    await expect(crearMensajesRepoDrizzle(ejecutor).resolverTenantId("rochester")).rejects.toThrow(/rochester.*seed/is);
  });

  it("cargarMaestro: mapea filas a EntradaMaestro", async () => {
    const { ejecutor } = crearEjecutor([[{ email: "a@b.com", activo: true }, { email: null, activo: false }]]);
    expect(await crearMensajesRepoDrizzle(ejecutor).cargarMaestro("t1")).toEqual([
      { email: "a@b.com", activo: true },
      { email: null, activo: false },
    ]);
  });
});
