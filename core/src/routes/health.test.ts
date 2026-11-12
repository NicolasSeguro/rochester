import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import type { EstadoPoller } from "../poller/poller.js";
import { evaluarHealth, healthRoutes } from "./health.js";

describe("evaluarHealth", () => {
  it("devuelve 200 y db connected cuando el ping funciona", async () => {
    const r = await evaluarHealth(async () => {});
    expect(r).toEqual({
      status: 200,
      body: { ok: true, service: "rochester-core", db: "connected" },
    });
  });

  it("devuelve 503 y db unreachable cuando el ping falla", async () => {
    const r = await evaluarHealth(async () => {
      throw new Error("ECONNREFUSED");
    });
    expect(r).toEqual({
      status: 503,
      body: { ok: false, service: "rochester-core", db: "unreachable" },
    });
  });

  it("devuelve 503 si el ping nunca responde (timeout)", async () => {
    const r = await evaluarHealth(() => new Promise(() => {}), 10);
    expect(r.status).toBe(503);
    expect(r.body.db).toBe("unreachable");
  });
});

const estadoMalo: EstadoPoller = {
  corriendo: true,
  ultimoCicloOkEn: new Date("2026-03-10T12:00:00.000Z"),
  ultimoError: "gmail caído",
  fallosConsecutivos: 7,
  cursor: new Date("2026-03-10T11:00:00.000Z"),
  colgado: true,
  obsoleto: true,
};

describe("evaluarHealth con poller", () => {
  it("incluye el estado del poller", async () => {
    const r = await evaluarHealth(async () => {}, 2000, () => estadoMalo);
    expect(r.body.poller).toEqual({
      corriendo: true,
      fallosConsecutivos: 7,
      ultimoCicloOkEn: estadoMalo.ultimoCicloOkEn,
      cursor: estadoMalo.cursor,
      hayError: true,
      colgado: true,
      obsoleto: true,
    });
  });

  it("NUNCA expone el texto del error (puede contener PII)", async () => {
    const r = await evaluarHealth(async () => {}, 2000, () => ({ ...estadoMalo, ultimoError: "ana@secreto.com" }));
    expect(JSON.stringify(r.body)).not.toContain("ana@secreto.com");
    expect(r.body.poller).not.toHaveProperty("ultimoError");
  });

  it("un poller con fallos NO vuelve el health 503 (solo la DB decide), pero queda visible", async () => {
    const r = await evaluarHealth(async () => {}, 2000, () => estadoMalo);
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    expect(r.body.poller?.fallosConsecutivos).toBe(7);
  });

  it("si la DB cae sigue siendo 503 y el poller igual se informa", async () => {
    const r = await evaluarHealth(async () => { throw new Error("x"); }, 2000, () => estadoMalo);
    expect(r.status).toBe(503);
    expect(r.body.poller?.fallosConsecutivos).toBe(7);
  });

  it("si leer el estado del poller lanza, el health no se rompe", async () => {
    const r = await evaluarHealth(async () => {}, 2000, () => { throw new Error("boom"); });
    expect(r.status).toBe(200);
    expect(r.body.poller).toBeUndefined();
  });
});

describe("GET /health (fastify inject)", () => {
  it("serializa el poller bajo `poller` con fechas ISO y responde 200", async () => {
    const app = Fastify();
    await app.register(healthRoutes, { ping: async () => {}, estadoPoller: () => estadoMalo });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.poller).toMatchObject({ fallosConsecutivos: 7, hayError: true, cursor: "2026-03-10T11:00:00.000Z" });
    expect(res.body).not.toContain("gmail caído");
    await app.close();
  });

  it("sin poller configurado no aparece la clave `poller`", async () => {
    const app = Fastify();
    await app.register(healthRoutes, { ping: async () => {} });
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.json()).toEqual({ ok: true, service: "rochester-core", db: "connected" });
    await app.close();
  });
});
