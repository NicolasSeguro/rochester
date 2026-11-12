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
  it("registrarSiNuevo: devuelve la fila del upsert en una sola query", async () => {
    const { ejecutor, llamadas } = crearEjecutor([[{ id: "i1", estado: "pendiente", intentos: 0 }]]);
    const r = await crearMensajesRepoDrizzle(ejecutor).registrarSiNuevo(reg);
    expect(r).toEqual({ id: "i1", estado: "pendiente", intentos: 0 });
    expect(llamadas).toHaveLength(1);
  });

  it("registrarSiNuevo: si el upsert no devuelve fila (conflicto con otro tenant) -> error claro", async () => {
    const { ejecutor, llamadas } = crearEjecutor([[]]);
    await expect(crearMensajesRepoDrizzle(ejecutor).registrarSiNuevo(reg)).rejects.toThrow(/otro tenant/);
    expect(llamadas).toHaveLength(1);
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
    expect(await crearMensajesRepoDrizzle(ok.ejecutor).incrementarIntentos("t1", "i", "e")).toBe(3);
    const mal = crearEjecutor([[]]);
    await expect(crearMensajesRepoDrizzle(mal.ejecutor).incrementarIntentos("t1", "i", "e")).rejects.toThrow(/i/);
  });

  it("marcar: falla fuerte si no actualizó ninguna fila (id inexistente o de otro tenant)", async () => {
    const ok = crearEjecutor([[{ id: "i" }]]);
    await crearMensajesRepoDrizzle(ok.ejecutor).marcar("t1", "i", { estado: "aceptado" });
    expect(ok.llamadas[0]!.sql).toContain("tenant_id");
    const mal = crearEjecutor([[]]);
    await expect(crearMensajesRepoDrizzle(mal.ejecutor).marcar("t1", "i", { estado: "aceptado" })).rejects.toThrow(/no actualizó|no existe/);
  });

  it("aFecha: entiende +00, +00:00, Z y sin zona; falla claro con basura", async () => {
    const casos = ["2026-03-10 12:00:00.123+00", "2026-03-10 12:00:00.123+00:00", "2026-03-10T12:00:00.123Z", "2026-03-10 12:00:00.123"];
    for (const c of casos) {
      const { ejecutor } = crearEjecutor([[{ ultimo_poll_ok_en: c }]]);
      expect(await crearMensajesRepoDrizzle(ejecutor).leerCursor("t1"), c).toEqual(new Date("2026-03-10T12:00:00.123Z"));
    }
    const { ejecutor } = crearEjecutor([[{ ultimo_poll_ok_en: "basura" }]]);
    await expect(crearMensajesRepoDrizzle(ejecutor).leerCursor("t1")).rejects.toThrow(/Timestamp ilegible/);
    const otro = crearEjecutor([[{ ultimo_poll_ok_en: "2026-03-10 14:00:00+02" }]]);
    expect(await crearMensajesRepoDrizzle(otro.ejecutor).leerCursor("t1")).toEqual(new Date("2026-03-10T12:00:00.000Z"));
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
