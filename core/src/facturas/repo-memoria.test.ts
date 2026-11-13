import { describe, expect, it } from "vitest";
import { contratoFacturasRepo, filaDePrueba } from "./repo-contrato.js";
import { crearFacturasRepoMemoria } from "./repo-memoria.js";

const empresas = {
  "tenant-a": [
    { id: "e1", cuit: "30500010912" },
    { id: "e2", cuit: null },
  ],
};

contratoFacturasRepo("memoria", () => {
  const repo = crearFacturasRepoMemoria({ empresas, mensajes: { "tenant-a": ["ma1", "ma2"], "tenant-b": ["mb1"] } });
  return {
    repo,
    tenantA: "tenant-a",
    tenantB: "tenant-b",
    mensajeA1: "ma1",
    mensajeA2: "ma2",
    mensajeB1: "mb1",
    controlesDe: async (id) => repo.controlesDe(id),
  };
});

describe("crearFacturasRepoMemoria: atomicidad", () => {
  it("si falla el guardado de controles, se revierte TODA la llamada (también facturas ya 'insertadas')", async () => {
    let controlesVistos = 0;
    const repo = crearFacturasRepoMemoria({
      empresas,
      antesDe: (evento) => {
        if (evento === "controles" && ++controlesVistos === 2) throw new Error("falla simulada");
      },
    });
    await expect(
      repo.guardarFacturas("tenant-a", [filaDePrueba("tenant-a", { claveDedup: "a" }), filaDePrueba("tenant-a", { claveDedup: "b" })]),
    ).rejects.toThrow("falla simulada");
    expect(await repo.facturasDeMensaje("tenant-a", "msg-1")).toEqual([]);
    expect(await repo.existeCae("tenant-a", "12345678901234")).toBe(false);
    // y la clave quedó libre: reintentar inserta
    const r = await repo.guardarFacturas("tenant-a", [filaDePrueba("tenant-a", { claveDedup: "a" })]);
    expect(r.insertadas).toHaveLength(1);
  });

  it("guardarFacturasDeMensaje: una falla a mitad revierte todo y el mensaje sigue sin persistir", async () => {
    let vistos = 0;
    const repo = crearFacturasRepoMemoria({
      empresas,
      mensajes: { "tenant-a": ["ma1"] },
      antesDe: (evento) => {
        if (evento === "controles" && ++vistos === 2) throw new Error("falla simulada");
      },
    });
    const items = [
      filaDePrueba("tenant-a", { mensajeId: "ma1", claveDedup: "a" }),
      filaDePrueba("tenant-a", { mensajeId: "ma1", claveDedup: "b" }),
    ];
    await expect(repo.guardarFacturasDeMensaje("tenant-a", "ma1", items)).rejects.toThrow("falla simulada");
    expect(repo.filas()).toEqual([]);
    const r = await repo.guardarFacturasDeMensaje("tenant-a", "ma1", items);
    expect(r.yaPersistido).toBe(false);
    expect(r.insertadas).toHaveLength(2);
  });

  it("si falla el insert de la factura, tampoco queda nada", async () => {
    const repo = crearFacturasRepoMemoria({
      empresas,
      antesDe: (evento) => {
        if (evento === "factura") throw new Error("falla simulada");
      },
    });
    await expect(repo.guardarFacturas("tenant-a", [filaDePrueba("tenant-a")])).rejects.toThrow("falla simulada");
    expect(repo.filas()).toEqual([]);
  });
});
