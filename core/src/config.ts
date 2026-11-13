import { z } from "zod";

const esquema = z.object({
  DATABASE_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3001),
  TENANT_SLUG: z.string().min(1).default("rochester"),

  GMAIL_POLLING_ENABLED: z.enum(["true", "false"]).default("false"),
  POLL_INTERVAL_MS: z.coerce.number().int().min(10_000).default(60_000),
  BOUNCE_COOLDOWN_HOURS: z.coerce.number().positive().default(24),
  /** Default "true": decide y registra pero NO envía rebotes. Solo "false" (exacto) activa el envío real. */
  BOUNCE_DRY_RUN: z.enum(["true", "false"]).default("true"),
  POLL_BATCH_SIZE: z.coerce.number().int().min(1).max(500).default(50),

  GMAIL_CLIENT_ID: z.string().min(1).optional(),
  GMAIL_CLIENT_SECRET: z.string().min(1).optional(),
  GMAIL_REFRESH_TOKEN: z.string().min(1).optional(),
  GMAIL_USER: z.string().email().optional(),
  GMAIL_AUTHSERV_ID: z.string().min(1).default("mx.google.com"),

  /** Default "false": el mail aceptado no se extrae y la demo corre sin clave de Anthropic. */
  EXTRACCION_ENABLED: z.enum(["true", "false"]).default("false"),
  ANTHROPIC_API_KEY: z.string().min(1).optional(),
  ANTHROPIC_MODEL: z.string().min(1).default("claude-sonnet-5-5"),
  EXTRACCION_MAX_ADJUNTOS: z.coerce.number().int().min(1).max(20).default(10),
  EXTRACCION_MAX_BYTES: z.coerce.number().int().min(10_240).max(24_000_000).default(10_485_760),
});

export type Config = {
  databaseUrl: string;
  port: number;
  tenantSlug: string;
  pollIntervalMs: number;
  bounceCooldownHours: number;
  /** true = no se envía ningún rebote (solo se registra la decisión). */
  bounceDryRun: boolean;
  pollBatchSize: number;
  /** null cuando el polling está apagado: no se exigen credenciales. */
  gmail: null | {
    clientId: string;
    clientSecret: string;
    refreshToken: string;
    user: string;
    authservId: string;
  };
  /** null cuando la extracción está apagada: no se exige API key. `apiKey` es secreta: nunca se loguea. */
  extraccion: null | {
    apiKey: string;
    modelo: string;
    maxAdjuntos: number;
    maxBytes: number;
  };
};

/** Con extracción, un mail puede tardar minutos (hasta 10 adjuntos en secuencia): lote chico para no pasar el presupuesto de 15 min del ciclo. `hayMas` encadena el siguiente ciclo sin esperar. */
export const MAX_LOTE_CON_EXTRACCION = 10;

export const tamanoLoteEfectivo = (pollBatchSize: number, extraccionActiva: boolean): number =>
  extraccionActiva ? Math.min(pollBatchSize, MAX_LOTE_CON_EXTRACCION) : pollBatchSize;

const CAMPOS_GMAIL = ["GMAIL_CLIENT_ID", "GMAIL_CLIENT_SECRET", "GMAIL_REFRESH_TOKEN", "GMAIL_USER"] as const;

/**
 * Valida el entorno y falla al arrancar con un mensaje claro, en vez de romper
 * a las 3 AM cuando el poller intente autenticar con undefined.
 * Pura: recibe el env como parámetro para poder testearla.
 */
export function cargarConfig(env: Record<string, string | undefined>): Config {
  // Un valor en blanco (`KEY=` en el .env llega como "") equivale a no definido: aplican los defaults y los
  // opcionales quedan undefined. Los valores reales no se recortan.
  const limpio: Record<string, string> = {};
  for (const [k, v] of Object.entries(env)) if (v !== undefined && v.trim() !== "") limpio[k] = v;
  const parsed = esquema.safeParse(limpio);
  if (!parsed.success) {
    const detalle = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Configuración inválida -> ${detalle}`);
  }
  const e = parsed.data;

  let gmail: Config["gmail"] = null;
  if (e.GMAIL_POLLING_ENABLED === "true") {
    const faltantes = CAMPOS_GMAIL.filter((k) => !e[k]);
    if (faltantes.length > 0) {
      throw new Error(`Configuración inválida -> con GMAIL_POLLING_ENABLED=true faltan: ${faltantes.join(", ")}`);
    }
    gmail = {
      clientId: e.GMAIL_CLIENT_ID!,
      clientSecret: e.GMAIL_CLIENT_SECRET!,
      refreshToken: e.GMAIL_REFRESH_TOKEN!,
      user: e.GMAIL_USER!,
      authservId: e.GMAIL_AUTHSERV_ID,
    };
  }

  let extraccion: Config["extraccion"] = null;
  if (e.EXTRACCION_ENABLED === "true") {
    if (!e.ANTHROPIC_API_KEY) {
      throw new Error("Configuración inválida -> con EXTRACCION_ENABLED=true falta: ANTHROPIC_API_KEY");
    }
    extraccion = {
      apiKey: e.ANTHROPIC_API_KEY,
      modelo: e.ANTHROPIC_MODEL,
      maxAdjuntos: e.EXTRACCION_MAX_ADJUNTOS,
      maxBytes: e.EXTRACCION_MAX_BYTES,
    };
  }

  return {
    databaseUrl: e.DATABASE_URL,
    port: e.PORT,
    tenantSlug: e.TENANT_SLUG,
    pollIntervalMs: e.POLL_INTERVAL_MS,
    bounceCooldownHours: e.BOUNCE_COOLDOWN_HOURS,
    bounceDryRun: e.BOUNCE_DRY_RUN === "true",
    pollBatchSize: e.POLL_BATCH_SIZE,
    gmail,
    extraccion,
  };
}
