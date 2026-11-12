import { describe, expect, it } from "vitest";
import {
  MARGEN_SEGURIDAD_SEGUNDOS,
  TOPE_IDS_VENTANA,
  construirQueryListado,
  crearGmailPort,
  type GmailClientMinimo,
} from "./adapter.js";
import type { MensajeApi } from "./mapear-mensaje.js";

type ParamsList = { userId: string; labelIds?: string[]; q?: string; maxResults?: number; pageToken?: string };

/** Fake escrito a mano: sirve páginas de ids (newest-first, como Gmail) y registra las llamadas. */
function crearFake(opts: {
  paginas?: { ids: string[]; next?: string }[];
  mensaje?: MensajeApi;
  falla?: Error;
}) {
  const listCalls: ParamsList[] = [];
  const getCalls: { userId: string; id: string; format?: string }[] = [];
  const sendCalls: { userId: string; requestBody: { raw: string; threadId?: string } }[] = [];
  const paginas = opts.paginas ?? [];

  const client: GmailClientMinimo = {
    users: {
      messages: {
        async list(p) {
          if (opts.falla) throw opts.falla;
          listCalls.push(p);
          const idx = p.pageToken ? Number(p.pageToken) : 0;
          const pag = paginas[idx];
          return {
            data: {
              messages: pag ? pag.ids.map((id) => ({ id, threadId: `t-${id}` })) : undefined,
              nextPageToken: pag?.next ?? null,
            },
          };
        },
        async get(p) {
          if (opts.falla) throw opts.falla;
          getCalls.push(p);
          return { data: opts.mensaje ?? {} };
        },
        async send(p) {
          if (opts.falla) throw opts.falla;
          sendCalls.push(p);
          return { data: { id: "sent-1" } };
        },
      },
    },
  };
  return { client, listCalls, getCalls, sendCalls };
}

describe("construirQueryListado", () => {
  it("after:<unix segundos menos margen> y -from:me, exacto", () => {
    const desde = new Date(1_700_000_000_000);
    expect(construirQueryListado(desde)).toBe(`after:${1_700_000_000 - MARGEN_SEGURIDAD_SEGUNDOS} -from:me`);
  });

  it("el margen es 300s", () => {
    expect(MARGEN_SEGURIDAD_SEGUNDOS).toBe(300);
    expect(construirQueryListado(new Date(1_700_000_000_000))).toBe("after:1699999700 -from:me");
  });

  it("trunca milisegundos (segundos enteros)", () => {
    expect(construirQueryListado(new Date(1_700_000_000_999))).toBe("after:1699999700 -from:me");
  });
});

describe("crearGmailPort.listarNuevos", () => {
  const DESDE = new Date(1_700_000_000_000);

  it("pide INBOX con q exacta, userId me y 500 por página", async () => {
    const f = crearFake({ paginas: [{ ids: ["c", "b", "a"] }] });
    await crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 50 });
    expect(f.listCalls).toEqual([
      { userId: "me", labelIds: ["INBOX"], q: "after:1699999700 -from:me", maxResults: 500, pageToken: undefined },
    ]);
  });

  it("devuelve del más viejo al más nuevo (Gmail entrega newest-first)", async () => {
    const f = crearFake({ paginas: [{ ids: ["c", "b", "a"] }] });
    expect(await crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 10 })).toEqual({
      ids: ["a", "b", "c"],
      hayMas: false,
    });
  });

  it("ventana de 6 ids en 3 páginas con max 4: devuelve los 4 MÁS VIEJOS y hayMas true", async () => {
    const f = crearFake({
      paginas: [
        { ids: ["f", "e"], next: "1" },
        { ids: ["d", "c"], next: "2" },
        { ids: ["b", "a"] },
      ],
    });
    const r = await crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 4 });
    expect(r).toEqual({ ids: ["a", "b", "c", "d"], hayMas: true });
    expect(f.listCalls.map((c) => c.pageToken)).toEqual([undefined, "1", "2"]);
  });

  it("max >= ventana: devuelve todo y hayMas false (también con max igual a la ventana)", async () => {
    const f = crearFake({ paginas: [{ ids: ["c", "b"], next: "1" }, { ids: ["a"] }] });
    expect(await crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 3 })).toEqual({
      ids: ["a", "b", "c"],
      hayMas: false,
    });
    const g = crearFake({ paginas: [{ ids: ["c", "b", "a"] }] });
    expect(await crearGmailPort(g.client).listarNuevos({ desde: DESDE, max: 100 })).toEqual({
      ids: ["a", "b", "c"],
      hayMas: false,
    });
  });

  it("tope duro: más de 2000 ids en la ventana lanza error explícito", async () => {
    expect(TOPE_IDS_VENTANA).toBe(2000);
    const pag = (n: number, next?: string) => ({
      ids: Array.from({ length: 500 }, (_, i) => `p${n}-${i}`),
      next,
    });
    const f = crearFake({ paginas: [pag(0, "1"), pag(1, "2"), pag(2, "3"), pag(3, "4"), pag(4)] });
    await expect(crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 10 })).rejects.toThrow(/2000/);
  });

  it("exactamente el tope no lanza", async () => {
    const pag = (n: number, next?: string) => ({
      ids: Array.from({ length: 500 }, (_, i) => `p${n}-${i}`),
      next,
    });
    const f = crearFake({ paginas: [pag(0, "1"), pag(1, "2"), pag(2, "3"), pag(3)] });
    const r = await crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 10 });
    expect(r.ids).toHaveLength(10);
    expect(r.hayMas).toBe(true);
  });

  it("sin mensajes -> vacío y hayMas false", async () => {
    const f = crearFake({ paginas: [{ ids: [] }] });
    expect(await crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 10 })).toEqual({ ids: [], hayMas: false });
  });

  it("max <= 0 lanza (contrato inválido) sin llamar a la API", async () => {
    const f = crearFake({ paginas: [{ ids: ["a"] }] });
    await expect(crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 0 })).rejects.toThrow(/max/);
    expect(f.listCalls).toHaveLength(0);
  });

  it("propaga errores de la API", async () => {
    const f = crearFake({ falla: new Error("quota") });
    await expect(crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 5 })).rejects.toThrow("quota");
  });
});

describe("crearGmailPort.obtener", () => {
  it("usa format full y mapea el mensaje", async () => {
    const f = crearFake({
      mensaje: {
        id: "m1",
        threadId: "t1",
        internalDate: "1700000000000",
        payload: { headers: [{ name: "From", value: "a@b.com" }] },
      },
    });
    const m = await crearGmailPort(f.client).obtener("m1");
    expect(f.getCalls).toEqual([{ userId: "me", id: "m1", format: "full" }]);
    expect(m.from).toBe("a@b.com");
    expect(m.fechaInterna).toEqual(new Date(1_700_000_000_000));
  });

  it("propaga errores", async () => {
    const f = crearFake({ falla: new Error("404") });
    await expect(crearGmailPort(f.client).obtener("x")).rejects.toThrow("404");
  });
});

describe("crearGmailPort.enviar", () => {
  it("manda raw + threadId en requestBody y devuelve el id", async () => {
    const f = crearFake({});
    const r = await crearGmailPort(f.client).enviar({ threadId: "t9", raw: "UkFX" });
    expect(f.sendCalls).toEqual([{ userId: "me", requestBody: { raw: "UkFX", threadId: "t9" } }]);
    expect(r).toEqual({ id: "sent-1" });
  });

  it("propaga errores", async () => {
    const f = crearFake({ falla: new Error("403") });
    await expect(crearGmailPort(f.client).enviar({ threadId: "t", raw: "x" })).rejects.toThrow("403");
  });

  it("falla si la API no devuelve id", async () => {
    const client: GmailClientMinimo = {
      users: {
        messages: {
          list: async () => ({ data: {} }),
          get: async () => ({ data: {} }),
          send: async () => ({ data: {} }),
        },
      },
    };
    await expect(crearGmailPort(client).enviar({ threadId: "t", raw: "x" })).rejects.toThrow(/id/);
  });
});
