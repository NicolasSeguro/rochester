import { describe, expect, it } from "vitest";
import { evaluarHealth } from "./health.js";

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
