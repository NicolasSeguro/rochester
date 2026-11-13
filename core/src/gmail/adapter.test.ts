import { afterAll, describe, expect, it } from "vitest";
import {
  CHUNK_CONOCIDOS,
  MARGEN_SEGURIDAD_SEGUNDOS,
  MAX_SLICES_POR_LLAMADA,
  construirQuerySlice,
  crearGmailPort,
  opcionesGmail,
  opcionesOAuth,
  TIMEOUT_REQUEST_MS,
  type GmailClientMinimo,
} from "./adapter.js";
import type { MensajeApi } from "./mapear-mensaje.js";
import { clasificarError } from "../errores.js";
import { AdjuntoCorruptoError, AdjuntoDemasiadoGrandeError, type AdjuntoGmail } from "./port.js";

type ParamsList = { userId: string; labelIds?: string[]; q?: string; maxResults?: number; pageToken?: string };

/** Fake escrito a mano: sirve páginas de ids (newest-first, como Gmail) y registra las llamadas. */
function crearFake(opts: {
  paginas?: { ids: string[]; next?: string }[];
  mensaje?: MensajeApi;
  falla?: Error;
  /** Respuesta de attachments.get (data de la API). */
  adjunto?: { data?: string | null; size?: number | null };
}) {
  const attachCalls: { userId: string; messageId: string; id: string }[] = [];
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
        attachments: {
          async get(p) {
            if (opts.falla) throw opts.falla;
            attachCalls.push(p);
            return { data: opts.adjunto ?? {} };
          },
        },
      },
    },
  };
  return { client, listCalls, getCalls, sendCalls, attachCalls };
}

describe("construirQuerySlice", () => {
  it("overlap de 1s en ambos bordes: after:<lo-1> before:<hi+1> -from:me", () => {
    expect(construirQuerySlice(1_699_999_700, 1_700_003_300)).toBe("after:1699999699 before:1700003301 -from:me");
  });

  it("el margen es 300s y no es configurable", () => {
    expect(MARGEN_SEGURIDAD_SEGUNDOS).toBe(300);
  });
});

// ---------------------------------------------------------------------------------------------
// Buzón en memoria: Gmail newest-first, paginado. after:/before: se comparan en SEGUNDOS ENTEROS
// (floor de ms/1000) y la inclusividad de cada borde es un parámetro (se prueban las 4 combinaciones).
// ---------------------------------------------------------------------------------------------
const T0 = 1_700_000_000_000;
const T0S = T0 / 1000;
type Combo = { afterIncl: boolean; beforeIncl: boolean };
const COMBOS: [string, Combo][] = [
  ["after incl / before incl", { afterIncl: true, beforeIncl: true }],
  ["after incl / before excl", { afterIncl: true, beforeIncl: false }],
  ["after excl / before incl", { afterIncl: false, beforeIncl: true }],
  ["after excl / before excl", { afterIncl: false, beforeIncl: false }],
];
type MsgIn = { id: string; ms: number; visible?: () => boolean };
type Msg = MsgIn & { orden: number };
const COMBO_DEFAULT: Combo = { afterIncl: true, beforeIncl: false };

function crearBuzon(msgs: MsgIn[], combo: Combo = COMBO_DEFAULT) {
  const buzon: Msg[] = msgs.map((m, orden) => ({ ...m, orden }));
  let ordenados: Msg[] | null = null;
  const listCalls: ParamsList[] = [];
  const getCalls: { userId: string; id: string; format?: string }[] = [];
  const agregar = (m: MsgIn) => {
    buzon.push({ ...m, orden: buzon.length });
    ordenados = null;
  };

  const client: GmailClientMinimo = {
    users: {
      messages: {
        async list(p) {
          listCalls.push(p);
          const a = /after:(\d+)/.exec(p.q ?? "")?.[1];
          const bf = /before:(\d+)/.exec(p.q ?? "")?.[1];
          ordenados ??= [...buzon].sort((x, y) => y.ms - x.ms || y.orden - x.orden);
          // ordenados es desc por ms: se acota el rango por búsqueda binaria (rápido con buzones grandes)
          const minMs = a === undefined ? -Infinity : (combo.afterIncl ? Number(a) : Number(a) + 1) * 1000;
          const maxMs = bf === undefined ? Infinity : (combo.beforeIncl ? Number(bf) : Number(bf) - 1) * 1000 + 999;
          const primero = (pred: (m: Msg) => boolean) => {
            let l = 0;
            let h = ordenados!.length;
            while (l < h) {
              const mid = (l + h) >> 1;
              if (pred(ordenados![mid]!)) h = mid;
              else l = mid + 1;
            }
            return l;
          };
          const desdeIdx = primero((m) => m.ms <= maxMs);
          const hastaIdx = primero((m) => m.ms < minMs);
          const filtrados = ordenados.slice(desdeIdx, hastaIdx).filter((m) => !m.visible || m.visible());
          const size = p.maxResults ?? 100;
          const off = Number(p.pageToken ?? 0);
          return {
            data: {
              messages: filtrados.slice(off, off + size).map((m) => ({ id: m.id })),
              nextPageToken: off + size < filtrados.length ? String(off + size) : null,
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
        attachments: { get: async () => ({ data: {} }) },
      },
    },
  };
  return { client, buzon, agregar, listCalls, getCalls };
}

const sinConocidos = async () => new Set<string>();
/** n mensajes separados `paso` ms; `jitter` agrega ms determinísticos dentro del segundo. */
const serie = (n: number, pasoMs: number, jitter = false, prefijo = "m"): MsgIn[] =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefijo}${i + 1}`,
    ms: T0 + (i + 1) * pasoMs + (jitter ? (i * 37) % 1000 : 0),
  }));

describe("crearGmailPort.listarNuevos - contrato", () => {
  const DESDE = new Date(T0);
  const AHORA = new Date(T0 + 100_000);

  it("una sola slice: q exacta con overlap, 500 por página, cotaSuperior = inicio, hayMas false", async () => {
    const b = crearBuzon([
      { id: "a", ms: T0 + 1000 },
      { id: "b", ms: T0 + 2000 },
      { id: "c", ms: T0 + 3000 },
    ]);
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 50, conocidos: sinConocidos });
    expect(r).toEqual({ ids: ["a", "b", "c"], hayMas: false, cotaSuperior: AHORA, ventanaCompleta: true });
    // lo = T0s-300; inicioSec = T0s+100 -> hi = inicioSec+1
    expect(b.listCalls).toEqual([
      {
        userId: "me",
        labelIds: ["INBOX"],
        q: `after:${T0S - 301} before:${T0S + 102} -from:me`,
        maxResults: 500,
        pageToken: undefined,
      },
    ]);
  });

  it("recorre slices hacia adelante: ancho 3600 y luego 7200 si la slice vino casi vacía", async () => {
    const b = crearBuzon([{ id: "x", ms: T0 + 10_000 }]);
    const ahora = new Date(T0 + 5_000_000);
    await crearGmailPort(b.client, () => ahora).listarNuevos({ desde: DESDE, max: 5, conocidos: sinConocidos });
    const lo = T0S - 300;
    const lo2 = lo + 3600;
    // 2da slice: ancho 7200 pero recortado a inicioSeg+1
    expect(b.listCalls.map((c) => c.q)).toEqual([
      `after:${lo - 1} before:${lo2 + 1} -from:me`,
      `after:${lo2 - 1} before:${T0S + 5000 + 1 + 1} -from:me`,
    ]);
  });

  it("el ancho se duplica tras una slice casi vacía (7200 y 14400 cuando entran)", async () => {
    const b = crearBuzon([{ id: "x", ms: T0 + 10_000 }]);
    const ahora = new Date(T0 + 40_000_000);
    await crearGmailPort(b.client, () => ahora).listarNuevos({ desde: DESDE, max: 5, conocidos: sinConocidos });
    const lo = T0S - 300;
    expect(b.listCalls.slice(0, 3).map((c) => c.q)).toEqual([
      `after:${lo - 1} before:${lo + 3600 + 1} -from:me`,
      `after:${lo + 3600 - 1} before:${lo + 3600 + 7200 + 1} -from:me`,
      `after:${lo + 10800 - 1} before:${lo + 10800 + 14400 + 1} -from:me`,
    ]);
  });

  it("slice con más de 2000 ids: se achica a la mitad y se rehace (sin get ni error)", async () => {
    const b = crearBuzon(serie(2100, 1000));
    const ahora = new Date(T0 + 5_000_000);
    const r = await crearGmailPort(b.client, () => ahora).listarNuevos({ desde: DESDE, max: 5000, conocidos: sinConocidos });
    const lo = T0S - 300;
    const qs = [...new Set(b.listCalls.map((c) => c.q))];
    expect(qs[0]).toBe(`after:${lo - 1} before:${lo + 3600 + 1} -from:me`);
    expect(qs[1]).toBe(`after:${lo - 1} before:${lo + 1800 + 1} -from:me`);
    expect(b.getCalls).toHaveLength(0);
    expect(r.ids).toHaveLength(2100);
    expect(r.ventanaCompleta).toBe(true);
  });

  it("deduplica el solape entre slices y devuelve oldest-first", async () => {
    // un mensaje justo en el borde de dos slices aparece en ambas queries (overlap)
    const borde = T0S - 300 + 3600;
    const b = crearBuzon([
      { id: "antes", ms: (borde - 5) * 1000 },
      { id: "borde", ms: borde * 1000 },
      { id: "despues", ms: (borde + 5) * 1000 },
    ]);
    const r = await crearGmailPort(b.client, () => new Date(T0 + 10_000_000)).listarNuevos({
      desde: new Date(T0),
      max: 50,
      conocidos: sinConocidos,
    });
    expect(r.ids).toEqual(["antes", "borde", "despues"]);
  });

  it("los conocidos se filtran ANTES de cortar en max", async () => {
    const b = crearBuzon(serie(10, 1000));
    const conocidos = async (ids: string[]) => new Set(ids.filter((id) => ["m1", "m2", "m3", "m4"].includes(id)));
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 3, conocidos });
    expect(r.ids).toEqual(["m5", "m6", "m7"]);
    expect(r.ventanaCompleta).toBe(false);
    expect(r.hayMas).toBe(true);
    // cota informativa: hi de la slice donde se superó max, acotada al inicio del ciclo
    expect(r.cotaSuperior).toEqual(AHORA);
  });

  it("conocidos se llama en chunks de a lo sumo 1000 ids", async () => {
    const b = crearBuzon(serie(1800, 1000));
    const tamanos: number[] = [];
    await crearGmailPort(b.client, () => new Date(T0 + 2_000_000)).listarNuevos({
      desde: DESDE,
      max: 5000,
      conocidos: async (ids) => {
        tamanos.push(ids.length);
        return new Set();
      },
    });
    expect(tamanos.length).toBeGreaterThan(1);
    expect(Math.max(...tamanos)).toBeLessThanOrEqual(CHUNK_CONOCIDOS);
    expect(CHUNK_CONOCIDOS).toBe(1000);
  });

  it("max exacto = desconocidos: completa; menor: no", async () => {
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

  it("3000 mensajes en UN segundo: pagina esa slice completa, sin lanzar", async () => {
    const b = crearBuzon(Array.from({ length: 3000 }, (_, i) => ({ id: `s${i}`, ms: T0 + 5000 })));
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({ desde: DESDE, max: 5000, conocidos: sinConocidos });
    expect(r.ids).toHaveLength(3000);
    expect(new Set(r.ids).size).toBe(3000);
  });

  it("guarda de páginas: token infinito con páginas vacías lanza", async () => {
    const client: GmailClientMinimo = {
      users: {
        messages: {
          list: async () => ({ data: { messages: [], nextPageToken: "x" } }),
          get: async () => ({ data: {} }),
          send: async () => ({ data: { id: "s" } }),
          attachments: { get: async () => ({ data: {} }) },
        },
      },
    };
    await expect(
      crearGmailPort(client, () => AHORA).listarNuevos({ desde: DESDE, max: 5, conocidos: sinConocidos }),
    ).rejects.toThrow(/páginas/);
  });

  it("guarda de slices: más de 500 queries en una llamada lanza explícito", async () => {
    const b = crearBuzon([]);
    const muyViejo = new Date(T0 - 900 * 86_400_000);
    await expect(
      crearGmailPort(b.client, () => new Date(T0)).listarNuevos({ desde: muyViejo, max: 5, conocidos: sinConocidos }),
    ).rejects.toThrow(/slices/);
    expect(MAX_SLICES_POR_LLAMADA).toBe(500);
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

  it("conocidos que rechaza: el error se propaga", async () => {
    const b = crearBuzon(serie(3, 1000));
    await expect(
      crearGmailPort(b.client, () => AHORA).listarNuevos({
        desde: DESDE,
        max: 5,
        conocidos: async () => {
          throw new Error("db caída");
        },
      }),
    ).rejects.toThrow("db caída");
  });

  it("conocidos que devuelve ids ajenos no altera el resultado", async () => {
    const b = crearBuzon(serie(3, 1000));
    const r = await crearGmailPort(b.client, () => AHORA).listarNuevos({
      desde: DESDE,
      max: 5,
      conocidos: async () => new Set(["ajeno1", "ajeno2", "m2"]),
    });
    expect(r.ids).toEqual(["m1", "m3"]);
  });
});

// ---------------------------------------------------------------------------------------------
// Simulación del poller con la regla de cursor documentada en port.ts.
// ---------------------------------------------------------------------------------------------
type Reloj = { ahora: number };

async function simular(o: {
  b: ReturnType<typeof crearBuzon>;
  reloj: Reloj;
  max: number;
  desde?: Date;
  procesados?: string[];
  conocidosIniciales?: string[];
  fallaUnaVez?: string[];
  finLlegadas?: number;
  maxLlamadas?: number;
}) {
  const port = crearGmailPort(o.b.client, () => new Date(o.reloj.ahora));
  const conocidosSet = new Set<string>(o.conocidosIniciales ?? []);
  const fallas = new Set(o.fallaUnaVez ?? []);
  const procesados = o.procesados ?? [];
  let cursor = o.desde ?? new Date(T0);
  let llamadas = 0;
  const limite = o.maxLlamadas ?? 600;

  for (;;) {
    if (++llamadas > limite) throw new Error("la simulación no terminó (posible livelock)");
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
    o.reloj.ahora += 1000;
    if (!fallo && !r.hayMas) {
      if (r.ids.length === 0 && o.reloj.ahora >= (o.finLlegadas ?? 0)) break;
      o.reloj.ahora += 60_000; // esperar el intervalo
    }
  }
  return { procesados, llamadas, cursor };
}

function verificar(procesados: string[], b: ReturnType<typeof crearBuzon>, excluir: string[] = []) {
  const todos = b.buzon.filter((m) => !excluir.includes(m.id));
  expect(new Set(procesados).size).toBe(procesados.length); // exactamente una vez
  expect([...procesados].sort()).toEqual(todos.map((m) => m.id).sort()); // sin pérdidas
  // oldest-first módulo empates de segundo (y sin contar los que llegaron tarde)
  const seg = new Map(b.buzon.map((m) => [m.id, Math.floor(m.ms / 1000)]));
  const orden = procesados.filter((id) => !excluir.includes(id) && !id.startsWith("late")).map((id) => seg.get(id)!);
  let violaciones = 0;
  for (let i = 1; i < orden.length; i++) if (orden[i]! < orden[i - 1]!) violaciones++;
  expect(violaciones).toBe(0);
}

const fin = (msgs: MsgIn[]) => Math.max(...msgs.map((m) => m.ms)) + 100_000;
const LLAMADAS: Record<string, number> = {};

describe.each(COMBOS)("simulación del poller - %s", (etiqueta, combo) => {
  const correr = async (
    nombre: string,
    msgs: MsgIn[],
    max: number,
    extra: Partial<Parameters<typeof simular>[0]> & { excluir?: string[] } = {},
  ) => {
    const reloj: Reloj = { ahora: extra.reloj?.ahora ?? fin(msgs) };
    const b = crearBuzon(msgs, combo);
    const s = await simular({ b, reloj, max, ...extra });
    verificar(s.procesados, b, extra.excluir);
    LLAMADAS[`${nombre} | ${etiqueta}`] = s.llamadas;
    return { s, b };
  };

  for (const jitter of [false, true]) {
    const v = jitter ? "ms-jitter" : "segundos enteros";

    it(`denso 3000 @1/s, max 50 (${v})`, async () => {
      await correr(`3000@1/s max50 ${v}`, serie(3000, 1000, jitter), 50);
    });
    it(`backlog 2500 @1/s, max 500 (${v})`, async () => {
      await correr(`2500@1/s max500 ${v}`, serie(2500, 1000, jitter), 500);
    });
    it(`2200 y 2001 @1/s (${v})`, async () => {
      await correr(`2200@1/s ${v}`, serie(2200, 1000, jitter), 500);
      await correr(`2001@1/s ${v}`, serie(2001, 1000, jitter), 500);
    });
    it(`2100 @3s (${v})`, async () => {
      await correr(`2100@3s ${v}`, serie(2100, 3000, jitter), 500);
    });
    it(`burst 2500 en 2s y 3000 en 3s (${v})`, async () => {
      const burst = (n: number, segs: number): MsgIn[] =>
        Array.from({ length: n }, (_, i) => ({
          id: `b${i + 1}`,
          ms: T0 + 10_000 + Math.floor((i * segs * 1000) / n) + (jitter ? 0 : 0),
        }));
      await correr(`burst2500/2s ${v}`, burst(2500, 2), 500);
      await correr(`burst3000/3s ${v}`, burst(3000, 3), 500);
    });
  }

  it("pila de 600 en el mismo segundo, max 50", async () => {
    await correr(
      "600 mismo segundo",
      Array.from({ length: 600 }, (_, i) => ({ id: `p${i + 1}`, ms: T0 + 5000 })),
      50,
    );
  });

  it("3000 mensajes en un SOLO segundo, max 500: termina por paginado completo", async () => {
    await correr(
      "3000 en 1s",
      Array.from({ length: 3000 }, (_, i) => ({ id: `u${i + 1}`, ms: T0 + 5000 })),
      500,
    );
  });

  it("backlog de 15000 densos (1/s), max 500: se drena", async () => {
    await correr("15000@1/s", serie(15000, 1000), 500, { maxLlamadas: 800 });
  });

  it("1500 conocidos en un segundo + 600 nuevos en ese segundo", async () => {
    const msgs = Array.from({ length: 2100 }, (_, i) => ({ id: `k${i + 1}`, ms: T0 + 5000 }));
    const conocidosIniciales = msgs.slice(0, 1500).map((m) => m.id);
    const reloj: Reloj = { ahora: fin(msgs) };
    const b = crearBuzon(msgs, combo);
    const s = await simular({ b, reloj, max: 50, conocidosIniciales });
    expect(new Set(s.procesados).size).toBe(s.procesados.length);
    expect([...s.procesados].sort()).toEqual(msgs.slice(1500).map((m) => m.id).sort());
    LLAMADAS[`1500 conocidos + 600 | ${etiqueta}`] = s.llamadas;
  });

  it("llegan mails nuevos entre ciclos: se procesan una vez cada uno", async () => {
    const reloj: Reloj = { ahora: T0 + 300_000 };
    const msgs: MsgIn[] = [
      ...serie(300, 1000),
      ...Array.from({ length: 40 }, (_, i) => ({
        id: `n${i + 1}`,
        ms: T0 + 400_000 + i * 5000,
        visible: () => reloj.ahora >= T0 + 400_000 + i * 5000,
      })),
    ];
    const b = crearBuzon(msgs, combo);
    const s = await simular({ b, reloj, max: 50, finLlegadas: T0 + 700_000 });
    verificar(s.procesados, b);
    LLAMADAS[`mails entre ciclos | ${etiqueta}`] = s.llamadas;
  });

  describe("mail indexado tarde durante un drenaje (denso 3000 @1/s, max 50)", () => {
    const tarde = async (atrasoSeg: number) => {
      const proc: string[] = [];
      const reloj: Reloj = { ahora: T0 + 4_000_000 };
      const base = serie(3000, 1000);
      // el cursor, cuando se hayan procesado 1000, está en la fecha de m1000
      const late: MsgIn = {
        id: "late",
        ms: T0 + 1_000_000 - atrasoSeg * 1000,
        visible: () => proc.length >= 1000,
      };
      const b = crearBuzon([...base, late], combo);
      const s = await simular({ b, reloj, max: 50, procesados: proc });
      LLAMADAS[`tarde ${atrasoSeg}s | ${etiqueta}`] = s.llamadas;
      return { s, b };
    };

    it("250s detrás del cursor: se encuentra", async () => {
      const { s, b } = await tarde(250);
      verificar(s.procesados, b);
      expect(s.procesados.filter((id) => id === "late")).toHaveLength(1);
    });

    it("290s detrás del cursor: se encuentra", async () => {
      const { s, b } = await tarde(290);
      verificar(s.procesados, b);
    });

    it("400s detrás del cursor: NO se recupera (límite documentado, control)", async () => {
      const { s, b } = await tarde(400);
      expect(s.procesados).not.toContain("late");
      verificar(s.procesados, b, ["late"]);
    });
  });

  it("flood de 8.3 mails/s durante 24 min + un mail indexado 100s tarde: SE ENCUENTRA", async () => {
    const reloj: Reloj = { ahora: T0 };
    const n = Math.round(8.3 * 1440);
    const msgs: MsgIn[] = Array.from({ length: n }, (_, i) => {
      const ms = T0 + 1 + Math.floor((i * 1440_000) / n);
      return { id: `f${i + 1}`, ms, visible: () => reloj.ahora >= ms };
    });
    msgs.push({ id: "late", ms: T0 + 700_000, visible: () => reloj.ahora >= T0 + 800_000 });
    const b = crearBuzon(msgs, combo);
    const s = await simular({ b, reloj, max: 500, desde: new Date(T0), finLlegadas: T0 + 1_600_000, maxLlamadas: 800 });
    verificar(s.procesados, b);
    expect(s.procesados).toContain("late");
    LLAMADAS[`flood 8.3/s + tarde 100s | ${etiqueta}`] = s.llamadas;
  });

  it("falla a mitad de lote: el cursor queda en el último procesado y retoma sin pérdida ni duplicado", async () => {
    await correr("falla mid-batch", serie(300, 10_000), 50, { fallaUnaVez: ["m30"] });
  });
});

afterAll(() => {
  if (process.env.LLAMADAS) process.stderr.write(`${JSON.stringify(LLAMADAS, null, 1)}\n`);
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
          attachments: { get: async () => ({ data: {} }) },
        },
      },
    };
    await expect(crearGmailPort(client).enviar({ threadId: "t", raw: "x" })).rejects.toThrow(/id/);
  });
});

describe("opcionesGmail", () => {
  it("fija un timeout por request (googleapis/gaxios: GlobalOptions.timeout, en ms) para que ninguna llamada cuelgue el ciclo", () => {
    const o = opcionesGmail("auth-falso" as never);
    expect(o).toMatchObject({ version: "v1", timeout: TIMEOUT_REQUEST_MS });
    expect(TIMEOUT_REQUEST_MS).toBe(30_000);
  });
});

describe("opcionesOAuth", () => {
  it("el refresh de token también tiene timeout (transporterOptions.timeout del OAuth2Client; gaxios no trae uno por defecto)", () => {
    const o = opcionesOAuth({ clientId: "id", clientSecret: "sec" });
    expect(o).toEqual({ clientId: "id", clientSecret: "sec", transporterOptions: { timeout: TIMEOUT_REQUEST_MS } });
  });
});

describe("crearGmailPort.descargarAdjunto", () => {
  const adj = (over: Partial<AdjuntoGmail> = {}): AdjuntoGmail => ({
    nombre: "f.pdf",
    mimeType: "application/pdf",
    attachmentId: "att-1",
    data: null,
    contentId: null,
    inline: false,
    tamano: 0,
    ...over,
  });
  const b64url = (b: Buffer) => b.toString("base64url");
  const MAX = 1000;

  it("con data inlineada decodifica base64url SIN llamar a la API", async () => {
    const f = crearFake({});
    const bytes = Buffer.from("hola factura");
    const r = await crearGmailPort(f.client).descargarAdjunto("m1", adj({ attachmentId: null, data: b64url(bytes) }), { maxBytes: MAX });
    expect(r.equals(bytes)).toBe(true);
    expect(f.attachCalls).toHaveLength(0);
  });

  it("por API: una sola llamada con userId/messageId/id exactos y decodifica data.data", async () => {
    const bytes = Buffer.from("%PDF-1.7 contenido");
    const f = crearFake({ adjunto: { data: b64url(bytes), size: bytes.length } });
    const r = await crearGmailPort(f.client).descargarAdjunto("m9", adj({ attachmentId: "att-77" }), { maxBytes: MAX });
    expect(f.attachCalls).toEqual([{ userId: "me", messageId: "m9", id: "att-77" }]);
    expect(r.equals(bytes)).toBe(true);
  });

  it("alfabeto base64url: los caracteres '-' y '_' se decodifican bien (ida y vuelta de bytes arbitrarios)", async () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x3e, 0x3f, 0x00, 0x80]);
    const codificado = b64url(bytes);
    expect(codificado).toMatch(/[-_]/);
    const f = crearFake({ adjunto: { data: codificado } });
    const r = await crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX });
    expect(r.equals(bytes)).toBe(true);
    const inline = await crearGmailPort(f.client).descargarAdjunto("m", adj({ attachmentId: null, data: codificado }), { maxBytes: MAX });
    expect(inline.equals(bytes)).toBe(true);
  });

  it("tamano conocido > maxBytes: lanza AdjuntoDemasiadoGrandeError ANTES de descargar", async () => {
    const f = crearFake({ adjunto: { data: b64url(Buffer.from("x")) } });
    const p = crearGmailPort(f.client).descargarAdjunto("m", adj({ tamano: MAX + 1 }), { maxBytes: MAX });
    await expect(p).rejects.toBeInstanceOf(AdjuntoDemasiadoGrandeError);
    expect(f.attachCalls).toHaveLength(0);
  });

  it("tamano exactamente maxBytes: se permite", async () => {
    const bytes = Buffer.alloc(MAX, 1);
    const f = crearFake({ adjunto: { data: b64url(bytes) } });
    const r = await crearGmailPort(f.client).descargarAdjunto("m", adj({ tamano: MAX }), { maxBytes: MAX });
    expect(r.length).toBe(MAX);
  });

  it("tamano desconocido (0) pero el contenido decodificado supera maxBytes: lanza DESPUÉS de decodificar", async () => {
    const f = crearFake({ adjunto: { data: b64url(Buffer.alloc(MAX + 1, 2)) } });
    const p = crearGmailPort(f.client).descargarAdjunto("m", adj({ tamano: 0 }), { maxBytes: MAX });
    await expect(p).rejects.toBeInstanceOf(AdjuntoDemasiadoGrandeError);
    expect(f.attachCalls).toHaveLength(1);
  });

  it("data inlineada que supera maxBytes también lanza", async () => {
    const f = crearFake({});
    const p = crearGmailPort(f.client).descargarAdjunto("m", adj({ attachmentId: null, data: b64url(Buffer.alloc(MAX + 1)) }), { maxBytes: MAX });
    await expect(p).rejects.toBeInstanceOf(AdjuntoDemasiadoGrandeError);
  });

  it("AdjuntoDemasiadoGrandeError es permanente y no filtra datos", async () => {
    const e = new AdjuntoDemasiadoGrandeError(5000, 1000);
    expect(e.name).toBe("AdjuntoDemasiadoGrandeError");
    expect(clasificarError(e)).toBe("permanente");
    expect(e.message).toContain("5000");
    expect(e.message).toContain("1000");
  });

  it("data basura que decodifica a 0 bytes => AdjuntoCorruptoError (permanente, sin PII)", async () => {
    for (const basura of ["!!!", "$$$$"]) {
      const f = crearFake({ adjunto: { data: basura } });
      const e = await crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX }).catch((x) => x);
      expect(e).toBeInstanceOf(AdjuntoCorruptoError);
      expect(clasificarError(e)).toBe("permanente");
      expect(e.message).not.toContain(basura);
    }
    const inline = crearGmailPort(crearFake({}).client).descargarAdjunto("m", adj({ attachmentId: null, data: "!!!" }), { maxBytes: MAX });
    await expect(inline).rejects.toBeInstanceOf(AdjuntoCorruptoError);
  });

  it("size de la respuesta positivo y distinto de los bytes decodificados => AdjuntoCorruptoError con solo números", async () => {
    const bytes = Buffer.from("contenido truncado");
    const f = crearFake({ adjunto: { data: b64url(bytes), size: bytes.length + 5 } });
    const e = await crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX }).catch((x) => x);
    expect(e).toBeInstanceOf(AdjuntoCorruptoError);
    expect(e.message).toContain(String(bytes.length));
    expect(e.message).toContain(String(bytes.length + 5));
  });

  it("size declarado MENOR que lo decodificado se acepta (la semántica de size no está verificada en vivo); igual también", async () => {
    const bytes = Buffer.from("contenido completo del adjunto");
    for (const size of [bytes.length - 3, bytes.length]) {
      const f = crearFake({ adjunto: { data: b64url(bytes), size } });
      const r = await crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX });
      expect(r.equals(bytes)).toBe(true);
    }
  });

  it("size declarado positivo y MAYOR que lo decodificado (truncado) => AdjuntoCorruptoError", async () => {
    const bytes = Buffer.from("truncado");
    const f = crearFake({ adjunto: { data: b64url(bytes), size: bytes.length + 1 } });
    await expect(crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX })).rejects.toBeInstanceOf(AdjuntoCorruptoError);
  });

  it("size 0 o ausente no se compara; base64url con y sin padding y base64 estándar (+/) siguen decodificando", async () => {
    const bytes = Buffer.from([0xfb, 0xff, 0xfe, 0x3e, 0x3f, 0x01, 0x02]);
    for (const data of [bytes.toString("base64url"), bytes.toString("base64"), bytes.toString("base64").replace(/=+$/, "")]) {
      for (const size of [undefined, null, 0, bytes.length]) {
        const f = crearFake({ adjunto: { data, size } });
        const r = await crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX });
        expect(r.equals(bytes)).toBe(true);
      }
    }
  });

  it("sin data ni attachmentId: error claro y sin llamar a la API", async () => {
    const f = crearFake({});
    const p = crearGmailPort(f.client).descargarAdjunto("m", adj({ attachmentId: null, data: null }), { maxBytes: MAX });
    await expect(p).rejects.toThrow(/ni data ni attachmentId/);
    expect(f.attachCalls).toHaveLength(0);
  });

  it("la API no devuelve data: error claro (no un Buffer vacío)", async () => {
    const f = crearFake({ adjunto: { data: null, size: 0 } });
    await expect(crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX })).rejects.toThrow(/no devolvió data/);
  });

  it("propaga errores de la API (para que clasificarError los trate como transitorios si corresponde)", async () => {
    const f = crearFake({ falla: Object.assign(new Error("boom"), { code: "ECONNRESET" }) });
    await expect(crearGmailPort(f.client).descargarAdjunto("m", adj(), { maxBytes: MAX })).rejects.toThrow("boom");
  });
});
