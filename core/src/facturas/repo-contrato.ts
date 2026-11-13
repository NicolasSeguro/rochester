import { describe, expect, it } from "vitest";
import type { ControlFila, FilaFacturaConControles } from "../extraccion/decidir-factura.js";
import type { FacturasRepo } from "./repo.js";

/** Lo que cada implementación entrega sembrado. Empresas del tenant A: [{e1, 30500010912}, {e2, null}]; tenant B: ninguna. */
export type EscenarioFacturas = {
  repo: FacturasRepo;
  tenantA: string;
  tenantB: string;
  /** Inspección de los controles guardados de una factura (no está en el puerto). */
  controlesDe(facturaId: string): Promise<ControlFila[]>;
};

export const controlOk = (nombre: string): ControlFila => ({ nombre, resultado: "ok", detalle: "ok" });

export function filaDePrueba(tenantId: string, over: Partial<FilaFacturaConControles> = {}): FilaFacturaConControles {
  return {
    tenantId,
    mensajeId: "msg-1",
    canal: "email",
    remitente: "ana@prov.com",
    empresaId: null,
    claveDedup: "30712345671|factura|A|00004|00012345",
    tipo: "factura A",
    puntoVenta: 4,
    numero: 12345,
    cae: "12345678901234",
    fechaEmision: new Date("2026-10-01T00:00:00.000Z"),
    fechaVencimiento: null,
    neto: "100.00",
    iva: "21.00",
    total: "121.00",
    moneda: "ARS",
    estado: "en_espera",
    causal: "pendiente_validacion_cqr",
    rawJson: "{}",
    controles: [controlOk("sumas"), { nombre: "cae_repetido", resultado: "warn", detalle: "w" }],
    ...over,
  };
}

export function contratoFacturasRepo(nombre: string, crear: () => EscenarioFacturas) {
  describe(`contrato FacturasRepo: ${nombre}`, () => {
    it("cargarEmpresas devuelve solo las del tenant", async () => {
      const { repo, tenantA, tenantB } = crear();
      expect(await repo.cargarEmpresas(tenantA)).toEqual([
        { id: "e1", cuit: "30500010912" },
        { id: "e2", cuit: null },
      ]);
      expect(await repo.cargarEmpresas(tenantB)).toEqual([]);
    });

    it("guardar inserta la factura y sus controles, una vez cada uno", async () => {
      const { repo, tenantA, controlesDe } = crear();
      const r = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA)]);
      expect(r.duplicadas).toEqual([]);
      expect(r.insertadas).toEqual([{ id: expect.any(String), claveDedup: "30712345671|factura|A|00004|00012345" }]);
      const cs = await controlesDe(r.insertadas[0]!.id);
      expect(cs.map((c) => c.nombre).sort()).toEqual(["cae_repetido", "sumas"]);
    });

    it("es idempotente: la segunda vez es duplicada y no se duplican los controles", async () => {
      const { repo, tenantA, controlesDe } = crear();
      const primera = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA)]);
      const segunda = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA, { controles: [controlOk("otro")] })]);
      expect(segunda.insertadas).toEqual([]);
      expect(segunda.duplicadas).toEqual([{ claveDedup: "30712345671|factura|A|00004|00012345" }]);
      const cs = await controlesDe(primera.insertadas[0]!.id);
      expect(cs.map((c) => c.nombre).sort()).toEqual(["cae_repetido", "sumas"]);
      expect((await repo.facturasDeMensaje(tenantA, "msg-1"))).toHaveLength(1);
    });

    it("llamadas repetidas seguidas: una sola inserción en total", async () => {
      const { repo, tenantA } = crear();
      const rs = [];
      for (let i = 0; i < 5; i++) rs.push(await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA)]));
      expect(rs.filter((r) => r.insertadas.length === 1)).toHaveLength(1);
      expect(rs.filter((r) => r.duplicadas.length === 1)).toHaveLength(4);
    });

    it("en un mismo lote, la segunda con la misma clave es duplicada", async () => {
      const { repo, tenantA } = crear();
      const r = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA), filaDePrueba(tenantA)]);
      expect(r.insertadas).toHaveLength(1);
      expect(r.duplicadas).toHaveLength(1);
    });

    it("un lote mezcla nuevas y duplicadas", async () => {
      const { repo, tenantA } = crear();
      await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA)]);
      const r = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA), filaDePrueba(tenantA, { claveDedup: "otra" })]);
      expect(r.insertadas.map((x) => x.claveDedup)).toEqual(["otra"]);
      expect(r.duplicadas).toEqual([{ claveDedup: "30712345671|factura|A|00004|00012345" }]);
    });

    it("claveDedup null: siempre inserta (no se puede deduplicar)", async () => {
      const { repo, tenantA } = crear();
      const f = () => filaDePrueba(tenantA, { claveDedup: null });
      const a = await repo.guardarFacturas(tenantA, [f()]);
      const b = await repo.guardarFacturas(tenantA, [f(), f()]);
      expect(a.insertadas).toHaveLength(1);
      expect(b.insertadas).toHaveLength(2);
      expect(b.duplicadas).toEqual([]);
      expect(b.insertadas[0]!.claveDedup).toBeNull();
      expect(await repo.facturasDeMensaje(tenantA, "msg-1")).toHaveLength(3);
    });

    it("aislamiento por tenant: la misma clave en dos tenants inserta en ambos", async () => {
      const { repo, tenantA, tenantB } = crear();
      const a = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA)]);
      const b = await repo.guardarFacturas(tenantB, [filaDePrueba(tenantB)]);
      expect(a.insertadas).toHaveLength(1);
      expect(b.insertadas).toHaveLength(1);
      expect(b.duplicadas).toEqual([]);
    });

    it("rechaza un item de otro tenant y no guarda nada", async () => {
      const { repo, tenantA, tenantB } = crear();
      await expect(
        repo.guardarFacturas(tenantA, [filaDePrueba(tenantA), filaDePrueba(tenantB, { claveDedup: "x" })]),
      ).rejects.toThrow(/otro tenant/);
      expect(await repo.facturasDeMensaje(tenantA, "msg-1")).toEqual([]);
    });

    it("lista vacía: no hace nada", async () => {
      const { repo, tenantA } = crear();
      expect(await repo.guardarFacturas(tenantA, [])).toEqual({ insertadas: [], duplicadas: [] });
    });

    it("existeCae: true solo para el CAE guardado y solo en su tenant", async () => {
      const { repo, tenantA, tenantB } = crear();
      expect(await repo.existeCae(tenantA, "12345678901234")).toBe(false);
      await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA)]);
      expect(await repo.existeCae(tenantA, "12345678901234")).toBe(true);
      expect(await repo.existeCae(tenantA, "99999999999999")).toBe(false);
      expect(await repo.existeCae(tenantB, "12345678901234")).toBe(false);
    });

    it("facturasDeMensaje: estado, causal y clave; acotado por mensaje y tenant", async () => {
      const { repo, tenantA, tenantB } = crear();
      await repo.guardarFacturas(tenantA, [
        filaDePrueba(tenantA),
        filaDePrueba(tenantA, { claveDedup: "r", estado: "rechazada", causal: "sumas,cae" }),
        filaDePrueba(tenantA, { claveDedup: "z", mensajeId: "msg-2" }),
      ]);
      const l = await repo.facturasDeMensaje(tenantA, "msg-1");
      expect(l).toHaveLength(2);
      expect(l).toEqual(
        expect.arrayContaining([
          { id: expect.any(String), estado: "en_espera", causal: "pendiente_validacion_cqr", claveDedup: "30712345671|factura|A|00004|00012345" },
          { id: expect.any(String), estado: "rechazada", causal: "sumas,cae", claveDedup: "r" },
        ]),
      );
      expect(await repo.facturasDeMensaje(tenantB, "msg-1")).toEqual([]);
    });
  });
}
