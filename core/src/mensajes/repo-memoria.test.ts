import { describe, expect, it } from "vitest";
import { contratoMensajesRepo } from "./repo-contrato.js";
import { crearMensajesRepoMemoria } from "./repo-memoria.js";

contratoMensajesRepo("memoria", () => {
  const repo = crearMensajesRepoMemoria({
    tenants: { rochester: "tenant-a", otro: "tenant-b" },
    maestro: {
      "tenant-a": [
        { email: "ana@prov.com", activo: true },
        { email: "bob@prov.com", activo: false },
        { email: null, activo: true },
      ],
    },
  });
  return { repo, tenantA: "tenant-a", tenantB: "tenant-b", slugA: "rochester" };
});

describe("crearMensajesRepoMemoria (extras de test)", () => {
  it("expone la fila para inspección", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: "t" } });
    const { id } = await repo.registrarSiNuevo({
      tenantId: "t",
      gmailMessageId: "m1",
      threadId: "th",
      remitente: null,
      asunto: null,
    });
    await repo.marcar("t", id, { estado: "ignorado", motivoIgnorado: "dry_run" });
    expect(repo.fila("m1")).toMatchObject({ id, estado: "ignorado", motivoIgnorado: "dry_run", remitente: null });
  });

  it("marcar guarda resultado y resumen de extracción: undefined no toca, null limpia", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: "t" } });
    const { id } = await repo.registrarSiNuevo({ tenantId: "t", gmailMessageId: "m1", threadId: "th", remitente: null, asunto: null });
    expect(repo.fila("m1")).toMatchObject({ extraccionResultado: null, extraccionResumen: null });
    await repo.marcar("t", id, { estado: "aceptado", extraccionResultado: "ok", extraccionResumen: { adjuntos: 1 } });
    expect(repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "ok", extraccionResumen: { adjuntos: 1 } });
    await repo.marcar("t", id, { error: "x" });
    expect(repo.fila("m1")).toMatchObject({ extraccionResultado: "ok", extraccionResumen: { adjuntos: 1 } });
    await repo.marcar("t", id, { extraccionResultado: null, extraccionResumen: null });
    expect(repo.fila("m1")).toMatchObject({ extraccionResultado: null, extraccionResumen: null });
  });

  it("marcar guarda la vista previa de respuesta: undefined no toca, null limpia", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: "t" } });
    const { id } = await repo.registrarSiNuevo({ tenantId: "t", gmailMessageId: "m1", threadId: "th", remitente: "eve@otro.com", asunto: "Factura 1" });
    const preview = {
      tipo: "rebote" as const, destinatario: "eve@otro.com", asunto: "Re: Factura 1",
      cuerpo: "Hola", causal: "remitente_no_autorizado", dryRun: true, enviado: false,
    };
    await repo.marcar("t", id, { estado: "ignorado", motivoIgnorado: "dry_run", respuestaPreview: preview });
    expect(repo.fila("m1")?.respuestaPreview).toEqual(preview);
    await repo.marcar("t", id, { error: "x" });
    expect(repo.fila("m1")?.respuestaPreview).toEqual(preview);
    await repo.marcar("t", id, { respuestaPreview: null });
    expect(repo.fila("m1")?.respuestaPreview).toBeNull();
  });
});
