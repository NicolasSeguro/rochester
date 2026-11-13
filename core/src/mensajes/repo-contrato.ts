import { describe, expect, it } from "vitest";
import type { MensajesRepo } from "./repo.js";

/** Lo que cada implementación debe entregar sembrado para correr el contrato. */
export type EscenarioRepo = {
  repo: MensajesRepo;
  tenantA: string;
  tenantB: string;
  /** slug del tenant A (existe) */
  slugA: string;
};

export const T0 = new Date("2026-03-10T12:00:00.000Z");
export const mas = (d: Date, ms: number) => new Date(d.getTime() + ms);

const base = (tenantId: string, gmailMessageId: string, remitente: string | null = "ana@prov.com") => ({
  tenantId,
  gmailMessageId,
  threadId: `t-${gmailMessageId}`,
  remitente,
  asunto: "Factura",
});

/**
 * Contrato que toda implementación de `MensajesRepo` debe cumplir. El escenario debe sembrar:
 * maestro del tenant A = [ANA@Prov.com activo, bob@prov.com inactivo, null activo]; maestro del tenant B vacío.
 */
export function contratoMensajesRepo(nombre: string, crear: () => EscenarioRepo) {
  describe(`contrato MensajesRepo: ${nombre}`, () => {
    it("cargarMaestro devuelve solo el maestro del tenant, con emails en minúscula", async () => {
      const { repo, tenantA, tenantB } = crear();
      const m = await repo.cargarMaestro(tenantA);
      expect(m).toEqual([
        { email: "ana@prov.com", activo: true },
        { email: "bob@prov.com", activo: false },
        { email: null, activo: true },
      ]);
      expect(await repo.cargarMaestro(tenantB)).toEqual([]);
    });

    it("registrarSiNuevo crea la fila pendiente con intentos 0", async () => {
      const { repo, tenantA } = crear();
      const r = await repo.registrarSiNuevo(base(tenantA, "m1"));
      expect(r.estado).toBe("pendiente");
      expect(r.intentos).toBe(0);
      expect(r.id).toEqual(expect.any(String));
    });

    it("registrarSiNuevo es idempotente: devuelve la fila existente con su estado e intentos actuales", async () => {
      const { repo, tenantA } = crear();
      const a = await repo.registrarSiNuevo(base(tenantA, "m1"));
      await repo.incrementarIntentos(tenantA, a.id, "boom");
      await repo.marcar(tenantA, a.id, { estado: "aceptado" });
      const b = await repo.registrarSiNuevo(base(tenantA, "m1"));
      expect(b).toEqual({ id: a.id, estado: "aceptado", intentos: 1 });
    });

    it("registrarSiNuevo rellena datos faltantes (remitente/asunto/hilo) sin pisar los existentes", async () => {
      const { repo, tenantA } = crear();
      await repo.registrarSiNuevo({ tenantId: tenantA, gmailMessageId: "g", threadId: "", remitente: null, asunto: null });
      const r = await repo.registrarSiNuevo(base(tenantA, "g", "ana@prov.com"));
      await repo.marcar(tenantA, r.id, { estado: "rebotado", reboteEnviadoEn: T0 });
      expect(await repo.ultimoReboteA(tenantA, "ana@prov.com")).toEqual(T0);
      await repo.registrarSiNuevo(base(tenantA, "g", "otro@prov.com"));
      expect(await repo.ultimoReboteA(tenantA, "otro@prov.com")).toBeNull();
      expect(await repo.ultimoReboteA(tenantA, "ana@prov.com")).toEqual(T0);
    });

    it("ultimoReboteA normaliza la clave: mayúsculas y +tag comparten cooldown", async () => {
      const { repo, tenantA } = crear();
      const a = await repo.registrarSiNuevo(base(tenantA, "m1", "x+1@ext.com"));
      await repo.marcar(tenantA, a.id, { estado: "rebotado", reboteEnviadoEn: T0 });
      expect(await repo.ultimoReboteA(tenantA, "x+2@ext.com")).toEqual(T0);
      expect(await repo.ultimoReboteA(tenantA, "X@ext.com")).toEqual(T0);
      expect(await repo.ultimoReboteA(tenantA, "y@ext.com")).toBeNull();
    });

    it("registrarSiNuevo rechaza un gmailMessageId que pertenece a otro tenant (nunca lo expone)", async () => {
      const { repo, tenantA, tenantB } = crear();
      await repo.registrarSiNuevo(base(tenantA, "m1"));
      await expect(repo.registrarSiNuevo(base(tenantB, "m1"))).rejects.toThrow(/otro tenant|m1/);
    });

    it("conocidos devuelve solo ids en estado terminal; pendiente NO es conocido", async () => {
      const { repo, tenantA } = crear();
      const ids: Record<string, string> = {};
      for (const k of ["pend", "acep", "reb", "ign", "err", "nuevo"]) {
        if (k !== "nuevo") ids[k] = (await repo.registrarSiNuevo(base(tenantA, k))).id;
      }
      await repo.marcar(tenantA, ids.acep!, { estado: "aceptado" });
      await repo.marcar(tenantA, ids.reb!, { estado: "rebotado", causal: "remitente_no_autorizado" });
      await repo.marcar(tenantA, ids.ign!, { estado: "ignorado", motivoIgnorado: "dry_run" });
      await repo.marcar(tenantA, ids.err!, { estado: "error", error: "x" });
      const r = await repo.conocidos(tenantA, ["pend", "acep", "reb", "ign", "err", "nuevo"]);
      expect([...r].sort()).toEqual(["acep", "err", "ign", "reb"]);
    });

    it("conocidos no ve mensajes de otro tenant y tolera lista vacía y más de 1000 ids", async () => {
      const { repo, tenantA, tenantB } = crear();
      const { id } = await repo.registrarSiNuevo(base(tenantA, "m1"));
      await repo.marcar(tenantA, id, { estado: "aceptado" });
      expect((await repo.conocidos(tenantB, ["m1"])).size).toBe(0);
      expect((await repo.conocidos(tenantA, [])).size).toBe(0);
      const muchos = Array.from({ length: 2500 }, (_, i) => `x${i}`);
      const r = await repo.conocidos(tenantA, [...muchos, "m1"]);
      expect([...r]).toEqual(["m1"]);
    });

    it("ultimoReboteA devuelve el máximo rebote_enviado_en del tenant+remitente y null si no hay", async () => {
      const { repo, tenantA, tenantB } = crear();
      expect(await repo.ultimoReboteA(tenantA, "ana@prov.com")).toBeNull();
      const a = await repo.registrarSiNuevo(base(tenantA, "m1"));
      const b = await repo.registrarSiNuevo(base(tenantA, "m2"));
      const c = await repo.registrarSiNuevo(base(tenantA, "m3")); // sin rebote enviado
      const d = await repo.registrarSiNuevo(base(tenantA, "m4", "otro@prov.com"));
      await repo.marcar(tenantA, a.id, { estado: "rebotado", reboteEnviadoEn: T0 });
      await repo.marcar(tenantA, b.id, { estado: "rebotado", reboteEnviadoEn: mas(T0, 5000) });
      await repo.marcar(tenantA, c.id, { estado: "ignorado" });
      await repo.marcar(tenantA, d.id, { estado: "rebotado", reboteEnviadoEn: mas(T0, 99_000) });
      expect(await repo.ultimoReboteA(tenantA, "ana@prov.com")).toEqual(mas(T0, 5000));
      expect(await repo.ultimoReboteA(tenantB, "ana@prov.com")).toBeNull();
    });

    it("marcar actualiza solo los campos dados y reboteEnviadoEn: null lo limpia", async () => {
      const { repo, tenantA } = crear();
      const { id } = await repo.registrarSiNuevo(base(tenantA, "m1"));
      await repo.marcar(tenantA, id, { estado: "rebotado", causal: "remitente_inactivo", reboteEnviadoEn: T0 });
      expect(await repo.ultimoReboteA(tenantA, "ana@prov.com")).toEqual(T0);
      await repo.marcar(tenantA, id, { estado: "pendiente", reboteEnviadoEn: null });
      expect(await repo.ultimoReboteA(tenantA, "ana@prov.com")).toBeNull();
      expect((await repo.registrarSiNuevo(base(tenantA, "m1"))).estado).toBe("pendiente");
    });

    it("marcar acepta resultado y resumen de extracción (y null para limpiarlos) sin tocar el estado", async () => {
      const { repo, tenantA } = crear();
      const { id } = await repo.registrarSiNuevo(base(tenantA, "m1"));
      await repo.marcar(tenantA, id, { estado: "aceptado", extraccionResultado: "parcial", extraccionResumen: { adjuntos: 2, fallosPorRazon: { x: 1 } } });
      expect((await repo.registrarSiNuevo(base(tenantA, "m1"))).estado).toBe("aceptado");
      await repo.marcar(tenantA, id, { extraccionResultado: null, extraccionResumen: null });
      expect((await repo.registrarSiNuevo(base(tenantA, "m1"))).estado).toBe("aceptado");
    });

    it("marcar con extracción respeta el tenant", async () => {
      const { repo, tenantA, tenantB } = crear();
      const { id } = await repo.registrarSiNuevo(base(tenantA, "m1"));
      await expect(repo.marcar(tenantB, id, { extraccionResultado: "ok", extraccionResumen: {} })).rejects.toThrow();
    });

    it("marcar e incrementarIntentos exigen el tenant correcto y que la fila exista (fallan fuerte, no en silencio)", async () => {
      const { repo, tenantA, tenantB } = crear();
      const { id } = await repo.registrarSiNuevo(base(tenantA, "m1"));
      await expect(repo.marcar(tenantB, id, { estado: "aceptado" })).rejects.toThrow();
      await expect(repo.incrementarIntentos(tenantB, id, "e")).rejects.toThrow();
      await expect(repo.marcar(tenantA, "00000000-0000-0000-0000-000000000000", { estado: "aceptado" })).rejects.toThrow();
      await expect(repo.incrementarIntentos(tenantA, "00000000-0000-0000-0000-000000000000", "e")).rejects.toThrow();
      expect((await repo.registrarSiNuevo(base(tenantA, "m1"))).estado).toBe("pendiente");
    });

    it("incrementarIntentos devuelve el conteo nuevo, atómico y creciente", async () => {
      const { repo, tenantA } = crear();
      const { id } = await repo.registrarSiNuevo(base(tenantA, "m1"));
      expect(await repo.incrementarIntentos(tenantA, id, "e1")).toBe(1);
      expect(await repo.incrementarIntentos(tenantA, id, "e2")).toBe(2);
      const [x, y, z] = await Promise.all([1, 2, 3].map(() => repo.incrementarIntentos(tenantA, id, "e")));
      expect([x, y, z].sort()).toEqual([3, 4, 5]);
      expect((await repo.registrarSiNuevo(base(tenantA, "m1"))).intentos).toBe(5);
    });

    it("leerCursor es null al principio; guardarCursor persiste por tenant", async () => {
      const { repo, tenantA, tenantB } = crear();
      expect(await repo.leerCursor(tenantA)).toBeNull();
      await repo.guardarCursor(tenantA, T0);
      expect(await repo.leerCursor(tenantA)).toEqual(T0);
      expect(await repo.leerCursor(tenantB)).toBeNull();
    });

    it("guardarCursor NUNCA retrocede el cursor", async () => {
      const { repo, tenantA } = crear();
      await repo.guardarCursor(tenantA, mas(T0, 10_000));
      await repo.guardarCursor(tenantA, T0);
      expect(await repo.leerCursor(tenantA)).toEqual(mas(T0, 10_000));
      await repo.guardarCursor(tenantA, mas(T0, 20_000));
      expect(await repo.leerCursor(tenantA)).toEqual(mas(T0, 20_000));
    });

    it("resolverTenantId devuelve el id y falla claro si el tenant no existe (seed sin correr)", async () => {
      const { repo, tenantA, slugA } = crear();
      expect(await repo.resolverTenantId(slugA)).toBe(tenantA);
      await expect(repo.resolverTenantId("fantasma")).rejects.toThrow(/fantasma.*seed|seed.*fantasma/is);
    });
  });
}
