import { PgDialect } from "drizzle-orm/pg-core";
import type { SQL } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { filaDePrueba } from "./repo-contrato.js";
import { crearFacturasRepoDrizzle, type EjecutorTx } from "./repo-drizzle.js";

type Fila = Record<string, unknown>;
type Paso = Fila[] | Error;

/** Ejecutor a mano: compila cada query, responde guiones y registra begin/commit/rollback de la transacción. */
function crearEjecutor(pasos: Paso[]) {
  const llamadas: { sql: string; params: unknown[]; enTx: boolean }[] = [];
  const eventos: string[] = [];
  const cola = [...pasos];
  let enTx = false;
  const execute = async (q: SQL) => {
    const { sql, params } = new PgDialect().sqlToQuery(q);
    llamadas.push({ sql, params, enTx });
    const paso = cola.shift() ?? [];
    if (paso instanceof Error) throw paso;
    return paso;
  };
  const ejecutor: EjecutorTx = {
    execute,
    async transaction(fn) {
      eventos.push("begin");
      enTx = true;
      try {
        const r = await fn({ execute });
        eventos.push("commit");
        return r;
      } catch (e) {
        eventos.push("rollback");
        throw e;
      } finally {
        enTx = false;
      }
    },
  };
  return { ejecutor, llamadas, eventos };
}

describe("crearFacturasRepoDrizzle (con ejecutor falso)", () => {
  it("cargarEmpresas mapea filas y no abre transacción", async () => {
    const { ejecutor, eventos } = crearEjecutor([[{ id: "e1", cuit: "30500010912" }, { id: "e2", cuit: null }]]);
    expect(await crearFacturasRepoDrizzle(ejecutor).cargarEmpresas("t1")).toEqual([
      { id: "e1", cuit: "30500010912" },
      { id: "e2", cuit: null },
    ]);
    expect(eventos).toEqual([]);
  });

  it("existeCae: true si vuelve una fila, false si no", async () => {
    expect(await crearFacturasRepoDrizzle(crearEjecutor([[{ existe: 1 }]]).ejecutor).existeCae("t1", "1")).toBe(true);
    expect(await crearFacturasRepoDrizzle(crearEjecutor([[]]).ejecutor).existeCae("t1", "1")).toBe(false);
  });

  it("guardarFacturas: todo en UNA transacción; inserta factura, luego sus controles", async () => {
    const { ejecutor, llamadas, eventos } = crearEjecutor([[{ id: "f1" }], []]);
    const r = await crearFacturasRepoDrizzle(ejecutor).guardarFacturas("t1", [filaDePrueba("t1")]);
    expect(r).toEqual({ insertadas: [{ id: "f1", claveDedup: "30712345671|factura|A|00004|00012345" }], duplicadas: [] });
    expect(eventos).toEqual(["begin", "commit"]);
    expect(llamadas).toHaveLength(2);
    expect(llamadas.every((l) => l.enTx)).toBe(true);
    expect(llamadas[0]!.sql).toContain("insert into facturas");
    expect(llamadas[1]!.sql).toContain("insert into controles");
    expect(llamadas[1]!.params.slice(-2)).toEqual(["f1", "t1"]);
  });

  it("si el insert no devuelve fila (conflicto) => duplicada y NO inserta controles", async () => {
    const { ejecutor, llamadas } = crearEjecutor([[]]);
    const r = await crearFacturasRepoDrizzle(ejecutor).guardarFacturas("t1", [filaDePrueba("t1")]);
    expect(r).toEqual({ insertadas: [], duplicadas: [{ claveDedup: "30712345671|factura|A|00004|00012345" }] });
    expect(llamadas).toHaveLength(1);
  });

  it("mezcla de nuevas y duplicadas en el orden recibido", async () => {
    const { ejecutor } = crearEjecutor([[{ id: "f1" }], [], [], [{ id: "f3" }], []]);
    const r = await crearFacturasRepoDrizzle(ejecutor).guardarFacturas("t1", [
      filaDePrueba("t1", { claveDedup: "a" }),
      filaDePrueba("t1", { claveDedup: "b" }),
      filaDePrueba("t1", { claveDedup: null }),
    ]);
    expect(r.insertadas).toEqual([{ id: "f1", claveDedup: "a" }, { id: "f3", claveDedup: null }]);
    expect(r.duplicadas).toEqual([{ claveDedup: "b" }]);
  });

  it("si falla la SEGUNDA sentencia (controles) => rollback y el error se propaga", async () => {
    const { ejecutor, eventos, llamadas } = crearEjecutor([[{ id: "f1" }], new Error("boom")]);
    await expect(crearFacturasRepoDrizzle(ejecutor).guardarFacturas("t1", [filaDePrueba("t1"), filaDePrueba("t1", { claveDedup: "b" })])).rejects.toThrow("boom");
    expect(eventos).toEqual(["begin", "rollback"]);
    expect(llamadas).toHaveLength(2);
  });

  it("un item de otro tenant => error antes de abrir transacción ni tocar la DB", async () => {
    const { ejecutor, eventos, llamadas } = crearEjecutor([]);
    await expect(crearFacturasRepoDrizzle(ejecutor).guardarFacturas("t1", [filaDePrueba("t2")])).rejects.toThrow(/otro tenant/);
    expect(eventos).toEqual([]);
    expect(llamadas).toEqual([]);
  });

  it("lista vacía: no abre transacción", async () => {
    const { ejecutor, eventos } = crearEjecutor([]);
    expect(await crearFacturasRepoDrizzle(ejecutor).guardarFacturas("t1", [])).toEqual({ insertadas: [], duplicadas: [] });
    expect(eventos).toEqual([]);
  });

  it("una factura sin controles solo inserta la factura", async () => {
    const { ejecutor, llamadas } = crearEjecutor([[{ id: "f1" }]]);
    await crearFacturasRepoDrizzle(ejecutor).guardarFacturas("t1", [filaDePrueba("t1", { controles: [] })]);
    expect(llamadas).toHaveLength(1);
  });

  describe("guardarFacturasDeMensaje", () => {
    const item = (over = {}) => filaDePrueba("t1", { mensajeId: "m1", ...over });

    it("bloquea el mensaje, verifica que no haya facturas e inserta, todo en una transacción", async () => {
      const { ejecutor, llamadas, eventos } = crearEjecutor([[{ id: "m1" }], [], [{ id: "f1" }], []]);
      const r = await crearFacturasRepoDrizzle(ejecutor).guardarFacturasDeMensaje("t1", "m1", [item()]);
      expect(r).toEqual({ yaPersistido: false, insertadas: [{ id: "f1", claveDedup: "30712345671|factura|A|00004|00012345" }], duplicadas: [] });
      expect(eventos).toEqual(["begin", "commit"]);
      expect(llamadas.every((l) => l.enTx)).toBe(true);
      expect(llamadas[0]!.sql).toContain("from mensajes_entrantes");
      expect(llamadas[0]!.sql).toContain("for update");
      expect(llamadas[1]!.sql).toContain("from facturas");
      expect(llamadas[2]!.sql).toContain("insert into facturas");
      expect(llamadas[3]!.sql).toContain("insert into controles");
    });

    it("si el mensaje ya tiene facturas: yaPersistido true y no inserta", async () => {
      const { ejecutor, llamadas, eventos } = crearEjecutor([[{ id: "m1" }], [{ existe: 1 }]]);
      const r = await crearFacturasRepoDrizzle(ejecutor).guardarFacturasDeMensaje("t1", "m1", [item()]);
      expect(r).toEqual({ yaPersistido: true, insertadas: [], duplicadas: [] });
      expect(llamadas).toHaveLength(2);
      expect(eventos).toEqual(["begin", "commit"]);
    });

    it("mensaje inexistente o de otro tenant (el lock no devuelve fila): lanza y hace rollback", async () => {
      const { ejecutor, llamadas, eventos } = crearEjecutor([[]]);
      await expect(crearFacturasRepoDrizzle(ejecutor).guardarFacturasDeMensaje("t1", "m1", [item()])).rejects.toThrow(/mensaje/i);
      expect(llamadas).toHaveLength(1);
      expect(eventos).toEqual(["begin", "rollback"]);
    });

    it("items de otro mensaje o tenant: lanza sin abrir transacción", async () => {
      const { ejecutor, eventos, llamadas } = crearEjecutor([]);
      const repo = crearFacturasRepoDrizzle(ejecutor);
      await expect(repo.guardarFacturasDeMensaje("t1", "m1", [item({ mensajeId: "m2" })])).rejects.toThrow(/mensaje/i);
      await expect(repo.guardarFacturasDeMensaje("t1", "m1", [item({ tenantId: "t2" })])).rejects.toThrow(/otro tenant/);
      expect(eventos).toEqual([]);
      expect(llamadas).toEqual([]);
    });

    it("lista vacía: igual valida el mensaje y no inserta", async () => {
      const { ejecutor, llamadas } = crearEjecutor([[{ id: "m1" }], []]);
      expect(await crearFacturasRepoDrizzle(ejecutor).guardarFacturasDeMensaje("t1", "m1", [])).toEqual({
        yaPersistido: false,
        insertadas: [],
        duplicadas: [],
      });
      expect(llamadas).toHaveLength(2);
    });

    it("falla en una inserción: rollback", async () => {
      const { ejecutor, eventos } = crearEjecutor([[{ id: "m1" }], [], [{ id: "f1" }], new Error("boom")]);
      await expect(crearFacturasRepoDrizzle(ejecutor).guardarFacturasDeMensaje("t1", "m1", [item()])).rejects.toThrow("boom");
      expect(eventos).toEqual(["begin", "rollback"]);
    });
  });

  it("facturasDeMensaje mapea las filas", async () => {
    const { ejecutor } = crearEjecutor([[{ id: "f1", estado: "rechazada", causal: "sumas", clave_dedup: null }]]);
    expect(await crearFacturasRepoDrizzle(ejecutor).facturasDeMensaje("t1", "m1")).toEqual([
      { id: "f1", estado: "rechazada", causal: "sumas", claveDedup: null },
    ]);
  });
});
