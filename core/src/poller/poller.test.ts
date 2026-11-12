import { describe, expect, it } from "vitest";
import { crearGmailPort, type GmailClientMinimo } from "../gmail/adapter.js";
import type { MensajeApi } from "../gmail/mapear-mensaje.js";
import type { GmailPort, MensajeGmail, ResultadoListado } from "../gmail/port.js";
import { procesarMensaje } from "../gate/procesar-mensaje.js";
import { crearMensajesRepoMemoria } from "../mensajes/repo-memoria.js";
import { FalsoDrizzleQueryError } from "../errores-falsos.js";
import { evaluarHealth } from "../routes/health.js";
import { crearPoller, type Agenda } from "./poller.js";

const TENANT = "tenant-1";
const T0 = Date.UTC(2026, 2, 10, 12, 0, 0); // instante de arranque
const SEG = 1000;

// ─── Fakes escritos a mano ─────────────────────────────────────────────────────────────────────────

/** Buzón en memoria detrás de la interfaz mínima del cliente de Gmail (lo consume el adapter REAL). */
function crearBuzon() {
  const mensajes: { id: string; ms: number; from: string }[] = [];
  const rompeGet = new Set<string>();
  const rompeGetUnaVez = new Set<string>();
  const enviados: string[] = [];
  const falla = { get: null as Error | null };
  const errorPorId = new Map<string, Error>();
  let listCalls = 0;
  const client: GmailClientMinimo = {
    users: {
      messages: {
        async list(p) {
          listCalls++;
          const a = Number(/after:(\d+)/.exec(p.q ?? "")?.[1] ?? 0);
          const b = Number(/before:(\d+)/.exec(p.q ?? "")?.[1] ?? Infinity);
          const todos = mensajes
            .filter((m) => Math.floor(m.ms / SEG) >= a && Math.floor(m.ms / SEG) <= b)
            .sort((x, y) => y.ms - x.ms);
          const off = Number(p.pageToken ?? 0);
          const size = p.maxResults ?? 100;
          const pagina = todos.slice(off, off + size);
          return {
            data: {
              messages: pagina.map((m) => ({ id: m.id })),
              nextPageToken: off + size < todos.length ? String(off + size) : null,
            },
          };
        },
        async get(p) {
          if (falla.get) throw falla.get;
          if (errorPorId.has(p.id)) throw errorPorId.get(p.id)!;
          if (rompeGetUnaVez.delete(p.id)) throw new Error(`fetch roto una vez ${p.id}`);
          if (rompeGet.has(p.id)) throw new Error(`fetch roto ${p.id}`);
          const m = mensajes.find((x) => x.id === p.id)!;
          const api: MensajeApi = {
            id: m.id,
            threadId: `th-${m.id}`,
            internalDate: String(m.ms),
            payload: {
              headers: [
                { name: "From", value: m.from },
                { name: "Subject", value: "Factura" },
                { name: "Message-ID", value: `<${m.id}@prov.com>` },
                { name: "Authentication-Results", value: "mx.google.com; dmarc=pass" },
              ],
            },
          };
          return { data: api };
        },
        async send(p) {
          enviados.push(p.requestBody.raw);
          return { data: { id: "sent" } };
        },
        attachments: { get: async () => ({ data: {} }) },
      },
    },
  };
  return {
    client,
    rompeGet,
    rompeGetUnaVez,
    falla,
    errorPorId,
    enviados,
    listCalls: () => listCalls,
    agregar: (id: string, ms: number, from = "ana@prov.com") => mensajes.push({ id, ms, from }),
  };
}

function crearLog() {
  const errores: object[] = [];
  const advertencias: object[] = [];
  return {
    errores,
    advertencias,
    log: { info: () => {}, warn: (o: object, msg?: string) => advertencias.push({ ...o, msg }), error: (o: object, msg?: string) => errores.push({ ...o, msg }) },
  };
}

type Opciones = { maxIntentos?: number; tamanoLote?: number; fallaCada?: number; dryRun?: boolean };

function montar(opciones: Opciones = {}) {
  let reloj = T0;
  const ahora = () => new Date(reloj);
  const buzon = crearBuzon();
  const gmail = crearGmailPort(buzon.client, ahora);
  const repo = crearMensajesRepoMemoria({
    tenants: { rochester: TENANT },
    maestro: { [TENANT]: [{ email: "ana@prov.com", activo: true }] },
  });
  const { log, errores, advertencias } = crearLog();
  const llamadas = new Map<string, number>();
  const completados = new Map<string, number>();
  let totalLlamadas = 0;
  const siempreFalla = new Set<string>();
  const fallaUnaVez = new Set<string>();
  let activos = 0;
  let maxActivos = 0;

  const procesar = async (msg: MensajeGmail) => {
    activos++;
    maxActivos = Math.max(maxActivos, activos);
    try {
      totalLlamadas++;
      llamadas.set(msg.id, (llamadas.get(msg.id) ?? 0) + 1);
      if (siempreFalla.has(msg.id)) throw new Error(`veneno ${msg.id}`);
      if (fallaUnaVez.delete(msg.id)) throw new Error(`falla transitoria ${msg.id}`);
      if (opciones.fallaCada && totalLlamadas % opciones.fallaCada === 0) throw new Error("falla intermitente");
      const r = await procesarMensaje(msg, {
        tenantId: TENANT,
        maestro: [{ email: "ana@prov.com", activo: true }],
        casillaPropia: "facturas@rochester.example",
        authservId: "mx.google.com",
        cooldownHoras: 24,
        ahora,
        dryRun: opciones.dryRun ?? true,
        repo,
        enviar: (r) => gmail.enviar(r),
        log,
      });
      if (r.accion !== "ya_procesado") completados.set(msg.id, (completados.get(msg.id) ?? 0) + 1);
      return r;
    } finally {
      activos--;
    }
  };

  const poller = crearPoller({
    gmail,
    repo,
    procesar,
    tenantId: TENANT,
    intervaloMs: 1000,
    ahora,
    log,
    maxIntentos: opciones.maxIntentos,
    tamanoLote: opciones.tamanoLote,
  });
  return {
    poller,
    repo,
    buzon,
    errores,
    advertencias,
    llamadas,
    completados,
    siempreFalla,
    fallaUnaVez,
    avanzar: (ms: number) => (reloj += ms),
    reloj: () => reloj,
    maxActivos: () => maxActivos,
  };
}

const cursor = (e: ReturnType<typeof montar>) => e.repo.leerCursor(TENANT);

// ─── Simulaciones sobre el adapter real ────────────────────────────────────────────────────────────

describe("poller: ciclos con el adapter real", () => {
  it("buzón vacío: siembra el cursor con el instante de arranque y lo avanza a la cota del ciclo", async () => {
    const e = montar();
    expect(await cursor(e)).toBeNull();
    e.avanzar(60 * SEG);
    const r = await e.poller.cicloUnico();
    expect(r).toMatchObject({ ok: true, procesados: 0, hayMas: false });
    expect(await cursor(e)).toEqual(new Date(T0 + 60 * SEG));
    expect(e.poller.estado()).toMatchObject({ ultimoError: null, fallosConsecutivos: 0 });
  });

  it("primera corrida: NUNCA recorre el historial (lo anterior al margen no se procesa en ningún ciclo)", async () => {
    const e = montar();
    e.buzon.agregar("viejo1", T0 - 3 * 3600 * SEG);
    e.buzon.agregar("viejo2", T0 - 10 * 24 * 3600 * SEG);
    for (let i = 0; i < 5; i++) {
      e.avanzar(60 * SEG);
      await e.poller.cicloUnico();
    }
    expect(e.llamadas.size).toBe(0);
    expect(e.repo.filas()).toHaveLength(0);
  });

  it("backlog de 120 con lote de 50: se drena exactamente una vez cada uno y el cursor avanza por lote", async () => {
    const e = montar({ tamanoLote: 50 });
    await e.poller.cicloUnico(); // siembra
    for (let i = 1; i <= 120; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(200 * SEG);

    const r1 = await e.poller.cicloUnico();
    expect(r1).toMatchObject({ ok: true, procesados: 50, hayMas: true });
    expect(await cursor(e)).toEqual(new Date(T0 + 50 * SEG)); // fechaInterna del último, NO la cota

    let r = r1;
    let ciclos = 1;
    while (r.hayMas) {
      r = await e.poller.cicloUnico();
      ciclos++;
      expect(ciclos).toBeLessThanOrEqual(5);
    }
    expect(ciclos).toBe(3);
    expect(e.completados.size).toBe(120);
    for (const [id, n] of e.completados) expect(n, id).toBe(1);
    for (const [id, n] of e.llamadas) expect(n, id).toBe(1);
    expect(e.repo.filas().every((f) => f.estado === "aceptado")).toBe(true);
    expect(await cursor(e)).toEqual(new Date(T0 + 200 * SEG)); // ventana completa -> cota
  });

  it("falla a mitad del lote: el cursor queda en el último completo y el siguiente ciclo reanuda sin pérdida ni duplicado", async () => {
    const e = montar();
    await e.poller.cicloUnico();
    for (let i = 1; i <= 10; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(100 * SEG);
    e.fallaUnaVez.add("m5");

    const r1 = await e.poller.cicloUnico();
    expect(r1).toMatchObject({ ok: false, procesados: 4 });
    expect(await cursor(e)).toEqual(new Date(T0 + 4 * SEG));
    expect(e.poller.estado()).toMatchObject({ fallosConsecutivos: 1 });
    expect(e.poller.estado().ultimoError).toMatch(/m5/);

    const r2 = await e.poller.cicloUnico();
    expect(r2).toMatchObject({ ok: true, procesados: 6 });
    expect(e.poller.estado().fallosConsecutivos).toBe(0);
    expect(e.completados.size).toBe(10);
    for (const [id, n] of e.completados) expect(n, id).toBe(1);
    expect(e.llamadas.get("m5")).toBe(2);
    expect(e.llamadas.get("m4")).toBe(1); // lo ya completo no se reprocesa
    expect(await cursor(e)).toEqual(new Date(T0 + 100 * SEG));
  });

  it("mensaje veneno (falla en procesar): tras maxIntentos queda en 'error', el cursor lo pasa y los demás no se ven afectados", async () => {
    const e = montar({ maxIntentos: 3 });
    await e.poller.cicloUnico();
    for (let i = 1; i <= 5; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(100 * SEG);
    e.siempreFalla.add("m3");

    const r1 = await e.poller.cicloUnico();
    expect(r1).toMatchObject({ ok: false, procesados: 2 });
    expect(await cursor(e)).toEqual(new Date(T0 + 2 * SEG));
    const r2 = await e.poller.cicloUnico();
    expect(r2).toMatchObject({ ok: false, procesados: 0 }); // m1 y m2 ya son terminales: no se relistan
    expect(e.repo.fila("m3")).toMatchObject({ estado: "pendiente", intentos: 2 });

    const r3 = await e.poller.cicloUnico();
    expect(r3).toMatchObject({ ok: true });
    expect(e.repo.fila("m3")).toMatchObject({ estado: "error", intentos: 3 });
    expect(e.repo.fila("m3")!.error).toMatch(/veneno m3/);
    expect(e.errores.length).toBeGreaterThan(0); // ruidoso
    for (const id of ["m1", "m2", "m4", "m5"]) expect(e.repo.fila(id)!.estado, id).toBe("aceptado");
    expect(await cursor(e)).toEqual(new Date(T0 + 100 * SEG));

    const antes = e.llamadas.get("m3");
    await e.poller.cicloUnico();
    expect(e.llamadas.get("m3")).toBe(antes); // terminal: ya no se intenta
  });

  it("mensaje veneno en obtener (fetch roto): también se salta tras maxIntentos y no frena a los demás", async () => {
    const e = montar({ maxIntentos: 2 });
    await e.poller.cicloUnico();
    for (let i = 1; i <= 4; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(100 * SEG);
    e.buzon.rompeGet.add("m2");

    expect((await e.poller.cicloUnico()).ok).toBe(false);
    expect((await e.poller.cicloUnico()).ok).toBe(true);
    expect(e.repo.fila("m2")).toMatchObject({ estado: "error", intentos: 2 });
    for (const id of ["m1", "m3", "m4"]) expect(e.repo.fila(id)!.estado, id).toBe("aceptado");
    expect(await cursor(e)).toEqual(new Date(T0 + 100 * SEG));
  });

  it("listarNuevos del adapter lanza (cursor demasiado viejo, >500 slices): no avanza el cursor, no revienta y expone el fallo", async () => {
    const e = montar();
    const viejo = new Date(T0 - 2000 * 24 * 3600 * SEG); // slices de 1 día máx -> >500
    await e.repo.guardarCursor(TENANT, viejo);
    const r = await e.poller.cicloUnico();
    expect(r.ok).toBe(false);
    expect(await cursor(e)).toEqual(viejo);
    const est = e.poller.estado();
    expect(est.fallosConsecutivos).toBe(1);
    expect(est.ultimoError).toMatch(/slices/);
    expect(est.cursor).toEqual(viejo);
    expect(e.errores.length).toBeGreaterThan(0);
  });

  it("simulación larga (60 ciclos, llegadas continuas y fallas intermitentes): todo se procesa exactamente una vez y el cursor jamás retrocede", async () => {
    const e = montar({ tamanoLote: 7, fallaCada: 9, maxIntentos: 50 });
    await e.poller.cicloUnico();
    let n = 0;
    let previo = (await cursor(e))!.getTime();
    const chequear = async () => {
      const c = (await cursor(e))!.getTime();
      expect(c).toBeGreaterThanOrEqual(previo);
      previo = c;
    };
    for (let ciclo = 0; ciclo < 60; ciclo++) {
      e.avanzar(30 * SEG);
      for (let k = 0; k < 3; k++) e.buzon.agregar(`s${n++}`, e.reloj() - (k + 1) * SEG);
      await e.poller.cicloUnico();
      await chequear();
    }
    for (let i = 0; i < 100 && e.completados.size < n; i++) {
      e.avanzar(1 * SEG);
      await e.poller.cicloUnico();
      await chequear();
    }
    expect(e.completados.size).toBe(n);
    for (const [id, c] of e.completados) expect(c, id).toBe(1);
    expect(e.repo.filas().every((f) => f.estado === "aceptado")).toBe(true);
  });
});

describe("poller + procesarMensaje: regresión de cooldown tras fallo de fetch", () => {
  it("si obtener falla una vez y luego se procesa, el rebote del mismo remitente se envía UNA sola vez", async () => {
    const e = montar({ dryRun: false });
    await e.poller.cicloUnico();
    e.buzon.agregar("a", T0 + 1 * SEG, "x@ext.com");
    e.buzon.agregar("b", T0 + 2 * SEG, "x@ext.com");
    e.avanzar(100 * SEG);
    e.buzon.rompeGetUnaVez.add("a");

    expect((await e.poller.cicloUnico()).ok).toBe(false);
    expect((await e.poller.cicloUnico()).ok).toBe(true);
    expect(e.buzon.enviados).toHaveLength(1);
    expect(e.repo.fila("a")).toMatchObject({ estado: "rebotado", remitente: "x@ext.com" });
    expect(e.repo.fila("b")).toMatchObject({ estado: "ignorado", motivoIgnorado: "cooldown_rebote" });
  });
});

describe("poller: errores transitorios vs permanentes", () => {
  const sembrar = async (e: ReturnType<typeof montar>, n: number) => {
    await e.poller.cicloUnico();
    for (let i = 1; i <= n; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(100 * SEG);
  };

  it("caída de infraestructura de 20 ciclos en obtener: nada se pierde, nada pasa a 'error', y al volver se procesa todo una vez", async () => {
    const e = montar({ maxIntentos: 2 });
    await sembrar(e, 5);
    e.buzon.falla.get = Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
    for (let i = 0; i < 20; i++) {
      const r = await e.poller.cicloUnico();
      expect(r.ok).toBe(false);
      e.avanzar(10 * SEG);
    }
    expect(e.poller.estado().fallosConsecutivos).toBe(20);
    expect(e.repo.filas().filter((f) => f.estado === "error")).toHaveLength(0);
    expect(e.repo.filas().every((f) => f.intentos === 0)).toBe(true);
    e.buzon.falla.get = null;
    expect((await e.poller.cicloUnico()).ok).toBe(true);
    expect(e.completados.size).toBe(5);
    for (const [id, n] of e.completados) expect(n, id).toBe(1);
    expect(e.poller.estado().fallosConsecutivos).toBe(0);
  });

  it("el outage deja el cursor en el último completo (sin avanzar sobre lo pendiente)", async () => {
    const e = montar();
    await sembrar(e, 3);
    e.fallaUnaVez.clear();
    e.buzon.rompeGetUnaVez.clear();
    e.buzon.falla.get = Object.assign(new Error("x"), { response: { status: 503 } });
    await e.poller.cicloUnico();
    expect(await cursor(e)).toEqual(new Date(T0)); // nada procesado: no se mueve
  });

  it("401 de Gmail: transitorio (no cuenta intentos) pero se loguea a nivel error con requiere_atencion", async () => {
    const e = montar({ maxIntentos: 1 });
    await sembrar(e, 1);
    e.buzon.falla.get = Object.assign(new Error("invalid_grant"), { response: { status: 401 } });
    await e.poller.cicloUnico();
    expect(e.repo.filas().filter((f) => f.estado === "error")).toHaveLength(0);
    expect(e.errores.some((o) => (o as { requiere_atencion?: boolean }).requiere_atencion === true)).toBe(true);
  });

  it("veneno permanente con el default (10): sigue pendiente hasta el 10º intento, luego 'error' con requiere_atencion, y el resto sigue", async () => {
    const e = montar();
    await sembrar(e, 3);
    e.siempreFalla.add("m2");
    for (let i = 1; i <= 9; i++) {
      expect((await e.poller.cicloUnico()).ok).toBe(false);
      expect(e.repo.fila("m2")).toMatchObject({ estado: "pendiente", intentos: i });
    }
    expect((await e.poller.cicloUnico()).ok).toBe(true);
    expect(e.repo.fila("m2")).toMatchObject({ estado: "error", intentos: 10 });
    expect(e.repo.fila("m3")!.estado).toBe("aceptado");
    expect(e.errores.some((o) => (o as { requiere_atencion?: boolean }).requiere_atencion === true)).toBe(true);
  });
});

describe("poller: 404 al obtener (borrado, o consistencia eventual de Gmail)", () => {
  const http404 = () => Object.assign(new Error("Requested entity was not found."), { code: "404", response: { status: 404 } });

  it("404 una sola vez y luego el mensaje aparece (consistencia eventual): se procesa normal, NADA se ignora", async () => {
    const e = montar();
    await e.poller.cicloUnico();
    for (let i = 1; i <= 4; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(100 * SEG);
    e.buzon.errorPorId.set("m2", http404());
    const r1 = await e.poller.cicloUnico();
    expect(r1.ok).toBe(false); // frena el lote en m2
    expect(e.repo.fila("m1")!.estado).toBe("aceptado");
    expect(e.repo.fila("m2")).toMatchObject({ estado: "pendiente", intentos: 1, error: "mensaje_no_disponible" });
    expect(e.repo.fila("m3")).toBeUndefined();
    e.buzon.errorPorId.delete("m2");
    const r2 = await e.poller.cicloUnico();
    expect(r2.ok).toBe(true);
    for (const id of ["m1", "m2", "m3", "m4"]) expect(e.repo.fila(id)!.estado, id).toBe("aceptado");
    expect(e.repo.filas().some((f) => f.estado === "ignorado")).toBe(false);
    for (const [id, n] of e.completados) expect(n, id).toBe(1);
    expect(e.completados.size).toBe(4);
  });

  it("404 persistente: 2 ciclos frenan la cola; al 3er intento se ignora (terminal) y los de atrás se procesan; exactly-once y cursor monótono", async () => {
    const e = montar();
    await e.poller.cicloUnico();
    for (let i = 1; i <= 5; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(100 * SEG);
    e.buzon.errorPorId.set("m2", http404());
    let previo = (await cursor(e))!.getTime();
    const mono = async () => {
      const c = (await cursor(e))!.getTime();
      expect(c).toBeGreaterThanOrEqual(previo);
      previo = c;
    };
    for (const n of [1, 2]) {
      expect((await e.poller.cicloUnico()).ok).toBe(false);
      expect(e.repo.fila("m2")).toMatchObject({ estado: "pendiente", intentos: n });
      expect(e.repo.fila("m3")).toBeUndefined();
      await mono();
    }
    const r3 = await e.poller.cicloUnico();
    expect(r3.ok).toBe(true);
    expect(e.repo.fila("m2")).toMatchObject({ estado: "ignorado", motivoIgnorado: "mensaje_no_disponible", intentos: 3 });
    for (const id of ["m1", "m3", "m4", "m5"]) expect(e.repo.fila(id)!.estado, id).toBe("aceptado");
    expect(e.advertencias.some((w) => (w as { intentos?: number }).intentos === 3)).toBe(true);
    await mono();
    for (const [id, n] of e.completados) expect(n, id).toBe(1);
    expect(e.completados.size).toBe(4);
    await e.poller.cicloUnico();
    expect(e.repo.fila("m2")!.estado).toBe("ignorado"); // terminal: no se relista
    expect(await cursor(e)).toEqual(new Date(T0 + 100 * SEG));
  });

  it("un 404 que viene de procesar (no de obtener) NO se saltea: sigue siendo permanente y cuenta intentos", async () => {
    const e = montar({ maxIntentos: 3 });
    await e.poller.cicloUnico();
    e.buzon.agregar("m1", T0 + SEG);
    e.avanzar(100 * SEG);
    const gmail = crearGmailPort(e.buzon.client, () => new Date(e.reloj()));
    const p = crearPoller({ gmail, repo: e.repo, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(e.reloj()), log: { info() {}, warn() {}, error() {} }, maxIntentos: 3, procesar: async () => { throw http404(); } });
    expect((await p.cicloUnico()).ok).toBe(false);
    expect(e.repo.fila("m1")).toMatchObject({ estado: "pendiente", intentos: 1 });
  });
});

describe("poller: token OAuth revocado/vencido", () => {
  const invalidGrant = () =>
    Object.assign(new Error("invalid_grant"), { code: "400", response: { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } } });
  const claves = (e: ReturnType<typeof montar>) =>
    e.errores.filter((o) => (o as { requiere_atencion?: boolean }).requiere_atencion === true && (o as { msg?: string }).msg === "gmail_auth_invalida");

  it("si falla listarNuevos con invalid_grant, TODOS los ciclos loguean error con requiere_atencion y la clave gmail_auth_invalida", async () => {
    const e = montar();
    await e.poller.cicloUnico();
    // el cliente de Gmail falla al listar (refresh token muerto)
    const roto = crearGmailPort({ users: { messages: { list: async () => { throw invalidGrant(); }, get: async () => { throw invalidGrant(); }, send: async () => { throw invalidGrant(); }, attachments: { get: async () => { throw invalidGrant(); } } } } }, () => new Date(e.reloj()));
    const p = crearPoller({ gmail: roto, repo: e.repo, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(e.reloj()), procesar: async () => {}, log: { info: () => {}, warn: () => {}, error: (o, msg) => e.errores.push({ ...o, msg }) } });
    for (let i = 0; i < 5; i++) {
      e.avanzar(10 * SEG);
      expect((await p.cicloUnico()).ok).toBe(false);
    }
    expect(claves(e).length).toBeGreaterThanOrEqual(5);
  });

  it("si el token muere después de listar y antes de obtener: nada pasa a 'error', se loguea la clave y se recupera", async () => {
    const e = montar({ maxIntentos: 2 });
    await e.poller.cicloUnico();
    for (let i = 1; i <= 6; i++) e.buzon.agregar(`m${i}`, T0 + i * SEG);
    e.avanzar(100 * SEG);
    e.buzon.falla.get = invalidGrant();
    for (let i = 0; i < 12; i++) expect((await e.poller.cicloUnico()).ok).toBe(false);
    expect(e.repo.filas().filter((f) => f.estado === "error")).toHaveLength(0);
    expect(claves(e).length).toBeGreaterThanOrEqual(12);
    e.buzon.falla.get = null;
    expect((await e.poller.cicloUnico()).ok).toBe(true);
    expect(e.completados.size).toBe(6);
  });
});

describe("poller: sin PII en errores", () => {
  it("un error de drizzle con un mail en los params no aparece en logs, fila 'error', estado() ni /health", async () => {
    const e = montar({ maxIntentos: 1 });
    await e.poller.cicloUnico();
    e.buzon.agregar("m1", T0 + SEG);
    e.avanzar(100 * SEG);
    const logs: string[] = [];
    e.siempreFalla.clear();
    // el procesamiento falla con un error que arrastra SQL + params con PII
    const gmail = crearGmailPort(e.buzon.client, () => new Date(e.reloj()));
    const poller = crearPoller({
      gmail, repo: e.repo, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(e.reloj()), maxIntentos: 1,
      log: { info: (o) => logs.push(JSON.stringify(o)), warn: (o) => logs.push(JSON.stringify(o)), error: (o) => logs.push(JSON.stringify(o)) },
      procesar: async () => {
        throw new FalsoDrizzleQueryError("insert into mensajes_entrantes values ($1)", ["ana@secreto.com"], new Error("connection terminated"));
      },
    });
    await poller.cicloUnico();
    const todo = JSON.stringify([logs, e.repo.fila("m1"), poller.estado()]);
    expect(todo).not.toContain("ana@secreto.com");
    expect(e.repo.fila("m1")).toMatchObject({ estado: "error", error: "connection terminated" });
    const h = await evaluarHealth(async () => {}, 2000, () => poller.estado());
    expect(JSON.stringify(h)).not.toContain("secreto");
    expect(h.body.poller?.hayError).toBe(false); // el veneno se saltó: el ciclo terminó OK
  });
});

// ─── Contrato con un puerto falso ──────────────────────────────────────────────────────────────────

function puertoFalso(listado: () => Promise<ResultadoListado>, mensajes: Record<string, MensajeGmail> = {}): GmailPort & { llamadas: number } {
  const p = {
    llamadas: 0,
    async listarNuevos() {
      p.llamadas++;
      return listado();
    },
    async obtener(id: string) {
      const m = mensajes[id];
      if (!m) throw new Error(`no existe ${id}`);
      return m;
    },
    async enviar() {
      return { id: "x" };
    },
    async descargarAdjunto(): Promise<Buffer> {
      throw new Error("descargarAdjunto no esperado en este test");
    },
  };
  return p;
}

const mensajeSimple = (id: string, ms: number): MensajeGmail => ({
  id,
  threadId: `th-${id}`,
  headers: [],
  asunto: null,
  from: null,
  adjuntos: [],
  fechaInterna: new Date(ms),
  omitidas: 0,
});

describe("poller: contrato con puerto falso", () => {
  it("si listarNuevos lanza (incluso un valor no-Error): el cursor no se toca, fallos se acumulan y se recupera", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    let rompe = 3;
    const gmail = puertoFalso(async () => {
      if (rompe-- > 0) throw "boom-string";
      return { ids: [], cotaSuperior: new Date(T0 + 10 * SEG), ventanaCompleta: true, hayMas: false };
    });
    const { log } = crearLog();
    const p = crearPoller({ gmail, repo, procesar: async () => {}, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log });
    for (let i = 1; i <= 3; i++) {
      expect((await p.cicloUnico()).ok).toBe(false);
      expect(p.estado().fallosConsecutivos).toBe(i);
      expect(await repo.leerCursor(TENANT)).toEqual(new Date(T0));
    }
    expect(p.estado().ultimoError).toBe("boom-string");
    expect((await p.cicloUnico()).ok).toBe(true);
    expect(p.estado()).toMatchObject({ fallosConsecutivos: 0, ultimoError: null });
    expect(p.estado().ultimoCicloOkEn).toEqual(new Date(T0));
    expect(await repo.leerCursor(TENANT)).toEqual(new Date(T0 + 10 * SEG));
  });

  it("errores del repo (leerCursor/guardarCursor) también son fallo de ciclo, no excepción", async () => {
    const base = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    const repo = { ...base, leerCursor: async () => { throw new Error("db caída"); } };
    const { log } = crearLog();
    const p = crearPoller({ gmail: puertoFalso(async () => { throw new Error("no debería llamarse"); }), repo, procesar: async () => {}, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log });
    const r = await p.cicloUnico();
    expect(r.ok).toBe(false);
    expect(p.estado().ultimoError).toBe("db caída");
  });

  it("el cursor nunca retrocede aunque el puerto devuelva una cota más vieja", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0 + 100 * SEG));
    const gmail = puertoFalso(async () => ({ ids: [], cotaSuperior: new Date(T0), ventanaCompleta: true, hayMas: false }));
    const { log } = crearLog();
    const p = crearPoller({ gmail, repo, procesar: async () => {}, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log });
    await p.cicloUnico();
    expect(await repo.leerCursor(TENANT)).toEqual(new Date(T0 + 100 * SEG));
    expect(p.estado().cursor).toEqual(new Date(T0 + 100 * SEG));
  });

  it("ventanaCompleta=false con lote procesado: cursor = fechaInterna del último, no la cota", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    const msgs = { a: mensajeSimple("a", T0 + 5 * SEG), b: mensajeSimple("b", T0 + 9 * SEG) };
    const gmail = puertoFalso(async () => ({ ids: ["a", "b"], cotaSuperior: new Date(T0 + 500 * SEG), ventanaCompleta: false, hayMas: true }), msgs);
    const { log } = crearLog();
    const p = crearPoller({ gmail, repo, procesar: async () => ({ accion: "ya_procesado" }), tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log });
    const r = await p.cicloUnico();
    expect(r).toMatchObject({ ok: true, procesados: 2, hayMas: true });
    expect(await repo.leerCursor(TENANT)).toEqual(new Date(T0 + 9 * SEG));
  });

  it("pasa a listarNuevos un callback conocidos que consulta el repo con el tenant", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    const { id } = await repo.registrarSiNuevo({ tenantId: TENANT, gmailMessageId: "k", threadId: "t", remitente: null, asunto: null });
    await repo.marcar(TENANT, id, { estado: "aceptado" });
    let visto: Set<string> | null = null;
    let maxVisto = 0;
    const gmail: GmailPort = {
      async listarNuevos(o) {
        visto = await o.conocidos(["k", "z"]);
        maxVisto = o.max;
        return { ids: [], cotaSuperior: new Date(T0), ventanaCompleta: true, hayMas: false };
      },
      obtener: async () => { throw new Error("x"); },
      enviar: async () => ({ id: "x" }),
      descargarAdjunto: async () => { throw new Error("x"); },
    };
    const { log } = crearLog();
    const p = crearPoller({ gmail, repo, procesar: async () => {}, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log, tamanoLote: 17 });
    await p.cicloUnico();
    expect([...visto!]).toEqual(["k"]);
    expect(maxVisto).toBe(17);
  });

  it("no solapa ciclos: dos cicloUnico concurrentes comparten UN solo ciclo", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    let liberar!: () => void;
    const traba = new Promise<void>((r) => (liberar = r));
    const msgs = { a: mensajeSimple("a", T0 + SEG) };
    const gmail = puertoFalso(async () => ({ ids: ["a"], cotaSuperior: new Date(T0 + 10 * SEG), ventanaCompleta: true, hayMas: false }), msgs);
    let activos = 0;
    let maxActivos = 0;
    const { log } = crearLog();
    const p = crearPoller({
      gmail, repo, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log,
      procesar: async () => { activos++; maxActivos = Math.max(maxActivos, activos); await traba; activos--; },
    });
    const a = p.cicloUnico();
    const b = p.cicloUnico();
    await new Promise((r) => setImmediate(r));
    liberar();
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual(rb);
    expect(gmail.llamadas).toBe(1);
    expect(maxActivos).toBe(1);
  });
});

// ─── Planificación ─────────────────────────────────────────────────────────────────────────────────

const asentar = () => new Promise<void>((r) => setImmediate(r));

function crearAgenda() {
  const cola: { fn: () => void; ms: number; cancelado: boolean; disparado: boolean }[] = [];
  const agenda: Agenda = {
    programar(fn, ms) {
      const t = { fn, ms, cancelado: false, disparado: false };
      cola.push(t);
      return () => {
        t.cancelado = true;
      };
    },
  };
  const pendientes = () => cola.filter((t) => !t.cancelado && !t.disparado);
  return {
    agenda,
    pendientes,
    todos: () => cola,
    async disparar() {
      const t = pendientes()[0]!;
      t.disparado = true;
      t.fn();
      await asentar();
      await asentar();
    },
  };
}

function montarProgramado(listado: () => Promise<ResultadoListado>, opts: { procesar?: () => Promise<unknown>; ids?: string[] } = {}) {
  const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
  void repo.guardarCursor(TENANT, new Date(T0));
  const ag = crearAgenda();
  const { log } = crearLog();
  const msgs = Object.fromEntries((opts.ids ?? []).map((id, i) => [id, mensajeSimple(id, T0 + (i + 1) * SEG)]));
  const gmail = puertoFalso(listado, msgs);
  const poller = crearPoller({
    gmail, repo, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log,
    procesar: opts.procesar ?? (async () => {}),
    agenda: ag.agenda,
    azar: () => 1,
  });
  return { poller, ag, gmail };
}

const vacio = async (): Promise<ResultadoListado> => ({ ids: [], cotaSuperior: new Date(T0), ventanaCompleta: true, hayMas: false });

describe("poller: planificación (setTimeout encadenado)", () => {
  it("iniciar programa el primer ciclo ya; tras un ciclo ok espera intervaloMs; nunca hay dos timers", async () => {
    const { poller, ag } = montarProgramado(vacio);
    poller.iniciar();
    expect(poller.estado().corriendo).toBe(true);
    expect(ag.pendientes().map((t) => t.ms)).toEqual([0]);
    await ag.disparar();
    expect(ag.pendientes().map((t) => t.ms)).toEqual([1000]);
    await ag.disparar();
    expect(ag.pendientes().map((t) => t.ms)).toEqual([1000]);
    await poller.detener();
  });

  it("si hayMas y el ciclo salió bien, relista de inmediato (0 ms)", async () => {
    let n = 0;
    const { poller, ag } = montarProgramado(
      async () => (n++ === 0
        ? { ids: ["a"], cotaSuperior: new Date(T0 + 5 * SEG), ventanaCompleta: false, hayMas: true }
        : vacio()),
      { ids: ["a"] },
    );
    poller.iniciar();
    await ag.disparar();
    expect(ag.pendientes().map((t) => t.ms)).toEqual([0]);
    await ag.disparar();
    expect(ag.pendientes().map((t) => t.ms)).toEqual([1000]);
    await poller.detener();
  });

  it("ciclos fallidos: backoff exponencial 1s,2s,4s... con tope de 5 min, y vuelve al intervalo al recuperarse", async () => {
    let falla = true;
    const { poller, ag } = montarProgramado(async () => {
      if (falla) throw new Error("gmail caído");
      return vacio();
    });
    poller.iniciar();
    const esperas: number[] = [];
    await ag.disparar();
    for (let i = 0; i < 12; i++) {
      esperas.push(ag.pendientes()[0]!.ms);
      await ag.disparar();
    }
    expect(esperas.slice(0, 4)).toEqual([1000, 2000, 4000, 8000]);
    expect(Math.max(...esperas)).toBe(300_000);
    expect(esperas.at(-1)).toBe(300_000);
    expect(poller.estado().fallosConsecutivos).toBe(13);
    falla = false;
    await ag.disparar();
    expect(ag.pendientes().map((t) => t.ms)).toEqual([1000]);
    expect(poller.estado().fallosConsecutivos).toBe(0);
    await poller.detener();
  });

  it("el jitter reduce el backoff pero la espera nunca baja de intervaloMs", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    const ag = crearAgenda();
    const { log } = crearLog();
    const poller = crearPoller({
      gmail: puertoFalso(async () => { throw new Error("x"); }), repo, tenantId: TENANT, intervaloMs: 1000,
      ahora: () => new Date(T0), log, procesar: async () => {}, agenda: ag.agenda, azar: () => 0,
    });
    poller.iniciar();
    await ag.disparar();
    expect(ag.pendientes().map((t) => t.ms)).toEqual([1000]); // 1000*0.5 = 500 < intervalo -> 1000
    await ag.disparar();
    await ag.disparar();
    expect(ag.pendientes().map((t) => t.ms)).toEqual([2000]); // 4000*0.5
    await poller.detener();
  });

  it("detener cancela el timer pendiente y no programa más", async () => {
    const { poller, ag } = montarProgramado(vacio);
    poller.iniciar();
    await ag.disparar();
    await poller.detener();
    expect(poller.estado().corriendo).toBe(false);
    expect(ag.pendientes()).toHaveLength(0);
  });

  it("detener espera el ciclo en vuelo y después no reprograma", async () => {
    let liberar!: () => void;
    const traba = new Promise<void>((r) => (liberar = r));
    const { poller, ag } = montarProgramado(
      async () => ({ ids: ["a"], cotaSuperior: new Date(T0 + 5 * SEG), ventanaCompleta: true, hayMas: false }),
      { ids: ["a"], procesar: () => traba },
    );
    poller.iniciar();
    ag.pendientes()[0]!.disparado = true;
    ag.todos()[0]!.fn();
    await asentar();
    let detenido = false;
    const d = poller.detener().then(() => (detenido = true));
    await asentar();
    expect(detenido).toBe(false); // espera al ciclo en vuelo
    liberar();
    await d;
    expect(detenido).toBe(true);
    expect(ag.pendientes()).toHaveLength(0);
  });

  it("iniciar dos veces no duplica el lazo", async () => {
    const { poller, ag } = montarProgramado(vacio);
    poller.iniciar();
    poller.iniciar();
    expect(ag.pendientes()).toHaveLength(1);
    await poller.detener();
  });
});

// ─── Watchdog, obsolescencia y detener acotado ─────────────────────────────────────────────────────

function montarWd(opts: { intervaloMs?: number } = {}) {
  let reloj = T0;
  const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
  void repo.guardarCursor(TENANT, new Date(T0));
  const ag = crearAgenda();
  const { log, errores } = crearLog();
  let liberar!: () => void;
  let traba = new Promise<void>((r) => (liberar = r));
  let colgar = false;
  let ids: string[] = [];
  const msgs: Record<string, MensajeGmail> = {};
  const gmail = puertoFalso(
    async () => ({ ids, cotaSuperior: new Date(reloj), ventanaCompleta: true, hayMas: false }),
    msgs,
  );
  const poller = crearPoller({
    gmail, repo, tenantId: TENANT, intervaloMs: opts.intervaloMs ?? 1000, ahora: () => new Date(reloj), log,
    procesar: async () => { if (colgar) await traba; },
    agenda: ag.agenda, azar: () => 1, cicloTimeoutMs: 5000, detenerTimeoutMs: 700,
  });
  return {
    poller, ag, gmail, errores,
    avanzar: (ms: number) => (reloj += ms),
    colgarUnMensaje() { colgar = true; ids = ["h"]; msgs.h = mensajeSimple("h", T0 + SEG); },
    liberar: () => liberar(),
    rearmar: () => { traba = new Promise<void>((r) => (liberar = r)); },
    disparar: async (ms: number) => {
      const t = ag.pendientes().find((x) => x.ms === ms)!;
      t.disparado = true;
      t.fn();
      await asentar();
      await asentar();
    },
  };
}

describe("poller: watchdog de ciclo", () => {
  it("un ciclo colgado se marca colgado + falla + log requiere_atencion, SIN lanzar otro ciclo; al terminar se limpia", async () => {
    const w = montarWd();
    w.colgarUnMensaje();
    w.poller.iniciar();
    await w.disparar(0);
    expect(w.ag.pendientes().map((t) => t.ms)).toEqual([5000]); // solo el watchdog
    await w.disparar(5000);
    const est = w.poller.estado();
    expect(est.colgado).toBe(true);
    expect(est.fallosConsecutivos).toBe(1);
    expect(w.errores.some((o) => (o as { requiere_atencion?: boolean }).requiere_atencion === true)).toBe(true);

    const otra = w.poller.cicloUnico(); // no arranca un segundo ciclo
    await asentar();
    expect(w.gmail.llamadas).toBe(1);
    expect(w.ag.pendientes()).toHaveLength(0);

    w.liberar();
    await otra;
    await asentar();
    expect(w.poller.estado().colgado).toBe(false);
    expect(w.poller.estado().fallosConsecutivos).toBe(0);
    expect(w.ag.pendientes().map((t) => t.ms)).toEqual([1000]); // el lazo reanuda
    await w.poller.detener();
  });

  it("si el ciclo termina a tiempo el watchdog se cancela", async () => {
    const w = montarWd();
    w.poller.iniciar();
    await w.disparar(0);
    expect(w.ag.pendientes().map((t) => t.ms)).toEqual([1000]);
    expect(w.poller.estado().colgado).toBe(false);
    await w.poller.detener();
  });
});

describe("poller: obsoleto", () => {
  it("obsoleto = último ciclo OK más viejo que max(3*intervalo, 5 min), según el reloj inyectado", async () => {
    const w = montarWd({ intervaloMs: 1000 });
    await w.poller.cicloUnico();
    expect(w.poller.estado().obsoleto).toBe(false);
    w.avanzar(299_000);
    expect(w.poller.estado().obsoleto).toBe(false);
    w.avanzar(2000);
    expect(w.poller.estado().obsoleto).toBe(true);
    await w.poller.cicloUnico();
    expect(w.poller.estado().obsoleto).toBe(false);
  });

  it("con intervalo grande el umbral es 3*intervalo", async () => {
    const w = montarWd({ intervaloMs: 120_000 });
    await w.poller.cicloUnico();
    w.avanzar(359_000);
    expect(w.poller.estado().obsoleto).toBe(false);
    w.avanzar(2000);
    expect(w.poller.estado().obsoleto).toBe(true);
  });

  it("si nunca hubo un ciclo OK, cuenta desde el arranque del poller", async () => {
    const w = montarWd();
    expect(w.poller.estado().obsoleto).toBe(false);
    w.avanzar(301_000);
    expect(w.poller.estado().obsoleto).toBe(true);
  });
});

describe("poller: detener acotado", () => {
  it("con un ciclo colgado, detener() no espera para siempre: sigue tras detenerTimeoutMs", async () => {
    const w = montarWd();
    w.colgarUnMensaje();
    w.poller.iniciar();
    await w.disparar(0);
    let listo = false;
    const d = w.poller.detener().then(() => (listo = true));
    await asentar();
    expect(listo).toBe(false);
    await w.disparar(700);
    await d;
    expect(listo).toBe(true);
    w.liberar();
  });

  it("si el ciclo termina antes del tope, detener() vuelve enseguida y cancela su timer", async () => {
    const w = montarWd();
    w.colgarUnMensaje();
    w.poller.iniciar();
    await w.disparar(0);
    const d = w.poller.detener();
    w.liberar();
    await d;
    expect(w.ag.pendientes()).toHaveLength(0);
  });
});

describe("poller: robustez del lazo", () => {
  it("un logger que lanza no mata el ciclo ni el lazo", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    const ag = crearAgenda();
    const roto = () => { throw new Error("logger roto"); };
    const poller = crearPoller({
      gmail: puertoFalso(async () => { throw new Error("gmail caído"); }), repo, tenantId: TENANT, intervaloMs: 1000,
      ahora: () => new Date(T0), log: { info: roto, warn: roto, error: roto }, procesar: async () => {}, agenda: ag.agenda, azar: () => 1,
    });
    await expect(poller.cicloUnico()).resolves.toMatchObject({ ok: false });
    poller.iniciar();
    await ag.disparar();
    expect(ag.pendientes()).toHaveLength(1); // sigue reprogramando
    await poller.detener();
  });

  it("si la agenda falla al reprogramar no hay unhandled rejection", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    const base = crearAgenda();
    let n = 0;
    const agenda: Agenda = {
      programar(fn, ms) {
        if (++n === 3) throw new Error("agenda rota"); // 1 = inicio, 2 = watchdog, 3 = reprogramación
        return base.agenda.programar(fn, ms);
      },
    };
    const { log } = crearLog();
    const rechazos: unknown[] = [];
    const h = (r: unknown) => rechazos.push(r);
    process.on("unhandledRejection", h);
    const poller = crearPoller({ gmail: puertoFalso(vacio), repo, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log, procesar: async () => {}, agenda });
    poller.iniciar();
    await base.disparar();
    await asentar();
    await asentar();
    process.off("unhandledRejection", h);
    expect(rechazos).toHaveLength(0);
    await poller.detener();
  });

  it("iniciar() con un detener() todavía pendiente no deja dos cadenas de timers", async () => {
    const w = montarWd();
    w.colgarUnMensaje();
    w.poller.iniciar();
    await w.disparar(0);
    const d = w.poller.detener(); // espera al ciclo colgado (hasta 700 ms)
    w.poller.iniciar();
    w.liberar();
    await d;
    await asentar();
    await asentar();
    expect(w.ag.pendientes().map((t) => t.ms)).toEqual([0]); // una sola cadena
    await w.poller.detener();
  });
});

describe("poller: tope de espera de detener por defecto", () => {
  it("es 5 s (para que cerrar la DB corra antes del SIGKILL de la plataforma)", async () => {
    const repo = crearMensajesRepoMemoria({ tenants: { r: TENANT } });
    await repo.guardarCursor(TENANT, new Date(T0));
    const ag = crearAgenda();
    const { log } = crearLog();
    let liberar!: () => void;
    const traba = new Promise<void>((r) => (liberar = r));
    const poller = crearPoller({
      gmail: puertoFalso(async () => ({ ids: ["a"], cotaSuperior: new Date(T0 + SEG), ventanaCompleta: true, hayMas: false }), { a: mensajeSimple("a", T0 + SEG) }),
      repo, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(T0), log, procesar: () => traba, agenda: ag.agenda,
    });
    poller.iniciar();
    ag.pendientes()[0]!.disparado = true;
    ag.todos()[0]!.fn();
    await asentar();
    const d = poller.detener();
    await asentar();
    expect(ag.pendientes().map((t) => t.ms)).toContain(5000);
    liberar();
    await d;
  });
});

describe("poller + procesarMensaje: error de configuración de la base (42P01 y compañía)", () => {
  const pg = (code: string) => Object.assign(new Error("pg"), { name: "PostgresError", code, query: "q", parameters: [] });

  it.each(["42P01", "42703", "42501", "28P01", "3D000"])("SQLSTATE %s: ningún mensaje pasa a 'error', se loguea db_config_invalida y se recupera con exactly-once", async (code) => {
    const e = montar({ dryRun: false, maxIntentos: 3 });
    await e.poller.cicloUnico();
    e.buzon.agregar("a", T0 + SEG, "x@ext.com");
    e.avanzar(100 * SEG);
    let rota = true;
    const repoRoto = {
      ...e.repo,
      ultimoReboteA: async (t: string, r: string) => {
        if (rota) throw new FalsoDrizzleQueryError("select max(...) where remitente = $1", [r], pg(code));
        return e.repo.ultimoReboteA(t, r);
      },
    };
    const gmail = crearGmailPort(e.buzon.client, () => new Date(e.reloj()));
    const errores: object[] = [];
    const log = { info() {}, warn() {}, error: (o: object, msg?: string) => errores.push({ ...o, msg }) };
    const procesar = (m: MensajeGmail) =>
      procesarMensaje(m, { tenantId: TENANT, maestro: [{ email: "ana@prov.com", activo: true }], casillaPropia: "facturas@rochester.example", authservId: "mx.google.com", cooldownHoras: 24, ahora: () => new Date(e.reloj()), dryRun: false, repo: repoRoto, enviar: (r) => gmail.enviar(r), log });
    const p = crearPoller({ gmail, repo: repoRoto, tenantId: TENANT, intervaloMs: 1000, ahora: () => new Date(e.reloj()), log, maxIntentos: 3, procesar });
    for (let i = 0; i < 12; i++) expect((await p.cicloUnico()).ok).toBe(false);
    expect(e.repo.filas().filter((f) => f.estado === "error")).toHaveLength(0);
    const claves = errores.filter((o) => (o as { requiere_atencion?: boolean }).requiere_atencion === true && (o as { msg?: string }).msg === "db_config_invalida");
    expect(claves.length).toBeGreaterThanOrEqual(12);
    expect(JSON.stringify(errores)).not.toContain("x@ext.com");
    rota = false;
    expect((await p.cicloUnico()).ok).toBe(true);
    expect(e.buzon.enviados).toHaveLength(1);
    expect(e.repo.fila("a")!.estado).toBe("rebotado");
    await p.cicloUnico();
    expect(e.buzon.enviados).toHaveLength(1);
  });
});
