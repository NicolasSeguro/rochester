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
  const desde = new Date(1_700_000_000_000);

  it("after:<unix segundos menos margen> y -from:me, exacto", () => {
    expect(construirQueryListado(desde)).toBe(`after:${1_700_000_000 - MARGEN_SEGURIDAD_SEGUNDOS} -from:me`);
  });

  it("el margen es 300s", () => {
    expect(MARGEN_SEGURIDAD_SEGUNDOS).toBe(300);
    expect(construirQueryListado(desde)).toBe("after:1699999700 -from:me");
  });

  it("trunca milisegundos (segundos enteros)", () => {
    expect(construirQueryListado(new Date(1_700_000_000_999))).toBe("after:1699999700 -from:me");
  });

  it("con cota superior agrega before:<segundos> entre after y -from:me", () => {
    expect(construirQueryListado(desde, 1_700_000_101)).toBe("after:1699999700 before:1700000101 -from:me");
  });
});

// ---------------------------------------------------------------------------------------------
// Buzón en memoria: Gmail newest-first, paginado, con after:/before: parseados de q.
// ---------------------------------------------------------------------------------------------
const T0 = 1_700_000_000_000;
type Msg = { id: string; ms: number; orden: number };

function crearBuzon(msgs: { id: string; ms: number }[] = []) {
  const buzon: Msg[] = msgs.map((m, orden) => ({ ...m, orden }));
  const listCalls: ParamsList[] = [];
  const getCalls: { userId: string; id: string; format?: string }[] = [];
  const agregar = (m: { id: string; ms: number }) => buzon.push({ ...m, orden: buzon.length });

  const client: GmailClientMinimo = {
    users: {
      messages: {
        async list(p) {
          listCalls.push(p);
          const after = /after:(\d+)/.exec(p.q ?? "")?.[1];
          const before = /before:(\d+)/.exec(p.q ?? "")?.[1];
          const ordenados = buzon
            .filter(
              (m) =>
                (after === undefined || m.ms > Number(after) * 1000) &&
                (before === undefined || m.ms < Number(before) * 1000),
            )
            .sort((a, b) => b.ms - a.ms || b.orden - a.orden);
          const size = p.maxResults ?? 100;
          const off = Number(p.pageToken ?? 0);
          return {
            data: {
              messages: ordenados.slice(off, off + size).map((m) => ({ id: m.id })),
              nextPageToken: off + size < ordenados.length ? String(off + size) : null,
            },
          };
        },
        async get(p) {
          getCalls.push(p);
          const m = buzon.find((x) => x.id === p.id);
          if (!m) throw new Error(`404 ${p.id}`);
          return {
            data: {
              id: m.id,
              threadId: `t-${m.id}`,
              internalDate: String(m.ms),
              payload: { headers: [{ name: "From", value: "a@b.com" }] },
            },
          };
        },
        async send() {
          return { data: { id: "sent" } };
        },
      },
    },
  };
  return { client, buzon, agregar, listCalls, getCalls };
}

const sinConocidos = async () => new Set<string>();
const serie = (n: number, pasoMs: number, prefijo = "m") =>
  Array.from({ length: n }, (_, i) => ({ id: `${prefijo}${i + 1}`, ms: T0 + (i + 1) * pasoMs }));

describe("crearGmailPort.listarNuevos - contrato", () => {
  const DESDE = new Date(T0);
  const AHORA = new Date(T0 + 10_000_000);

  it("ventana que entra: q exacta, 500 por página, cotaSuperior = inicio del ciclo, hayMas false", async () => {
    const b = crearBuzon([
      { id: "a", ms: T0 + 1000 },
      { id: "b", ms: T0 + 2000 },
      { id: "c", ms: T0 + 3000 },
    ]);
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 50, conocidos: sinConocidos });
    expect(r).toEqual({ ids: ["a", "b", "c"], hayMas: false, cotaSuperior: AHORA, ventanaCompleta: true });
    expect(b.listCalls).toEqual([
      { userId: "me", labelIds: ["INBOX"], q: "after:1699999700 -from:me", maxResults: 500, pageToken: undefined },
    ]);
  });

  it("pagina la ventana completa y devuelve oldest-first", async () => {
    const b = crearBuzon(serie(1200, 1000));
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 5000, conocidos: sinConocidos });
    expect(r.ids).toHaveLength(1200);
    expect(r.ids[0]).toBe("m1");
    expect(r.ids[1199]).toBe("m1200");
    expect(b.listCalls.map((c) => c.pageToken)).toEqual([undefined, "500", "1000"]);
  });

  it("los conocidos se filtran ANTES de cortar en max (no desplazan a los nuevos)", async () => {
    const b = crearBuzon(serie(10, 1000));
    const conocidos = async (ids: string[]) => new Set(ids.filter((id) => ["m1", "m2", "m3", "m4"].includes(id)));
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 3, conocidos });
    expect(r.ids).toEqual(["m5", "m6", "m7"]);
    expect(r.ventanaCompleta).toBe(false);
    expect(r.hayMas).toBe(true);
  });

  it("conocidos recibe los ids de la ventana (una sola llamada)", async () => {
    const b = crearBuzon(serie(4, 1000));
    const vistos: string[][] = [];
    await crearGmailPort(b.client, () => AHORA).listarNuevos({
      desde: DESDE,
      max: 10,
      conocidos: async (ids) => {
        vistos.push(ids);
        return new Set();
      },
    });
    expect(vistos).toHaveLength(1);
    expect([...vistos[0]!].sort()).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("max exacto = desconocidos: ventanaCompleta true; max menor: false", async () => {
    const b = crearBuzon(serie(5, 1000));
    const p = crearGmailPort(b.client, () => AHORA);
    expect((await p.listarNuevos({ desde: DESDE, max: 5, conocidos: sinConocidos })).ventanaCompleta).toBe(true);
    const r = await p.listarNuevos({ desde: DESDE, max: 4, conocidos: sinConocidos });
    expect(r.ids).toEqual(["m1", "m2", "m3", "m4"]);
    expect(r.ventanaCompleta).toBe(false);
    expect(r.hayMas).toBe(true);
  });

  it("ventana vacía", async () => {
    const b = crearBuzon([]);
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 5, conocidos: sinConocidos });
    expect(r).toEqual({ ids: [], hayMas: false, cotaSuperior: AHORA, ventanaCompleta: true });
  });

  it("ventana sobre el tope: NO lanza, achica a la sub-ventana más vieja con before: exacto", async () => {
    const b = crearBuzon(serie(2100, 1000));
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 50, conocidos: sinConocidos });
    // las 2001 más nuevas son m100..m2100; la más vieja vista es m100 -> before = ceil(T0s+100)+1
    expect(b.getCalls).toEqual([{ userId: "me", id: "m100", format: "minimal" }]);
    expect([...new Set(b.listCalls.map((c) => c.q))]).toEqual([
      "after:1699999700 -from:me",
      "after:1699999700 before:1700000101 -from:me",
    ]);
    expect(r.ids).toEqual(Array.from({ length: 50 }, (_, i) => `m${i + 1}`));
    expect(r.cotaSuperior).toEqual(new Date(1_700_000_101_000));
    expect(r.ventanaCompleta).toBe(false);
    expect(r.hayMas).toBe(true);
  });

  it("sub-ventana que entra completa: ventanaCompleta true, cota < inicio => hayMas true", async () => {
    const b = crearBuzon(serie(2100, 1000));
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 500, conocidos: sinConocidos });
    expect(r.ids).toHaveLength(100);
    expect(r.ventanaCompleta).toBe(true);
    expect(r.cotaSuperior).toEqual(new Date(1_700_000_101_000));
    expect(r.hayMas).toBe(true);
  });

  it("más de TOPE en un solo segundo lanza error explícito", async () => {
    const b = crearBuzon(Array.from({ length: TOPE_IDS_VENTANA + 100 }, (_, i) => ({ id: `s${i}`, ms: T0 + 5000 })));
    await expect(
      crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 10, conocidos: sinConocidos }),
    ).rejects.toThrow(/un solo segundo/);
  });

  it("guarda de páginas: token infinito con páginas vacías lanza", async () => {
    const client: GmailClientMinimo = {
      users: {
        messages: {
          list: async () => ({ data: { messages: [], nextPageToken: "x" } }),
          get: async () => ({ data: {} }),
          send: async () => ({ data: { id: "s" } }),
        },
      },
    };
    await expect(
      crearGmailPort(client, () => AHORA).listarNuevos({ desde: DESDE, max: 5, conocidos: sinConocidos }),
    ).rejects.toThrow(/páginas/);
  });

  it("max inválido lanza sin llamar a la API", async () => {
    const b = crearBuzon(serie(2, 1000));
    await expect(
      crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 0, conocidos: sinConocidos }),
    ).rejects.toThrow(/max/);
    expect(b.listCalls).toHaveLength(0);
  });

  it("propaga errores de la API", async () => {
    const f = crearFake({ falla: new Error("quota") });
    await expect(
      crearGmailPort(f.client).listarNuevos({ desde: DESDE, max: 5, conocidos: sinConocidos }),
    ).rejects.toThrow("quota");
  });
});

// ---------------------------------------------------------------------------------------------
// Simulación del poller con la regla de cursor documentada en port.ts.
// ---------------------------------------------------------------------------------------------
async function simular(o: {
  b: ReturnType<typeof crearBuzon>;
  max: number;
  desde?: Date;
  ahoraInicial: number;
  entreCiclos?: (ciclo: number, ahora: number) => void;
  fallaUnaVez?: string[];
  maxCiclos?: number;
}) {
  const reloj = { ahora: o.ahoraInicial };
  const port = crearGmailPort(o.b.client, () => new Date(reloj.ahora));
  const conocidosSet = new Set<string>();
  const fallas = new Set(o.fallaUnaVez ?? []);
  const procesados: string[] = [];
  let cursor = o.desde ?? new Date(T0);
  let ciclos = 0;

  while (ciclos < (o.maxCiclos ?? 200)) {
    ciclos++;
    const r = await port.listarNuevos({
      desde: cursor,
      max: o.max,
      conocidos: async (ids) => new Set(ids.filter((id) => conocidosSet.has(id))),
    });
    let ultimaFecha: Date | null = null;
    let fallo = false;
    for (const id of r.ids) {
      try {
        if (fallas.delete(id)) throw new Error(`falla simulada ${id}`);
        const m = await port.obtener(id);
        procesados.push(id);
        conocidosSet.add(id);
        ultimaFecha = m.fechaInterna;
      } catch {
        fallo = true;
        break;
      }
    }
    // Regla documentada: ventanaCompleta -> cotaSuperior; si no, fechaInterna del último procesado. Nunca retroceder.
    const candidato = !fallo && r.ventanaCompleta ? r.cotaSuperior : ultimaFecha;
    if (candidato && candidato.getTime() > cursor.getTime()) cursor = candidato;
    o.entreCiclos?.(ciclos, reloj.ahora);
    reloj.ahora += 60_000;
    // fin: un ciclo sin nada nuevo, sin fallos y sin más ventana pendiente
    if (!fallo && r.ids.length === 0 && !r.hayMas) break;
  }
  if (ciclos >= (o.maxCiclos ?? 200)) throw new Error("la simulación no convergió (posible livelock)");
  return { procesados, ciclos, cursor };
}

function esperarCobertura(procesados: string[], b: ReturnType<typeof crearBuzon>) {
  const esperado = [...b.buzon].sort((x, y) => x.ms - y.ms || x.orden - y.orden).map((m) => m.id);
  expect(new Set(procesados).size).toBe(procesados.length); // sin duplicados
  expect([...procesados].sort()).toEqual([...esperado].sort()); // sin pérdidas
}

describe("simulación del poller (regla de cursor documentada)", () => {
  const FIN = (n: number, paso: number) => T0 + n * paso + 100_000;

  it("120 msgs separados 10s, max 50", async () => {
    const b = crearBuzon(serie(120, 10_000));
    const s = await simular({ b, max: 50, ahoraInicial: FIN(120, 10_000) });
    esperarCobertura(s.procesados, b);
    expect(s.procesados).toEqual(b.buzon.map((m) => m.id)); // orden cronológico
    expect(s.ciclos).toBe(4); // incluye el ciclo final vacío de confirmación
  });

  it("120 msgs separados 5s, max 50", async () => {
    const b = crearBuzon(serie(120, 5_000));
    const s = await simular({ b, max: 50, ahoraInicial: FIN(120, 5_000) });
    esperarCobertura(s.procesados, b);
    expect(s.ciclos).toBe(4); // incluye el ciclo final vacío de confirmación
  });

  it("120 msgs separados 1s, max 50", async () => {
    const b = crearBuzon(serie(120, 1_000));
    const s = await simular({ b, max: 50, ahoraInicial: FIN(120, 1_000) });
    esperarCobertura(s.procesados, b);
    expect(s.ciclos).toBe(4); // incluye el ciclo final vacío de confirmación
  });

  it("120 msgs en el MISMO segundo, max 50", async () => {
    const b = crearBuzon(Array.from({ length: 120 }, (_, i) => ({ id: `s${i + 1}`, ms: T0 + 5000 })));
    const s = await simular({ b, max: 50, ahoraInicial: T0 + 200_000 });
    esperarCobertura(s.procesados, b);
    expect(s.procesados).toEqual(b.buzon.map((m) => m.id));
    expect(s.ciclos).toBe(4); // incluye el ciclo final vacío de confirmación
  });

  it("backlog de 2500 msgs dentro de la ventana (camino del tope), max 500", async () => {
    const b = crearBuzon(serie(2500, 1000));
    const s = await simular({ b, max: 500, ahoraInicial: FIN(2500, 1000) });
    esperarCobertura(s.procesados, b);
    expect(s.procesados).toEqual(b.buzon.map((m) => m.id));
    expect(s.ciclos).toBe(6); // incluye el ciclo final vacío de confirmación
    // el camino del tope se ejerció de verdad
    expect(b.getCalls.some((c) => c.format === "minimal")).toBe(true);
  });

  it("backlog de 2500 con max 50 también converge", async () => {
    const b = crearBuzon(serie(2500, 1000));
    const s = await simular({ b, max: 50, ahoraInicial: FIN(2500, 1000), maxCiclos: 400 });
    esperarCobertura(s.procesados, b);
    expect(s.ciclos).toBe(51); // incluye el ciclo final vacío de confirmación
  });

  it("llegan mails nuevos entre ciclos: se procesan una vez cada uno", async () => {
    const b = crearBuzon(serie(120, 10_000));
    let agregados = false;
    const s = await simular({
      b,
      max: 50,
      ahoraInicial: FIN(120, 10_000),
      entreCiclos: (_c, ahora) => {
        if (agregados) return;
        agregados = true;
        for (let i = 0; i < 7; i++) b.agregar({ id: `n${i + 1}`, ms: ahora - 20_000 + i * 1000 });
      },
    });
    expect(agregados).toBe(true);
    esperarCobertura(s.procesados, b);
    expect(s.procesados.filter((id) => id.startsWith("n"))).toHaveLength(7);
  });

  it("falla a mitad de lote: el cursor se queda en el último procesado y el siguiente ciclo retoma sin pérdida ni duplicado", async () => {
    const b = crearBuzon(serie(120, 10_000));
    const s = await simular({ b, max: 50, ahoraInicial: FIN(120, 10_000), fallaUnaVez: ["m30"] });
    esperarCobertura(s.procesados, b);
    expect(s.procesados.indexOf("m29")).toBeLessThan(s.procesados.indexOf("m30"));
    expect(s.procesados).toEqual(b.buzon.map((m) => m.id));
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
