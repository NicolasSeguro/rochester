import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { EstadoPoller } from "../poller/poller.js";
import { vistaPoller, type VistaPoller } from "./health.js";

/**
 * Panel de SOLO LECTURA para que el hotel vea qué hizo el Gate 0 (pensado para el modo test, BOUNCE_DRY_RUN=ON).
 * Apagado si no hay PANEL_LECTURA_TOKEN. Nunca expone cuerpos de mail, adjuntos, ids de Gmail ni textos de error.
 */

export type FacturaPanel = {
  tipo: string | null;
  total: string | null;
  moneda: string | null;
  estado: string;
  causal: string | null;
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

export function crearLectorPanel(client: ClienteSoloLectura): LeerPanel {
  return async (limite) => {
    const r = (await client.begin("read only", async (sql) => {
      const filas = await sql<Record<string, unknown>[]>`
        select m.creado_en, m.remitente, left(m.asunto, 200) as asunto, m.estado::text as estado, m.causal::text as causal,
               m.motivo_ignorado, m.rebote_enviado_en, m.extraccion_resultado,
               coalesce((select json_agg(json_build_object(
                   'tipo', f.tipo, 'total', f.total::text, 'moneda', f.moneda, 'estado', f.estado::text, 'causal', f.causal)
                   order by f.creado_en)
                 from facturas f where f.mensaje_id = m.id), '[]'::json) as facturas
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
      mensajes: r.filas.map((f) => ({
        recibidoEn: iso(f.creado_en),
        remitente: (f.remitente as string | null) ?? null,
        asunto: (f.asunto as string | null) ?? null,
        estado: String(f.estado),
        causal: (f.causal as string | null) ?? null,
        motivo: (f.motivo_ignorado as string | null) ?? null,
        seHabriaRebotado: f.motivo_ignorado === "dry_run",
        reboteEnviadoEn: iso(f.rebote_enviado_en),
        extraccionResultado: (f.extraccion_resultado as string | null) ?? null,
        facturas: Array.isArray(f.facturas) ? (f.facturas as FacturaPanel[]) : [],
      })),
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
