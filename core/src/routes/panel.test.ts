import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { LIMITE_MAX, armarRespuestaPanel, iso, montarPanel, type LecturaPanel } from "./panel.js";

const TOKEN = "token-de-prueba-panel-0123456789";
const MODO = { bounceDryRun: true, extraccion: false, polling: true };

function lecturaFalsa(llamadas: number[]) {
  return async (limite: number): Promise<LecturaPanel> => {
    llamadas.push(limite);
    return {
      total: 1,
      conteos: { ignorado_dry_run: 1 },
      sync: [{ fuente: "gmail", ultimoPollOkEn: "2026-12-15T15:20:00.000Z" }],
      mensajes: [{
        recibidoEn: "2026-12-15T15:19:00.000Z", remitente: "x@ejemplo.com", asunto: "A".repeat(300),
        estado: "ignorado", causal: "remitente_no_autorizado", motivo: "dry_run", seHabriaRebotado: true,
        reboteEnviadoEn: null, extraccionResultado: null,
        respuesta: {
          corresponde: true, enviada: false, dryRun: true, tipo: "rebote",
          destinatario: "x@ejemplo.com", asunto: "Re: A", cuerpo: "Hola,\n\nLa factura NO fue procesada ni cargada.",
          causal: "remitente_no_autorizado",
          motivo: "Respuesta que se enviaría (modo prueba / no enviada).",
        },
        facturas: [],
      }],
    };
  };
}

describe("panel de lectura", () => {
  it("apagado sin PANEL_LECTURA_TOKEN: la ruta no existe", async () => {
    const app = Fastify();
    const r = await montarPanel(app, {}, { leer: lecturaFalsa([]), modo: MODO });
    expect(r.habilitado).toBe(false);
    const res = await app.inject({ method: "GET", url: "/panel/mensajes" });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("exige el token (401) y no lee la base sin él", async () => {
    const llamadas: number[] = [];
    const app = Fastify();
    await montarPanel(app, { PANEL_LECTURA_TOKEN: TOKEN }, { leer: lecturaFalsa(llamadas), modo: MODO });
    for (const authorization of [undefined, "Bearer otro-token", "Basic abc"]) {
      const res = await app.inject({ method: "GET", url: "/panel/mensajes", headers: authorization ? { authorization } : {} });
      expect(res.statusCode).toBe(401);
    }
    expect(llamadas).toEqual([]);
    await app.close();
  });

  it("con token devuelve los mensajes, recorta el asunto y topea el límite", async () => {
    const llamadas: number[] = [];
    const app = Fastify();
    await montarPanel(app, { PANEL_LECTURA_TOKEN: TOKEN }, { leer: lecturaFalsa(llamadas), modo: MODO });
    const res = await app.inject({ method: "GET", url: "/panel/mensajes?limite=99999", headers: { authorization: "Bearer " + TOKEN } });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.ok).toBe(true);
    expect(body.modo.bounceDryRun).toBe(true);
    expect(body.mensajes[0].asunto.length).toBeLessThanOrEqual(120);
    expect(body.mensajes[0].seHabriaRebotado).toBe(true);
    expect(body.mensajes[0].respuesta.dryRun).toBe(true);
    expect(body.mensajes[0].respuesta.enviada).toBe(false);
    expect(body.mensajes[0].respuesta.cuerpo).toContain("NO fue procesada");
    expect(llamadas).toEqual([LIMITE_MAX]);
    await app.close();
  });

  it("si la base falla responde 503 sin detalles", async () => {
    const app = Fastify();
    await montarPanel(app, { PANEL_LECTURA_TOKEN: TOKEN }, {
      leer: async () => { throw new Error("password authentication failed for user secreto"); },
      modo: MODO,
    });
    const res = await app.inject({ method: "GET", url: "/panel/mensajes", headers: { authorization: "Bearer " + TOKEN } });
    expect(res.statusCode).toBe(503);
    expect(res.body).not.toContain("secreto");
    await app.close();
  });
});

describe("armarRespuestaPanel", () => {
  it("usa la vista previa persistida y marca dry-run / no enviada", () => {
    const r = armarRespuestaPanel({
      estado: "ignorado", causal: "remitente_no_autorizado", motivo: "dry_run",
      remitente: "eve@otro.com", asunto: "Factura 1", reboteEnviadoEn: null, bounceDryRun: true,
      preview: {
        tipo: "rebote", destinatario: "eve@otro.com", asunto: "Re: Factura 1",
        cuerpo: "Hola,\n\nLa factura NO fue procesada ni cargada.",
        causal: "remitente_no_autorizado", dryRun: true, enviado: false,
      },
    });
    expect(r).toMatchObject({
      corresponde: true, enviada: false, dryRun: true, destinatario: "eve@otro.com",
    });
    expect(r.motivo).toMatch(/no enviada/);
    expect(r.cuerpo).toContain("NO fue procesada");
  });

  it("reconstruye el rebote de filas viejas en dry-run aunque no haya preview persistida", () => {
    const r = armarRespuestaPanel({
      estado: "ignorado", causal: "remitente_inactivo", motivo: "dry_run",
      remitente: "inactivo@prov.com", asunto: "Factura vieja", reboteEnviadoEn: null,
      preview: null, bounceDryRun: true,
    });
    expect(r.corresponde).toBe(true);
    expect(r.enviada).toBe(false);
    expect(r.destinatario).toBe("inactivo@prov.com");
    expect(r.asunto).toBe("Re: Factura vieja");
    expect(r.cuerpo).toContain("no está vigente");
  });

  it("si el mail fue aceptado indica que no corresponde responder", () => {
    const r = armarRespuestaPanel({
      estado: "aceptado", causal: null, motivo: null, remitente: "ana@prov.com",
      asunto: "Factura", reboteEnviadoEn: null, preview: null, bounceDryRun: true,
    });
    expect(r.corresponde).toBe(false);
    expect(r.cuerpo).toBeNull();
    expect(r.motivo).toMatch(/no responde/);
  });
});

describe("iso", () => {
  it("interpreta los timestamp sin zona como UTC", () => {
    expect(iso("2026-12-15 15:22:53.251")).toBe("2026-12-15T15:22:53.251Z");
    expect(iso(new Date("2026-12-15T15:22:53.251Z"))).toBe("2026-12-15T15:22:53.251Z");
    expect(iso("2026-12-15 12:22:53-03")).toBe("2026-12-15T15:22:53.000Z");
    expect(iso(null)).toBeNull();
  });
});
