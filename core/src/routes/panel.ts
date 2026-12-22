import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { vistaPreviaRebote } from "../gmail/componer-rebote.js";
import type { Causal } from "../gate/evaluar-remitente.js";
import type { RespuestaPreview } from "../mensajes/repo.js";
import type { EstadoPoller } from "../poller/poller.js";
import { vistaPoller, type VistaPoller } from "./health.js";

/**
 * Panel de SOLO LECTURA para que el hotel vea qué hizo el Gate 0 y la extracción
 * (pensado para el modo test, BOUNCE_DRY_RUN=ON).
 * Apagado si no hay PANEL_LECTURA_TOKEN.
 * Expone datos extraídos por IA, checklist de controles y la vista previa de la
 * respuesta/rebote. Nunca expone el cuerpo del mail original, adjuntos, ids de
 * Gmail ni textos de error de la base.
 */

export type ControlPanel = {
  nombre: string;
  resultado: string;
  detalle: string | null;
};

export type FacturaPanel = {
  id: string | null;
  tipo: string | null;
  total: string | null;
  neto: string | null;
  iva: string | null;
  moneda: string | null;
  estado: string;
  causal: string | null;
  puntoVenta: number | null;
  numero: number | null;
  cae: string | null;
  fechaEmision: string | null;
  remitente: string | null;
  empresaNombre: string | null;
  proveedorNombre: string | null;
  proveedorCuit: string | null;
  rawJson: unknown;
  controles: ControlPanel[];
};

export type RespuestaPanel = {
  corresponde: boolean;
  enviada: boolean;
  dryRun: boolean;
  tipo: "rebote" | null;
  destinatario: string | null;
  asunto: string | null;
  cuerpo: string | null;
  causal: string | null;
  motivo: string;
};

export type MensajePanel = {
  recibidoEn: string | null;
  remitente: string | null;
  asunto: string | null;
  estado: string;
  causal: string | null;
  motivo: string | null;
  /** true si en modo real se le habría respondido (rebote) al remitente. */
  seHabriaRebotado: boolean;
  reboteEnviadoEn: string | null;
  extraccionResultado: string | null;
  respuesta: RespuestaPanel;
  facturas: FacturaPanel[];
};

export type LecturaPanel = {
  mensajes: MensajePanel[];
  conteos: Record<string, number>;
  total: number;
  sync: { fuente: string; ultimoPollOkEn: string | null }[];
};

export type LeerPanel = (limite: number) => Promise<LecturaPanel>;

export type OpcionesPanel = {
  token: string;
  leer: LeerPanel;
  estadoPoller?: () => EstadoPoller | null;
  modo: { bounceDryRun: boolean; extraccion: boolean; polling: boolean };
};

export const LIMITE_DEFECTO = 200;
export const LIMITE_MAX = 500;
const ASUNTO_MAX = 120;
const RAW_JSON_MAX = 20_000;

export function limiteDesde(valor: unknown): number {
  const n = Number.parseInt(String(valor ?? ""), 10);
  if (!Number.isFinite(n) || n <= 0) return LIMITE_DEFECTO;
  return Math.min(n, LIMITE_MAX);
}

export function recortarAsunto(asunto: string | null): string | null {
  if (asunto === null) return null;
  const limpio = asunto.replace(/\s+/g, " ").trim();
  return limpio.length > ASUNTO_MAX ? limpio.slice(0, ASUNTO_MAX - 1) + "…" : limpio;
}

export async function panelRoutes(app: FastifyInstance, opts: OpcionesPanel) {
  app.addHook("onRequest", async (req, reply) => {
    if (!tokenValido(req.headers.authorization, opts.token)) {
      return reply.code(401).send({ ok: false, error: "no_autorizado" });
    }
  });

  app.get("/panel/mensajes", async (req, reply) => {
    const q = (req.query ?? {}) as Record<string, unknown>;
    const limite = limiteDesde(q.limite);
    let lectura: LecturaPanel;
    try {
      lectura = await opts.leer(limite);
    } catch (e) {
      req.log.error({ evento: "panel_lectura_fallida", err: e instanceof Error ? e.message : String(e) }, "panel: fallo la lectura");
      return reply.code(503).send({ ok: false, error: "db_no_disponible" });
    }
    let poller: VistaPoller | null = null;
    try {
      const e = opts.estadoPoller?.();
      poller = e ? vistaPoller(e) : null;
    } catch {
      poller = null;
    }
    reply.header("Cache-Control", "private, no-store, max-age=0");
    return reply.send({
      ok: true,
      generadoEn: new Date().toISOString(),
      modo: opts.modo,
      poller,
      limite,
      ...lectura,
      mensajes: lectura.mensajes.map((m) => ({ ...m, asunto: recortarAsunto(m.asunto) })),
    });
  });
}

/** Lectura real: todo en una transacción READ ONLY y solo SELECT. */
type SqlTx = <T = Record<string, unknown>[]>(strings: TemplateStringsArray, ...values: unknown[]) => Promise<T>;
export type ClienteSoloLectura = { begin: (modo: string, fn: (sql: SqlTx) => Promise<unknown>) => Promise<unknown> };

/** Las columnas son timestamp sin zona guardadas en UTC; drizzle configura postgres.js para devolverlas como texto. */
export function iso(d: unknown): string | null {
  if (d == null) return null;
  if (d instanceof Date) return d.toISOString();
  const s = String(d).trim();
  const conZona = /([zZ]|[+-]\d{2}(:?\d{2})?)$/.test(s);
  const t = s.replace(" ", "T").replace(/([+-]\d{2})$/, "$1:00");
  const f = new Date(conZona ? t : t + "Z");
  return Number.isNaN(f.getTime()) ? null : f.toISOString();
}

const CAUSALES_REBOTE = new Set(["remitente_no_autorizado", "remitente_inactivo"]);

function previewGuardado(v: unknown): RespuestaPreview | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (o.tipo !== "rebote") return null;
  if (typeof o.destinatario !== "string" || typeof o.asunto !== "string" || typeof o.cuerpo !== "string") return null;
  return {
    tipo: "rebote",
    destinatario: o.destinatario,
    asunto: o.asunto,
    cuerpo: o.cuerpo,
    causal: typeof o.causal === "string" ? o.causal : "",
    dryRun: o.dryRun === true,
    enviado: o.enviado === true,
  };
}

function motivoSinRespuesta(estado: string, causal: string | null, motivo: string | null): string {
  if (estado === "aceptado") {
    return "El mail fue aceptado. Hoy el sistema no responde al proveedor por el resultado de la factura.";
  }
  if (estado === "pendiente") return "El mail todavía se está procesando: no hay respuesta para mostrar.";
  if (estado === "error") return "El procesamiento falló: no se responde al remitente.";
  if (causal === "remitente_no_verificado") {
    return "No se responde: el From no está verificado (evitar backscatter).";
  }
  if (motivo === "cooldown_rebote") return "No se responde: ya hubo un rebote reciente a este remitente (cooldown).";
  if (motivo === "destinatario_automatico") return "No se responde: el destinatario es una casilla automática.";
  if (motivo) return `No se responde (${motivo}).`;
  if (estado === "ignorado") return "No se responde a este mail.";
  return "No corresponde responder.";
}

/** Arma el bloque de respuesta a partir de lo persistido o, si falta, reconstruye el rebote. */
export function armarRespuestaPanel(fila: {
  estado: string;
  causal: string | null;
  motivo: string | null;
  remitente: string | null;
  asunto: string | null;
  reboteEnviadoEn: string | null;
  preview: unknown;
  bounceDryRun: boolean;
}): RespuestaPanel {
  const guardado = previewGuardado(fila.preview);
  const seHabria = fila.motivo === "dry_run" || fila.estado === "rebotado" || guardado !== null;
  if (guardado) {
    return {
      corresponde: true,
      enviada: guardado.enviado,
      dryRun: guardado.dryRun || (!guardado.enviado && fila.bounceDryRun),
      tipo: "rebote",
      destinatario: guardado.destinatario,
      asunto: guardado.asunto,
      cuerpo: guardado.cuerpo,
      causal: guardado.causal || fila.causal,
      motivo: guardado.enviado
        ? "Esta respuesta se envió al remitente."
        : "Respuesta que se enviaría (modo prueba / no enviada).",
    };
  }
  if (seHabria && fila.causal && CAUSALES_REBOTE.has(fila.causal) && fila.remitente) {
    try {
      const vista = vistaPreviaRebote({
        causal: fila.causal as Causal,
        from: fila.remitente,
        asunto: fila.asunto,
      });
      const enviada = fila.estado === "rebotado" && fila.reboteEnviadoEn !== null;
      return {
        corresponde: true,
        enviada,
        dryRun: !enviada,
        tipo: "rebote",
        destinatario: vista.destinatario,
        asunto: vista.asunto,
        cuerpo: vista.cuerpo,
        causal: fila.causal,
        motivo: enviada
          ? "Esta respuesta se envió al remitente."
          : "Respuesta que se enviaría (modo prueba / no enviada).",
      };
    } catch {
      // Si no se puede reconstruir, se informa igual que correspondía responder.
    }
  }
  if (fila.motivo === "dry_run" || fila.estado === "rebotado") {
    return {
      corresponde: true,
      enviada: fila.estado === "rebotado",
      dryRun: fila.motivo === "dry_run" || fila.bounceDryRun,
      tipo: "rebote",
      destinatario: fila.remitente,
      asunto: fila.asunto,
      cuerpo: null,
      causal: fila.causal,
      motivo:
        fila.motivo === "dry_run"
          ? "Respuesta que se enviaría (modo prueba / no enviada). El texto no quedó persistido en esta fila."
          : "Se registró un rebote, pero el texto no quedó persistido.",
    };
  }
  return {
    corresponde: false,
    enviada: false,
    dryRun: fila.bounceDryRun,
    tipo: null,
    destinatario: null,
    asunto: null,
    cuerpo: null,
    causal: fila.causal,
    motivo: motivoSinRespuesta(fila.estado, fila.causal, fila.motivo),
  };
}

function parseRawJson(v: unknown): unknown {
  if (v == null) return null;
  if (typeof v === "object") return v;
  const s = String(v);
  if (s.length > RAW_JSON_MAX) {
    try {
      return JSON.parse(s.slice(0, RAW_JSON_MAX));
    } catch {
      return { truncado: true };
    }
  }
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

function aFacturaPanel(f: Record<string, unknown>): FacturaPanel {
  const controles = Array.isArray(f.controles) ? (f.controles as Record<string, unknown>[]) : [];
  return {
    id: f.id == null ? null : String(f.id),
    tipo: (f.tipo as string | null) ?? null,
    total: f.total == null ? null : String(f.total),
    neto: f.neto == null ? null : String(f.neto),
    iva: f.iva == null ? null : String(f.iva),
    moneda: (f.moneda as string | null) ?? null,
    estado: String(f.estado ?? ""),
    causal: (f.causal as string | null) ?? null,
    puntoVenta: f.puntoVenta == null && f.punto_venta == null ? null : Number(f.puntoVenta ?? f.punto_venta),
    numero: f.numero == null ? null : Number(f.numero),
    cae: (f.cae as string | null) ?? null,
    fechaEmision: iso(f.fechaEmision ?? f.fecha_emision),
    remitente: (f.remitente as string | null) ?? null,
    empresaNombre: (f.empresaNombre as string | null) ?? null,
    proveedorNombre: (f.proveedorNombre as string | null) ?? null,
    proveedorCuit: (f.proveedorCuit as string | null) ?? null,
    rawJson: parseRawJson(f.rawJson ?? f.raw_json),
    controles: controles.map((c) => ({
      nombre: String(c.nombre ?? ""),
      resultado: String(c.resultado ?? ""),
      detalle: (c.detalle as string | null) ?? null,
    })),
  };
}

export function crearLectorPanel(client: ClienteSoloLectura, bounceDryRun = true): LeerPanel {
  return async (limite) => {
    const r = (await client.begin("read only", async (sql) => {
      const filas = await sql<Record<string, unknown>[]>`
        select m.creado_en, m.remitente, left(m.asunto, 200) as asunto, m.estado::text as estado, m.causal::text as causal,
               m.motivo_ignorado, m.rebote_enviado_en, m.extraccion_resultado, m.respuesta_preview,
               coalesce((select json_agg(json_build_object(
                   'id', f.id,
                   'tipo', f.tipo,
                   'total', f.total::text,
                   'neto', f.neto::text,
                   'iva', f.iva::text,
                   'moneda', f.moneda,
                   'estado', f.estado::text,
                   'causal', f.causal,
                   'puntoVenta', f.punta_venta,
                   'numero', f.numero,
                   'cae', f.cae,
                   'fechaEmision', f.fecha_emision,
                   'remitente', f.remitente,
                   'empresaNombre', e.nombre,
                   'proveedorNombre', p.nombre,
                   'proveedorCuit', p.cuit,
                   'rawJson', f.raw_json,
                   'controles', coalesce((
                     select json_agg(json_build_object(
                       'nombre', c.nombre, 'resultado', c.resultado::text, 'detalle', c.detalle)
                       order by c.nombre)
                     from controles c where c.factura_id = f.id), '[]'::json)
                 ) order by f.creado_en)
                 from facturas f
                 left join empresas e on e.id = f.empresa_id
                 left join proveedores p on p.id = f.proveedor_id
                 where f.mensaje_id = m.id), '[]'::json) as facturas
        from mensajes_entrantes m
        order by m.creado_en desc
        limit ${limite}`;
      const conteos = await sql<{ estado: string; n: number }[]>`
        select case when estado = 'ignorado' and motivo_ignorado = 'dry_run' then 'ignorado_dry_run' else estado::text end as estado,
               count(*)::int as n
        from mensajes_entrantes group by 1`;
      const sync = await sql<{ fuente: string; ultimo_poll_ok_en: unknown }[]>`
        select fuente, ultimo_poll_ok_en from sync_state order by fuente`;
      return { filas, conteos, sync };
    })) as {
      filas: Record<string, unknown>[];
      conteos: { estado: string; n: number }[];
      sync: { fuente: string; ultimo_poll_ok_en: unknown }[];
    };
    const conteos: Record<string, number> = {};
    let total = 0;
    for (const c of r.conteos) {
      conteos[c.estado] = Number(c.n);
      total += Number(c.n);
    }
    return {
      total,
      conteos,
      sync: r.sync.map((s) => ({ fuente: s.fuente, ultimoPollOkEn: iso(s.ultimo_poll_ok_en) })),
      mensajes: r.filas.map((f) => {
        const estado = String(f.estado);
        const causal = (f.causal as string | null) ?? null;
        const motivo = (f.motivo_ignorado as string | null) ?? null;
        const remitente = (f.remitente as string | null) ?? null;
        const asunto = (f.asunto as string | null) ?? null;
        const reboteEnviadoEn = iso(f.rebote_enviado_en);
        const respuesta = armarRespuestaPanel({
          estado,
          causal,
          motivo,
          remitente,
          asunto,
          reboteEnviadoEn,
          preview: f.respuesta_preview,
          bounceDryRun,
        });
        return {
          recibidoEn: iso(f.creado_en),
          remitente,
          asunto,
          estado,
          causal,
          motivo,
          seHabriaRebotado: motivo === "dry_run" || estado === "rebotado",
          reboteEnviadoEn,
          extraccionResultado: (f.extraccion_resultado as string | null) ?? null,
          respuesta,
          facturas: Array.isArray(f.facturas) ? (f.facturas as Record<string, unknown>[]).map(aFacturaPanel) : [],
        };
      }),
    };
  };
}

export async function montarPanel(
  app: FastifyInstance,
  env: Record<string, string | undefined>,
  deps: Omit<OpcionesPanel, "token">,
): Promise<{ habilitado: boolean }> {
  const token = env.PANEL_LECTURA_TOKEN?.trim();
  if (!token || token.length < 24) return { habilitado: false };
  await app.register(panelRoutes, { token, ...deps });
  return { habilitado: true };
}

function tokenValido(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const dado = header.slice("Bearer ".length).trim();
  if (!dado) return false;
  const a = createHash("sha256").update(dado).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}
