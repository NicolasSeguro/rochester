import { describe, expect, it } from "vitest";
import { construirFilaFactura, normalizarCae, type ControlFila, type FilaFacturaConControles } from "../extraccion/decidir-factura.js";
import type { FacturaExtraida } from "../extraccion/schema.js";
import { verificarFactura } from "../extraccion/verificar.js";
import type { FacturasRepo } from "./repo.js";

/**
 * Lo que cada implementación entrega sembrado. Empresas del tenant A: [{e1, 30500010912}, {e2, null}]; tenant B: ninguna.
 * Mensajes: dos del tenant A y uno del B (ids opacos; en Postgres real son uuid de filas reales).
 */
export type EscenarioFacturas = {
  repo: FacturasRepo;
  tenantA: string;
  tenantB: string;
  mensajeA1: string;
  mensajeA2: string;
  mensajeB1: string;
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
    proveedorId: null,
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

const CLAVE = "30712345671|factura|A|00004|00012345";

function facturaExtraida(over: Partial<FacturaExtraida> = {}): FacturaExtraida {
  return {
    es_comprobante: true,
    tipo: "factura",
    letra: "A",
    punto_venta: "00004",
    numero: "00012345",
    fecha_emision: "2026-10-01",
    fecha_vencimiento_pago: null,
    emisor: { cuit: "30-71234567-1", razon_social: "Proveedor SA" },
    receptor: { cuit: "30-50001091-2", razon_social: "Rochester SA" },
    cae: "12345678901234",
    cae_vencimiento: "2026-10-11",
    moneda: "ARS",
    importes: { neto_gravado: 100, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: 121 },
    alicuotas: [],
    observaciones: [],
    ...over,
  };
}

export function contratoFacturasRepo(nombre: string, crear: () => EscenarioFacturas | Promise<EscenarioFacturas>) {
  describe(`contrato FacturasRepo: ${nombre}`, () => {
    it("cargarEmpresas devuelve solo las del tenant", async () => {
      const { repo, tenantA, tenantB } = await crear();
      expect(await repo.cargarEmpresas(tenantA)).toEqual([
        { id: expect.any(String), cuit: "30500010912" },
        { id: expect.any(String), cuit: null },
      ]);
      expect(await repo.cargarEmpresas(tenantB)).toEqual([]);
    });

    it("guardar inserta la factura y sus controles, una vez cada uno", async () => {
      const { repo, tenantA, mensajeA1, controlesDe } = await crear();
      const r = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA, { mensajeId: mensajeA1 })]);
      expect(r.duplicadas).toEqual([]);
      expect(r.insertadas).toEqual([{ id: expect.any(String), claveDedup: CLAVE }]);
      const cs = await controlesDe(r.insertadas[0]!.id);
      expect(cs.map((c) => c.nombre).sort()).toEqual(["cae_repetido", "sumas"]);
    });

    it("es idempotente por clave: la segunda vez es duplicada y no se duplican los controles", async () => {
      const { repo, tenantA, mensajeA1, controlesDe } = await crear();
      const fila = (over = {}) => filaDePrueba(tenantA, { mensajeId: mensajeA1, ...over });
      const primera = await repo.guardarFacturas(tenantA, [fila()]);
      const segunda = await repo.guardarFacturas(tenantA, [fila({ controles: [controlOk("otro")] })]);
      expect(segunda.insertadas).toEqual([]);
      expect(segunda.duplicadas).toEqual([{ claveDedup: CLAVE }]);
      const cs = await controlesDe(primera.insertadas[0]!.id);
      expect(cs.map((c) => c.nombre).sort()).toEqual(["cae_repetido", "sumas"]);
      expect(await repo.facturasDeMensaje(tenantA, mensajeA1)).toHaveLength(1);
    });

    it("llamadas repetidas seguidas: una sola inserción en total", async () => {
      const { repo, tenantA, mensajeA1 } = await crear();
      const rs = [];
      for (let i = 0; i < 5; i++) rs.push(await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA, { mensajeId: mensajeA1 })]));
      expect(rs.filter((r) => r.insertadas.length === 1)).toHaveLength(1);
      expect(rs.filter((r) => r.duplicadas.length === 1)).toHaveLength(4);
    });

    it("en un mismo lote, la segunda con la misma clave es duplicada", async () => {
      const { repo, tenantA, mensajeA1 } = await crear();
      const f = () => filaDePrueba(tenantA, { mensajeId: mensajeA1 });
      const r = await repo.guardarFacturas(tenantA, [f(), f()]);
      expect(r.insertadas).toHaveLength(1);
      expect(r.duplicadas).toHaveLength(1);
    });

    it("un lote mezcla nuevas y duplicadas", async () => {
      const { repo, tenantA, mensajeA1 } = await crear();
      const f = (over = {}) => filaDePrueba(tenantA, { mensajeId: mensajeA1, ...over });
      await repo.guardarFacturas(tenantA, [f()]);
      const r = await repo.guardarFacturas(tenantA, [f(), f({ claveDedup: "otra" })]);
      expect(r.insertadas.map((x) => x.claveDedup)).toEqual(["otra"]);
      expect(r.duplicadas).toEqual([{ claveDedup: CLAVE }]);
    });

    it("claveDedup null: guardarFacturas siempre inserta (no se puede deduplicar)", async () => {
      const { repo, tenantA, mensajeA1 } = await crear();
      const f = () => filaDePrueba(tenantA, { mensajeId: mensajeA1, claveDedup: null });
      const a = await repo.guardarFacturas(tenantA, [f()]);
      const b = await repo.guardarFacturas(tenantA, [f(), f()]);
      expect(a.insertadas).toHaveLength(1);
      expect(b.insertadas).toHaveLength(2);
      expect(b.duplicadas).toEqual([]);
      expect(b.insertadas[0]!.claveDedup).toBeNull();
      expect(await repo.facturasDeMensaje(tenantA, mensajeA1)).toHaveLength(3);
    });

    it("aislamiento por tenant: la misma clave en dos tenants inserta en ambos", async () => {
      const { repo, tenantA, tenantB, mensajeA1, mensajeB1 } = await crear();
      const a = await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA, { mensajeId: mensajeA1 })]);
      const b = await repo.guardarFacturas(tenantB, [filaDePrueba(tenantB, { mensajeId: mensajeB1 })]);
      expect(a.insertadas).toHaveLength(1);
      expect(b.insertadas).toHaveLength(1);
      expect(b.duplicadas).toEqual([]);
    });

    it("rechaza un item de otro tenant y no guarda nada", async () => {
      const { repo, tenantA, tenantB, mensajeA1 } = await crear();
      await expect(
        repo.guardarFacturas(tenantA, [filaDePrueba(tenantA, { mensajeId: mensajeA1 }), filaDePrueba(tenantB, { claveDedup: "x", mensajeId: null })]),
      ).rejects.toThrow(/otro tenant/);
      expect(await repo.facturasDeMensaje(tenantA, mensajeA1)).toEqual([]);
    });

    it("lista vacía: no hace nada", async () => {
      const { repo, tenantA } = await crear();
      expect(await repo.guardarFacturas(tenantA, [])).toEqual({ insertadas: [], duplicadas: [] });
    });

    it("existeCae: true solo para el CAE guardado y solo en su tenant", async () => {
      const { repo, tenantA, tenantB, mensajeA1 } = await crear();
      expect(await repo.existeCae(tenantA, "12345678901234")).toBe(false);
      await repo.guardarFacturas(tenantA, [filaDePrueba(tenantA, { mensajeId: mensajeA1 })]);
      expect(await repo.existeCae(tenantA, "12345678901234")).toBe(true);
      expect(await repo.existeCae(tenantA, "99999999999999")).toBe(false);
      expect(await repo.existeCae(tenantB, "12345678901234")).toBe(false);
    });

    it("facturasDeMensaje: estado, causal y clave; acotado por mensaje y tenant (orden no especificado)", async () => {
      const { repo, tenantA, tenantB, mensajeA1, mensajeA2 } = await crear();
      await repo.guardarFacturas(tenantA, [
        filaDePrueba(tenantA, { mensajeId: mensajeA1 }),
        filaDePrueba(tenantA, { mensajeId: mensajeA1, claveDedup: "r", estado: "rechazada", causal: "sumas,cae" }),
        filaDePrueba(tenantA, { mensajeId: mensajeA2, claveDedup: "z" }),
      ]);
      const l = await repo.facturasDeMensaje(tenantA, mensajeA1);
      expect(l).toHaveLength(2);
      expect(l).toEqual(
        expect.arrayContaining([
          { id: expect.any(String), estado: "en_espera", causal: "pendiente_validacion_cqr", claveDedup: CLAVE },
          { id: expect.any(String), estado: "rechazada", causal: "sumas,cae", claveDedup: "r" },
        ]),
      );
      expect(await repo.facturasDeMensaje(tenantB, mensajeA1)).toEqual([]);
    });
  });

  describe(`contrato FacturasRepo.guardarFacturasDeMensaje: ${nombre}`, () => {
    const f = (e: EscenarioFacturas, over: Partial<FilaFacturaConControles> = {}) =>
      filaDePrueba(e.tenantA, { mensajeId: e.mensajeA1, ...over });

    it("primera vez: inserta con sus controles y yaPersistido false", async () => {
      const e = await crear();
      const r = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [f(e)]);
      expect(r.yaPersistido).toBe(false);
      expect(r.duplicadas).toEqual([]);
      expect(r.insertadas).toEqual([{ id: expect.any(String), claveDedup: CLAVE }]);
      expect((await e.controlesDe(r.insertadas[0]!.id)).map((c) => c.nombre).sort()).toEqual(["cae_repetido", "sumas"]);
    });

    it("segunda llamada para el mismo mensaje: no inserta nada, ni con claves null", async () => {
      const e = await crear();
      const items = () => [f(e, { claveDedup: null }), f(e, { claveDedup: null }), f(e)];
      const a = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, items());
      expect(a.insertadas).toHaveLength(3);
      const b = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, items());
      expect(b).toEqual({ yaPersistido: true, insertadas: [], duplicadas: [] });
      expect(await e.repo.facturasDeMensaje(e.tenantA, e.mensajeA1)).toHaveLength(3);
    });

    it("reintento con claves DISTINTAS (extracción no determinística): tampoco inserta", async () => {
      const e = await crear();
      await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [f(e)]);
      const b = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [f(e, { claveDedup: "30712345671|factura|A|00004|00012346" })]);
      expect(b).toEqual({ yaPersistido: true, insertadas: [], duplicadas: [] });
      expect(await e.repo.facturasDeMensaje(e.tenantA, e.mensajeA1)).toHaveLength(1);
    });

    it("dos mensajes distintos con la misma clave: el segundo recibe duplicadas (dedup entre mensajes)", async () => {
      const e = await crear();
      await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [f(e)]);
      const b = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA2, [f(e, { mensajeId: e.mensajeA2 })]);
      expect(b).toEqual({ yaPersistido: false, insertadas: [], duplicadas: [{ claveDedup: CLAVE }] });
    });

    it("mensaje de otro tenant: lanza y no inserta", async () => {
      const e = await crear();
      await expect(e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeB1, [f(e, { mensajeId: e.mensajeB1 })])).rejects.toThrow(/mensaje/i);
      await expect(e.repo.guardarFacturasDeMensaje(e.tenantB, e.mensajeA1, [])).rejects.toThrow(/mensaje/i);
      expect(await e.repo.facturasDeMensaje(e.tenantA, e.mensajeB1)).toEqual([]);
      expect(await e.repo.facturasDeMensaje(e.tenantB, e.mensajeB1)).toEqual([]);
    });

    it("items con otro mensajeId u otro tenant: lanza antes de tocar nada", async () => {
      const e = await crear();
      await expect(e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [f(e), f(e, { mensajeId: e.mensajeA2, claveDedup: "x" })])).rejects.toThrow(/mensaje/i);
      await expect(e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [filaDePrueba(e.tenantB, { mensajeId: e.mensajeA1 })])).rejects.toThrow(/otro tenant/);
      expect(await e.repo.facturasDeMensaje(e.tenantA, e.mensajeA1)).toEqual([]);
    });

    it("lista vacía: llamada válida, yaPersistido false, no inserta, y no 'marca' el mensaje", async () => {
      const e = await crear();
      expect(await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [])).toEqual({ yaPersistido: false, insertadas: [], duplicadas: [] });
      const r = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [f(e)]);
      expect(r.yaPersistido).toBe(false);
      expect(r.insertadas).toHaveLength(1);
    });

    it("llamadas concurrentes para el mismo mensaje: se persiste una sola vez", async () => {
      const e = await crear();
      const rs = await Promise.all(
        Array.from({ length: 4 }, () => e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [f(e, { claveDedup: null })])),
      );
      expect(rs.filter((r) => !r.yaPersistido)).toHaveLength(1);
      expect(rs.filter((r) => r.yaPersistido)).toHaveLength(3);
      expect(await e.repo.facturasDeMensaje(e.tenantA, e.mensajeA1)).toHaveLength(1);
    });

    it("un importe fuera de rango (1e12) no tumba el lote: se guarda rechazada con el importe en NULL y la válida también", async () => {
      const e = await crear();
      const ctx = { empresas: [], caeRepetido: false, ahora: new Date("2026-10-05T12:00:00.000Z") };
      const meta = { tenantId: e.tenantA, mensajeId: e.mensajeA1, remitente: "ana@prov.com", canal: "email" as const };
      const mala = facturaExtraida({
        numero: "00000002",
        cae: "22222222222222",
        importes: { neto_gravado: 1e12, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: 121 },
      });
      const buena = facturaExtraida();
      const filas = [mala, buena].map((x) => construirFilaFactura(x, verificarFactura(x), ctx, meta)!);
      expect(filas[0]!.neto).toBeNull();
      expect(filas[0]!.estado).toBe("rechazada");
      const r = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, filas);
      expect(r.insertadas).toHaveLength(2);
      const l = await e.repo.facturasDeMensaje(e.tenantA, e.mensajeA1);
      expect(l.map((x) => x.estado).sort()).toEqual(["en_espera", "rechazada"]);
    });

    it("NUL en cadenas del modelo (CAE, CUIT, razón social, moneda): se guarda saneada y no tumba la transacción (SQLSTATE 22021 en PG)", async () => {
      const e = await crear();
      const ctx = { empresas: [], caeRepetido: false, ahora: new Date("2026-10-05T12:00:00.000Z") };
      const meta = { tenantId: e.tenantA, mensajeId: e.mensajeA1, remitente: "ana@prov.com", canal: "email" as const };
      const x = facturaExtraida({
        cae: "1234\u00005678901234",
        moneda: "AR\u0000S",
        emisor: { cuit: "30-71234\u0000567-1", razon_social: "Proveedor\u0000 SA" },
        observaciones: ["ilegible\u0000"],
      });
      const fila = construirFilaFactura(x, verificarFactura(x), ctx, meta)!;
      const r = await e.repo.guardarFacturasDeMensaje(e.tenantA, e.mensajeA1, [fila]);
      expect(r.insertadas).toHaveLength(1);
      expect(await e.repo.existeCae(e.tenantA, normalizarCae(x.cae)!)).toBe(true);
      expect(fila.cae).toBe("12345678901234");
    });
  });
}
