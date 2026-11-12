import { describe, expect, it } from "vitest";
import { MARGEN_SEGURIDAD_SEGUNDOS, construirQueryListado, crearGmailPort, type GmailClientMinimo } from "./adapter.js";

type ParamsList = { userId: string; labelIds?: string[]; q?: string; maxResults?: number; pageToken?: string };

/** Fake escrito a mano: sirve páginas de ids (newest-first, como Gmail) y registra las llamadas. */
function crearFake(opts: {
  paginas?: { ids: string[]; next?: string }[];
  mensaje?: Record<string, unknown>;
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
  it("sin fecha: solo excluye mensajes propios", () => {
    expect(construirQueryListado(null)).toBe("-from:me");
  });

  it("con fecha: after:<unix segundos menos margen> y -from:me, exacto", () => {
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
  it("pide INBOX con q exacta, userId me y maxResults", async () => {
    const f = crearFake({ paginas: [{ ids: ["c", "b", "a"] }] });
    await crearGmailPort(f.client).listarNuevos({ desde: new Date(1_700_000_000_000), max: 50 });
    expect(f.listCalls).toEqual([
      { userId: "me", labelIds: ["INBOX"], q: "after:1699999700 -from:me", maxResults: 50, pageToken: undefined },
    ]);
  });

  it("devuelve del más viejo al más nuevo (Gmail entrega newest-first)", async () => {
    const f = crearFake({ paginas: [{ ids: ["c", "b", "a"] }] });
    expect(await crearGmailPort(f.client).listarNuevos({ desde: null, max: 10 })).toEqual(["a", "b", "c"]);
  });

  it("sigue la paginación hasta agotar páginas", async () => {
    const f = crearFake({
      paginas: [
        { ids: ["e", "d"], next: "1" },
        { ids: ["c", "b"], next: "2" },
        { ids: ["a"] },
      ],
    });
    const ids = await crearGmailPort(f.client).listarNuevos({ desde: null, max: 10 });
    expect(ids).toEqual(["a", "b", "c", "d", "e"]);
    expect(f.listCalls.map((c) => c.pageToken)).toEqual([undefined, "1", "2"]);
  });

  it("corta en max, no pide páginas de más y pide solo lo que falta", async () => {
    const f = crearFake({
      paginas: [
        { ids: ["e", "d", "c"], next: "1" },
        { ids: ["b", "a"], next: "2" },
        { ids: ["z"] },
      ],
    });
    const ids = await crearGmailPort(f.client).listarNuevos({ desde: null, max: 4 });
    expect(ids).toEqual(["b", "c", "d", "e"]);
    expect(f.listCalls).toHaveLength(2);
    expect(f.listCalls[1]?.maxResults).toBe(1);
  });

  it("sin mensajes -> lista vacía", async () => {
    const f = crearFake({ paginas: [{ ids: [] }] });
    expect(await crearGmailPort(f.client).listarNuevos({ desde: null, max: 10 })).toEqual([]);
  });

  it("max <= 0 -> vacío sin llamar a la API", async () => {
    const f = crearFake({ paginas: [{ ids: ["a"] }] });
    expect(await crearGmailPort(f.client).listarNuevos({ desde: null, max: 0 })).toEqual([]);
    expect(f.listCalls).toHaveLength(0);
  });

  it("propaga errores de la API", async () => {
    const f = crearFake({ falla: new Error("quota") });
    await expect(crearGmailPort(f.client).listarNuevos({ desde: null, max: 5 })).rejects.toThrow("quota");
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
