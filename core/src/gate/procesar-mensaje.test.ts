import { describe, expect, it } from "vitest";
import type { MensajeGmail, RespuestaSaliente } from "../gmail/port.js";
import { crearMensajesRepoMemoria } from "../mensajes/repo-memoria.js";
import type { MensajesRepo } from "../mensajes/repo.js";
import { crearContadorAmbiguos } from "./ambiguos.js";
import { procesarMensaje, type DepsProcesar } from "./procesar-mensaje.js";

const rechazo = (status: number) => Object.assign(new Error(`HTTP ${status}`), { response: { status } });

const T = "tenant-1";
const CASILLA = "facturas@rochester.example";
const AHORA = new Date("2026-03-10T12:00:00.000Z");
const HORA = 3_600_000;

const maestro = [
  { email: "ana@prov.com", activo: true },
  { email: "inactivo@prov.com", activo: false },
];

function msg(id: string, from: string | null, extra: { name: string; value: string }[] = [], dmarc = "pass"): MensajeGmail {
  return {
    id,
    threadId: `th-${id}`,
    headers: [
      ...(from ? [{ name: "From", value: from }] : []),
      { name: "Message-ID", value: `<${id}@prov.com>` },
      { name: "Authentication-Results", value: `mx.google.com; dkim=pass; spf=pass; dmarc=${dmarc}` },
      ...extra,
    ],
    asunto: "Factura 1",
    from,
    adjuntos: [],
    fechaInterna: AHORA,
    omitidas: 0,
  };
}

type Entorno = ReturnType<typeof montar>;

function montar(opts: { conAmbiguos?: boolean; dryRun?: boolean; falloEnvio?: Error; ahora?: () => Date; cooldownHoras?: number } = {}) {
  const repo = crearMensajesRepoMemoria({ tenants: { rochester: T }, maestro: { [T]: maestro } });
  const eventos: string[] = [];
  const enviados: RespuestaSaliente[] = [];
  const logs: { nivel: string; obj: Record<string, unknown> }[] = [];

  const repoEspia: MensajesRepo = {
    ...repo,
    marcar: async (t, id, c) => {
      eventos.push(`marcar:${c.estado ?? "-"}`);
      return repo.marcar(t, id, c);
    },
  };
  const deps: DepsProcesar = {
    tenantId: T,
    maestro,
    casillaPropia: CASILLA,
    authservId: "mx.google.com",
    cooldownHoras: opts.cooldownHoras ?? 24,
    ahora: opts.ahora ?? (() => AHORA),
    dryRun: opts.dryRun ?? false,
    repo: repoEspia,
    enviar: async (r) => {
      eventos.push("enviar");
      if (opts.falloEnvio) throw opts.falloEnvio;
      enviados.push(r);
      return { id: `sent-${enviados.length}` };
    },
    ...(opts.conAmbiguos ? { ambiguos: crearContadorAmbiguos() } : {}),
    log: {
      info: (obj) => logs.push({ nivel: "info", obj: obj as Record<string, unknown> }),
      warn: (obj) => logs.push({ nivel: "warn", obj: obj as Record<string, unknown> }),
      error: (obj) => logs.push({ nivel: "error", obj: obj as Record<string, unknown> }),
    },
  };
  return { repo, deps, eventos, enviados, logs };
}

const correr = (e: Entorno, m: MensajeGmail) => procesarMensaje(m, e.deps);

describe("procesarMensaje: tabla de decisión", () => {
  it("autorizado -> aceptado, sin enviar nada", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", "Ana <ana@prov.com>"));
    expect(r).toEqual({ accion: "aceptado" });
    expect(e.repo.fila("m1")).toMatchObject({ estado: "aceptado", remitente: "ana@prov.com" });
    expect(e.enviados).toHaveLength(0);
  });

  it("no autorizado -> rebotado y se envía un rebote al remitente", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", "Eve <eve@otro.com>"));
    expect(r).toEqual({ accion: "rebotado", causal: "remitente_no_autorizado" });
    expect(e.repo.fila("m1")).toMatchObject({
      estado: "rebotado",
      causal: "remitente_no_autorizado",
      reboteEnviadoEn: AHORA,
    });
    expect(e.enviados).toHaveLength(1);
    expect(e.enviados[0]!.threadId).toBe("th-m1");
    expect(Buffer.from(e.enviados[0]!.raw, "base64url").toString("utf8")).toContain("To: eve@otro.com");
  });

  it("inactivo -> rebotado con causal remitente_inactivo", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", "inactivo@prov.com"));
    expect(r).toEqual({ accion: "rebotado", causal: "remitente_inactivo" });
    expect(e.enviados).toHaveLength(1);
  });

  it("DMARC fail -> ignorado remitente_no_verificado, NUNCA rebotado", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", "eve@otro.com", [], "fail"));
    expect(r).toEqual({ accion: "ignorado", causal: "remitente_no_verificado" });
    expect(e.repo.fila("m1")).toMatchObject({ estado: "ignorado", causal: "remitente_no_verificado" });
    expect(e.enviados).toHaveLength(0);
  });

  it("sin Authentication-Results confiable -> ignorado, no rebota", async () => {
    const e = montar();
    const m = msg("m1", "eve@otro.com");
    m.headers = m.headers.filter((h) => h.name !== "Authentication-Results");
    expect((await correr(e, m)).accion).toBe("ignorado");
    expect(e.enviados).toHaveLength(0);
  });

  it("From ilegible -> ignorado y remitente queda null", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", null));
    expect(r.accion).toBe("ignorado");
    expect(e.repo.fila("m1")!.remitente).toBeNull();
    expect(e.enviados).toHaveLength(0);
  });

  it("Auto-Submitted -> ignorado auto_submitted", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", "eve@otro.com", [{ name: "Auto-Submitted", value: "auto-replied" }]));
    expect(r).toEqual({ accion: "ignorado", motivoIgnorado: "auto_submitted" });
    expect(e.repo.fila("m1")).toMatchObject({ estado: "ignorado", motivoIgnorado: "auto_submitted" });
    expect(e.enviados).toHaveLength(0);
  });

  it("mail de lista -> ignorado lista_distribucion", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", "eve@otro.com", [{ name: "List-Id", value: "<l.x.com>" }]));
    expect(r).toEqual({ accion: "ignorado", motivoIgnorado: "lista_distribucion" });
  });

  it("propia casilla -> ignorado propia_casilla", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", CASILLA));
    expect(r).toEqual({ accion: "ignorado", motivoIgnorado: "propia_casilla" });
    expect(e.enviados).toHaveLength(0);
  });

  it("destinatario automático -> ignorado destinatario_automatico (skip, sin envío ni excepción)", async () => {
    const e = montar();
    const r = await correr(e, msg("m1", "noreply2@otro.com"));
    expect(r).toEqual({ accion: "ignorado", causal: "remitente_no_autorizado", motivoIgnorado: "destinatario_automatico" });
    expect(e.repo.fila("m1")).toMatchObject({ estado: "ignorado", motivoIgnorado: "destinatario_automatico" });
    expect(e.enviados).toHaveLength(0);
  });
});

describe("procesarMensaje: idempotencia", () => {
  it("el mismo mensaje dos veces: la segunda es ya_procesado y hubo UN solo envío", async () => {
    const e = montar();
    const m = msg("m1", "eve@otro.com");
    expect((await correr(e, m)).accion).toBe("rebotado");
    expect(await correr(e, m)).toEqual({ accion: "ya_procesado" });
    expect(e.enviados).toHaveLength(1);
  });

  it("un mensaje 'pendiente' (crash previo) SÍ se reprocesa", async () => {
    const e = montar();
    await e.repo.registrarSiNuevo({ tenantId: T, gmailMessageId: "m1", threadId: "th", remitente: null, asunto: null });
    expect((await correr(e, msg("m1", "ana@prov.com"))).accion).toBe("aceptado");
  });
});

describe("procesarMensaje: cooldown", () => {
  it("segundo rebote al mismo remitente dentro de la ventana -> ignorado cooldown_rebote, sin envío", async () => {
    let ahora = AHORA;
    const e = montar({ ahora: () => ahora });
    await correr(e, msg("m1", "eve@otro.com"));
    ahora = new Date(AHORA.getTime() + 23 * HORA);
    const r = await correr(e, msg("m2", "eve@otro.com"));
    expect(r).toEqual({ accion: "ignorado", causal: "remitente_no_autorizado", motivoIgnorado: "cooldown_rebote" });
    expect(e.enviados).toHaveLength(1);
  });

  it("pasada la ventana vuelve a rebotar", async () => {
    let ahora = AHORA;
    const e = montar({ ahora: () => ahora });
    await correr(e, msg("m1", "eve@otro.com"));
    ahora = new Date(AHORA.getTime() + 25 * HORA);
    expect((await correr(e, msg("m2", "eve@otro.com"))).accion).toBe("rebotado");
    expect(e.enviados).toHaveLength(2);
  });

  it("x+1@ext.com y x+2@ext.com comparten cooldown", async () => {
    const e = montar();
    await correr(e, msg("m1", "x+1@otro.com"));
    const r = await correr(e, msg("m2", "X+2@otro.com"));
    expect(r.motivoIgnorado).toBe("cooldown_rebote");
    expect(e.enviados).toHaveLength(1);
  });

  it("el cooldown es por remitente", async () => {
    const e = montar();
    await correr(e, msg("m1", "eve@otro.com"));
    expect((await correr(e, msg("m2", "mallory@otro.com"))).accion).toBe("rebotado");
  });
});

describe("procesarMensaje: dry-run", () => {
  it("registra la decisión pero NO envía: ignorado + dry_run + causal, con log info", async () => {
    const e = montar({ dryRun: true });
    const r = await correr(e, msg("m1", "eve@otro.com"));
    expect(r).toEqual({ accion: "ignorado", causal: "remitente_no_autorizado", motivoIgnorado: "dry_run" });
    expect(e.repo.fila("m1")).toMatchObject({
      estado: "ignorado",
      motivoIgnorado: "dry_run",
      causal: "remitente_no_autorizado",
      reboteEnviadoEn: null,
    });
    expect(e.repo.fila("m1")?.respuestaPreview).toMatchObject({
      tipo: "rebote",
      destinatario: "eve@otro.com",
      asunto: "Re: Factura 1",
      causal: "remitente_no_autorizado",
      dryRun: true,
      enviado: false,
    });
    expect(e.repo.fila("m1")?.respuestaPreview?.cuerpo).toContain("NO fue procesada");
    expect(e.enviados).toHaveLength(0);
    expect(e.logs.some((l) => l.nivel === "info" && l.obj.dryRun === true)).toBe(true);
  });

  it("dry-run NUNCA llama a enviar, aunque persista la vista previa", async () => {
    const e = montar({ dryRun: true });
    await correr(e, msg("m1", "eve@otro.com"));
    expect(e.enviados).toHaveLength(0);
    expect(e.eventos).not.toContain("enviar");
    expect(e.repo.fila("m1")?.respuestaPreview?.enviado).toBe(false);
  });

  it("dry-run no consume el cooldown (no hay rebote enviado)", async () => {
    const e = montar({ dryRun: true });
    await correr(e, msg("m1", "eve@otro.com"));
    const r = await correr(e, msg("m2", "eve@otro.com"));
    expect(r.motivoIgnorado).toBe("dry_run");
  });
});

describe("procesarMensaje: envío en vivo", () => {
  it("marca ANTES de enviar (at-most-once)", async () => {
    const e = montar();
    await correr(e, msg("m1", "eve@otro.com"));
    expect(e.eventos).toEqual(["marcar:rebotado", "enviar"]);
  });

  it("si Gmail RECHAZA el envío (400): revierte a pendiente (y limpia reboteEnviadoEn) y relanza para que el poller cuente el intento", async () => {
    const e = montar({ falloEnvio: rechazo(400) });
    await expect(correr(e, msg("m1", "eve@otro.com"))).rejects.toThrow("HTTP 400");
    expect(e.eventos).toEqual(["marcar:rebotado", "enviar", "marcar:pendiente"]);
    expect(e.repo.fila("m1")).toMatchObject({ estado: "pendiente", reboteEnviadoEn: null });
    expect(await e.repo.ultimoReboteA(T, "eve@otro.com")).toBeNull();
  });

  it("tras un envío fallido, el reintento NO queda bloqueado por su propio cooldown", async () => {
    const e = montar({ falloEnvio: rechazo(400) });
    await expect(correr(e, msg("m1", "eve@otro.com"))).rejects.toThrow();
    const ok = montar();
    // mismo repo, envío sano
    const r = await procesarMensaje(msg("m1", "eve@otro.com"), { ...e.deps, repo: e.repo, enviar: ok.deps.enviar });
    expect(r.accion).toBe("rebotado");
    expect(ok.enviados).toHaveLength(1);
  });

  it("si además falla el revert, igual relanza el error ORIGINAL del envío y loguea error", async () => {
    const e = montar({ falloEnvio: rechazo(400) });
    let n = 0;
    const base = e.deps.repo.marcar;
    e.deps.repo = {
      ...e.deps.repo,
      marcar: async (t, id, c) => {
        if (++n === 2) throw new Error("db caída");
        return base(t, id, c);
      },
    };
    await expect(correr(e, msg("m1", "eve@otro.com"))).rejects.toThrow("HTTP 400");
    expect(e.logs.some((l) => l.nivel === "error")).toBe(true);
  });
});

describe("procesarMensaje: fallos de envío ambiguos", () => {
  const ambiguos: [string, Error][] = [
    ["timeout", Object.assign(new Error("timeout of 30000ms exceeded"), { code: "TimeoutError" })],
    ["reset de red", Object.assign(new Error("socket hang up"), { code: "ECONNRESET" })],
    ["5xx", rechazo(503)],
  ];
  it.each(ambiguos)("%s: se CONSERVA rebotado + reboteEnviadoEn, se loguea envio_ambiguo y NO se reintenta", async (_n, err) => {
    const e = montar({ falloEnvio: err });
    const r = await correr(e, msg("m1", "eve@otro.com"));
    expect(r).toEqual({ accion: "rebotado", causal: "remitente_no_autorizado" });
    expect(e.repo.fila("m1")).toMatchObject({ estado: "rebotado", reboteEnviadoEn: AHORA });
    expect(e.repo.fila("m1")!.error).toMatch(/^envio_ambiguo: /);
    expect(e.repo.fila("m1")!.error!.length).toBeLessThanOrEqual(200);
    expect(e.eventos).toEqual(["marcar:rebotado", "enviar", "marcar:-"]); // 2º marcar = solo deja el rastro (error), sin cambiar estado ni revertir
    expect(e.logs.some((l) => l.nivel === "warn" && l.obj.envio_ambiguo === true)).toBe(true);
    expect(await correr(e, msg("m1", "eve@otro.com"))).toEqual({ accion: "ya_procesado" });
    expect(e.eventos.filter((x) => x === "enviar")).toHaveLength(1);
  });

  it.each([
    ["TypeError (bug de programación)", new TypeError("x is not a function")],
    ["Gmail aceptó pero no devolvió id", new Error("Gmail no devolvió id al enviar el mensaje")],
  ])("sin ninguna señal (%s): ambiguo pero se loguea a nivel ERROR con requiere_atencion", async (_n, err) => {
    const e = montar({ falloEnvio: err });
    const r = await correr(e, msg("m1", "eve@otro.com"));
    expect(r.accion).toBe("rebotado");
    expect(e.repo.fila("m1")).toMatchObject({ estado: "rebotado", reboteEnviadoEn: AHORA });
    expect(e.logs.some((l) => l.nivel === "error" && l.obj.requiere_atencion === true && l.obj.envio_ambiguo === true)).toBe(true);
    expect(e.repo.fila("m1")!.error).toMatch(/^envio_ambiguo: /);
  });

  it("5 envíos ambiguos en la ventana -> UN log error envio_ambiguo_reiterado con requiere_atencion (y no se repite dentro del silencio)", async () => {
    const e = montar({ falloEnvio: Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }), conAmbiguos: true });
    for (let i = 1; i <= 8; i++) await correr(e, msg(`m${i}`, `eve${i}@otro.com`));
    const reiterados = e.logs.filter((l) => l.nivel === "error" && (l.obj as { evento?: string }).evento === "envio_ambiguo_reiterado");
    expect(reiterados).toHaveLength(1);
    expect(reiterados[0]!.obj).toMatchObject({ requiere_atencion: true });
  });

  it.each(["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED", "ENETUNREACH", "EHOSTUNREACH"])(
    "fallo de la fase de conexión (%s): provablemente NO salió -> revierte a pendiente y relanza",
    async (code) => {
      const e = montar({ falloEnvio: Object.assign(new Error(code), { code }) });
      await expect(correr(e, msg("m1", "eve@otro.com"))).rejects.toThrow(code);
      expect(e.repo.fila("m1")).toMatchObject({ estado: "pendiente", reboteEnviadoEn: null });
      expect(e.eventos).toEqual(["marcar:rebotado", "enviar", "marcar:pendiente"]);
    },
  );

  it.each([400, 401, 403, 404, 429])("rechazo explícito %i de Gmail: revierte a pendiente y relanza", async (status) => {
    const e = montar({ falloEnvio: rechazo(status) });
    await expect(correr(e, msg("m1", "eve@otro.com"))).rejects.toThrow(`HTTP ${status}`);
    expect(e.repo.fila("m1")).toMatchObject({ estado: "pendiente", reboteEnviadoEn: null });
  });
});

describe("procesarMensaje: extracción de facturas (opcional)", () => {
  const RES = { adjuntos: 1, elegidos: 1, comprobantes: 1, tokensEntrada: 7 };
  const conExtraccion = (e: Entorno, procesar?: NonNullable<DepsProcesar["extraccion"]>["procesar"]) => {
    const llamadas: { tenantId: string; mensajeId: string; msgId: string }[] = [];
    e.deps.extraccion = {
      procesar:
        procesar ??
        (async (a) => {
          llamadas.push({ tenantId: a.tenantId, mensajeId: a.mensajeId, msgId: a.msg.id });
          return { resultado: "ok", resumen: RES };
        }),
    };
    return llamadas;
  };

  it("sin extracción configurada: aceptado como siempre y las columnas de extracción quedan en NULL", async () => {
    const e = montar();
    await correr(e, msg("m1", "Ana <ana@prov.com>"));
    expect(e.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: null, extraccionResumen: null });
  });

  it("aceptado + extracción: extrae ANTES de marcar y guarda resultado y resumen junto con el estado", async () => {
    const e = montar();
    const orden: string[] = [];
    conExtraccion(e, async () => {
      orden.push(`extraer(estado=${e.repo.fila("m1")!.estado})`);
      return { resultado: "ok", resumen: RES };
    });
    const r = await correr(e, msg("m1", "Ana <ana@prov.com>"));
    expect(r).toEqual({ accion: "aceptado" });
    expect(orden).toEqual(["extraer(estado=pendiente)"]);
    expect(e.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "ok", extraccionResumen: RES });
    expect(e.eventos).toEqual(["marcar:aceptado"]);
  });

  it("le pasa tenantId, el id de la FILA del mensaje y el mensaje", async () => {
    const e = montar();
    const llamadas = conExtraccion(e);
    await correr(e, msg("m1", "Ana <ana@prov.com>"));
    expect(llamadas).toEqual([{ tenantId: T, mensajeId: e.repo.fila("m1")!.id, msgId: "m1" }]);
  });

  it("si la extracción lanza, el error se propaga y el mensaje sigue pendiente (el poller reintenta)", async () => {
    const e = montar();
    conExtraccion(e, async () => {
      throw new Error("529");
    });
    await expect(correr(e, msg("m1", "Ana <ana@prov.com>"))).rejects.toThrow("529");
    expect(e.repo.fila("m1")).toMatchObject({ estado: "pendiente", extraccionResultado: null });
    expect(e.eventos).toEqual([]);
  });

  it("loguea extraccion_resumen (info) con contadores y sin datos del mensaje", async () => {
    const e = montar();
    conExtraccion(e);
    await correr(e, msg("m1", "Ana <ana@prov.com>"));
    const l = e.logs.find((x) => x.obj.evento === "extraccion_resumen");
    expect(l).toMatchObject({ nivel: "info", obj: { gmailMessageId: "m1", resultado: "ok", comprobantes: 1, tokensEntrada: 7 } });
    expect(JSON.stringify(e.logs)).not.toContain("ana@prov.com");
  });

  it("SEGURIDAD: ignorado, rebotado, cooldown, dry-run y reglas previas NUNCA invocan la extracción", async () => {
    const e = montar({ dryRun: false });
    const llamadas = conExtraccion(e);
    await correr(e, msg("a", "Eve <eve@otro.com>")); // rebote real
    await correr(e, msg("b", "Eve <eve@otro.com>")); // cooldown
    await correr(e, msg("c", "Ana <ana@prov.com>", [{ name: "Auto-Submitted", value: "auto-generated" }]));
    await correr(e, msg("d", "Ana <ana@prov.com>", [], "fail")); // spoof
    await correr(e, msg("f", "Inactivo <inactivo@prov.com>"));
    await correr(e, msg("g", null));
    expect(llamadas).toEqual([]);
    const dry = montar({ dryRun: true });
    const llamadasDry = conExtraccion(dry);
    await correr(dry, msg("a", "Eve <eve@otro.com>"));
    expect(llamadasDry).toEqual([]);
  });

  it("un mensaje ya terminal no vuelve a extraerse", async () => {
    const e = montar();
    const llamadas = conExtraccion(e);
    await correr(e, msg("m1", "Ana <ana@prov.com>"));
    expect(await correr(e, msg("m1", "Ana <ana@prov.com>"))).toEqual({ accion: "ya_procesado" });
    expect(llamadas).toHaveLength(1);
  });
});

describe("procesarMensaje: privacidad de logs", () => {
  it("loguea id y dominio, nunca el mail completo, el asunto ni los headers", async () => {
    const e = montar({ dryRun: true });
    await correr(e, msg("m1", "Eve <eve@otro.com>"));
    const texto = JSON.stringify(e.logs);
    expect(texto).toContain("m1");
    expect(texto).toContain("otro.com");
    expect(texto).not.toContain("eve@otro.com");
    expect(texto).not.toContain("Factura 1");
    expect(texto).not.toContain("Authentication-Results");
  });
});
