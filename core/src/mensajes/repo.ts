import type { Causal, EntradaMaestro } from "../gate/evaluar-remitente.js";

export type EstadoMensaje = "pendiente" | "aceptado" | "rebotado" | "ignorado" | "error";

/** Estados finales: un mensaje en alguno de ellos NO se vuelve a procesar. `pendiente` sí (crash a mitad). */
export const ESTADOS_TERMINALES = ["aceptado", "rebotado", "ignorado", "error"] as const satisfies readonly EstadoMensaje[];

export const esTerminal = (e: EstadoMensaje): boolean => (ESTADOS_TERMINALES as readonly string[]).includes(e);

export const MAX_LARGO_ERROR = 500;
export const CHUNK_CONOCIDOS_REPO = 1000;

export type NuevoMensaje = {
  tenantId: string;
  gmailMessageId: string;
  threadId: string;
  remitente: string | null;
  asunto: string | null;
};

export type CambiosMensaje = {
  estado?: EstadoMensaje;
  causal?: Causal | null;
  motivoIgnorado?: string | null;
  /** `null` limpia la columna (necesario al revertir un envío fallido: si no, el cooldown se dispararía solo). */
  reboteEnviadoEn?: Date | null;
  error?: string | null;
  /** ok | parcial | sin_adjuntos | sin_comprobantes | extraccion_invalida | omitida. `null` limpia, `undefined` no toca. */
  extraccionResultado?: string | null;
  /** Solo contadores (jsonb). `null` limpia, `undefined` no toca. */
  extraccionResumen?: Record<string, unknown> | null;
  /** Vista previa de la respuesta que se enviaría o se envió. `null` limpia, `undefined` no toca. */
  respuestaPreview?: RespuestaPreview | null;
};

export type RespuestaPreview = {
  tipo: "rebote";
  destinatario: string;
  asunto: string;
  cuerpo: string;
  causal: string;
  dryRun: boolean;
  enviado: boolean;
};

export interface MensajesRepo {
  cargarMaestro(tenantId: string): Promise<EntradaMaestro[]>;
  /** Idempotente: si el gmailMessageId ya existe devuelve la fila existente (estado/intentos actuales). */
  registrarSiNuevo(m: NuevoMensaje): Promise<{ id: string; estado: EstadoMensaje; intentos: number }>;
  /** ids con estado TERMINAL. Es el callback `conocidos` de GmailPort.listarNuevos. */
  conocidos(tenantId: string, ids: string[]): Promise<Set<string>>;
  ultimoReboteA(tenantId: string, remitente: string): Promise<Date | null>;
  /** También setea actualizado_en. Lanza si no actualizó ninguna fila (id inexistente o de otro tenant). */
  marcar(tenantId: string, id: string, cambios: CambiosMensaje): Promise<void>;
  /** Atómico: devuelve el conteo nuevo y guarda el error (truncado). Lanza si la fila no existe en ese tenant. */
  incrementarIntentos(tenantId: string, id: string, error: string): Promise<number>;
  leerCursor(tenantId: string): Promise<Date | null>;
  /** Monótono: nunca mueve el cursor hacia atrás. */
  guardarCursor(tenantId: string, fecha: Date): Promise<void>;
  /** Lanza un error claro si el tenant no existe (seed sin correr). */
  resolverTenantId(slug: string): Promise<string>;
}

export const errorTenantInexistente = (slug: string) =>
  new Error(`Tenant '${slug}' no existe: ¿corriste el seed (npm run seed)?`);
export const errorOtroTenant = (gmailMessageId: string) =>
  new Error(`gmailMessageId '${gmailMessageId}' ya está registrado en otro tenant`);

/** Clave de cooldown: minúsculas y sin `+tag` en la parte local. Lo guardado en `remitente` no se toca. */
export function claveCooldown(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 0) return e;
  return `${e.slice(0, at).split("+")[0]}${e.slice(at)}`;
}
