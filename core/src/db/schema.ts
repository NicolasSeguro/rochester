import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

// ─── Enums ───────────────────────────────────────────────────────────────────

export const canalEnum = pgEnum("canal", ["email", "whatsapp"]);

export const estadoFacturaEnum = pgEnum("estado_factura", [
  "autorizada",
  "en_espera",
  "rechazada",
]);

export const resultadoControlEnum = pgEnum("resultado_control", [
  "ok",
  "fail",
  "warn",
]);

// Estado de un mensaje entrante frente al Gate 0.
export const estadoMensajeEnum = pgEnum("estado_mensaje", [
  "pendiente",
  "aceptado",
  "rebotado",
  "ignorado",
  "error",
]);

export const causalGateEnum = pgEnum("causal_gate", [
  "remitente_no_autorizado",
  "remitente_inactivo",
  "remitente_no_verificado",
]);

// ─── Tenants ─────────────────────────────────────────────────────────────────

export const tenants = pgTable("tenants", {
  id: uuid("id").primaryKey().defaultRandom(),
  nombre: text("nombre").notNull(),
  slug: text("slug").notNull().unique(),
  activo: boolean("activo").notNull().default(true),
  creadoEn: timestamp("creado_en").notNull().defaultNow(),
});

// ─── Empresas (razones sociales) ─────────────────────────────────────────────

export const empresas = pgTable(
  "empresas",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    nombre: text("nombre").notNull(),
    slug: text("slug").notNull(),       // classic | calafate | bariloche | lobos | concept
    cuit: text("cuit"),                 // pendiente de Rochester
    activo: boolean("activo").notNull().default(true),
    creadoEn: timestamp("creado_en").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("empresas_tenant_slug_uq").on(t.tenantId, t.slug)],
);

// ─── Autorizaciones (Gate 0) ──────────────────────────────────────────────────
// Quién puede enviar facturas. Si no está acá → rebote automático.

export const autorizaciones = pgTable(
  "autorizaciones",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    nombre: text("nombre").notNull(),
    email: text("email"),
    whatsapp: text("whatsapp"),
    rubro: text("rubro"),
    cc: text("cc"),                     // centro de costo sugerido
    topePorFactura: numeric("tope_por_factura", { precision: 14, scale: 2 }),
    topeMensual: numeric("tope_mensual", { precision: 14, scale: 2 }),
    activo: boolean("activo").notNull().default(true),
    creadoEn: timestamp("creado_en").notNull().defaultNow(),
  },
  (t) => [
    // Un mismo remitente no puede estar dos veces en el maestro del tenant.
    // Los NULL (autorizaciones solo por WhatsApp) no chocan entre sí en Postgres.
    uniqueIndex("autorizaciones_tenant_email_uq").on(t.tenantId, sql`lower(${t.email})`),
  ],
);

// ─── Mensajes entrantes (Gate 0) ──────────────────────────────────────────────
// Un registro por mail recibido. gmail_message_id UNIQUE es la clave de
// idempotencia: reprocesar el mismo mail nunca duplica el rebote.

export const mensajesEntrantes = pgTable(
  "mensajes_entrantes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    canal: canalEnum("canal").notNull().default("email"),
    gmailMessageId: text("gmail_message_id").notNull(),
    gmailThreadId: text("gmail_thread_id"),
    remitente: text("remitente"),            // mail normalizado, null si el From era ilegible
    asunto: text("asunto"),
    estado: estadoMensajeEnum("estado").notNull().default("pendiente"),
    causal: causalGateEnum("causal"),
    // Motivos en uso: propia_casilla, auto_submitted, precedence, remitente_sistema, lista_distribucion,
    // return_path_nulo, destinatario_automatico, cooldown_rebote, dry_run, mensaje_no_disponible. (Texto libre: sin migración.)
    motivoIgnorado: text("motivo_ignorado"),
    reboteEnviadoEn: timestamp("rebote_enviado_en"),
    intentos: integer("intentos").notNull().default(0),
    error: text("error"),
    // Resultado de la extracción de facturas (solo si EXTRACCION_ENABLED): ok, parcial, sin_adjuntos, sin_comprobantes,
    // extraccion_invalida, omitida. NULL = la extracción no corrió (apagada o mensaje no aceptado). Texto libre: sin migración.
    extraccionResultado: text("extraccion_resultado"),
    // Solo contadores (adjuntos, elegidos, comprobantes, tokens...). Nunca nombres de archivo ni datos extraídos.
    extraccionResumen: jsonb("extraccion_resumen"),
    // Vista previa de la respuesta/rebote: destinatario, asunto, cuerpo, tipo, dryRun, enviado.
    // En BOUNCE_DRY_RUN se guarda con enviado=false. Nunca incluye el mail original.
    respuestaPreview: jsonb("respuesta_preview"),
    creadoEn: timestamp("creado_en").notNull().defaultNow(),
    actualizadoEn: timestamp("actualizado_en").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("mensajes_entrantes_gmail_message_id_uq").on(t.gmailMessageId),
    // Cooldown de rebotes: "¿ya le rebotamos a este remitente hace poco?" La consulta (mensajes/sql.ts, sqlUltimoRebote)
    // compara por clave normalizada (minúsculas, sin +tag), así que el índice es sobre ESA MISMA expresión: si el texto
    // difiere, el planner no lo usa (lo verifica src/db/indice-cooldown.test.ts).
    index("mensajes_entrantes_cooldown_expr_idx").on(
      t.tenantId,
      sql`regexp_replace(lower(${t.remitente}), '\\+[^@]*@', '@')`,
      t.reboteEnviadoEn,
    ),
  ],
);

// ─── Sync state ───────────────────────────────────────────────────────────────
// Cursor de cada fuente de ingesta (hoy solo Gmail: historyId).

export const syncState = pgTable(
  "sync_state",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    fuente: text("fuente").notNull(),        // "gmail"
    historyId: text("history_id"),
    ultimoPollOkEn: timestamp("ultimo_poll_ok_en"),
    actualizadoEn: timestamp("actualizado_en").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.tenantId, t.fuente] })],
);

// ─── Proveedores ──────────────────────────────────────────────────────────────
// Padrón autorizado por empresa. Hoy se carga desde la planilla CQR; en Fase 2
// se cruza con el espejo MySQL. `cuit` puede ser null (hay proveedores sin CUIT
// en la planilla): no se inventa y el match posterior queda marcado.

export const proveedores = pgTable(
  "proveedores",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    empresaId: uuid("empresa_id")
      .notNull()
      .references(() => empresas.id),
    codigo: integer("codigo"),
    cuit: text("cuit"),
    nombre: text("nombre").notNull(),
    emailAutorizacion: text("email_autorizacion"),
    emailPago: text("email_pago"),
    cbu: text("cbu"),
    imputacion: text("imputacion"),
    cc: text("cc"),
    topePorFactura: numeric("tope_por_factura", { precision: 14, scale: 2 }),
    topeMensual: numeric("tope_mensual", { precision: 14, scale: 2 }),
    activo: boolean("activo").notNull().default(true),
    creadoEn: timestamp("creado_en").notNull().defaultNow(),
    actualizadoEn: timestamp("actualizado_en").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("proveedores_tenant_empresa_cuit_uq")
      .on(t.tenantId, t.empresaId, t.cuit)
      .where(sql`${t.cuit} is not null`),
    uniqueIndex("proveedores_tenant_empresa_codigo_nombre_uq").on(
      t.tenantId,
      t.empresaId,
      t.codigo,
      sql`lower(${t.nombre})`,
    ),
    index("proveedores_tenant_cuit_idx").on(t.tenantId, t.cuit).where(sql`${t.cuit} is not null`),
  ],
);

// Remitentes habilitados para UN proveedor (cuentas internas marcadas en la
// planilla + email directo del proveedor cuando está informado).
export const proveedorRemitentes = pgTable(
  "proveedor_remitentes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    empresaId: uuid("empresa_id")
      .notNull()
      .references(() => empresas.id),
    proveedorId: uuid("proveedor_id")
      .notNull()
      .references(() => proveedores.id),
    email: text("email").notNull(),
    origen: text("origen").notNull(), // interno | proveedor
    creadoEn: timestamp("creado_en").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("proveedor_remitentes_proveedor_email_uq").on(t.proveedorId, sql`lower(${t.email})`),
    index("proveedor_remitentes_tenant_email_idx").on(t.tenantId, sql`lower(${t.email})`),
  ],
);

// ─── Facturas ─────────────────────────────────────────────────────────────────

export const facturas = pgTable(
  "facturas",
  {
  id: uuid("id").primaryKey().defaultRandom(),
  tenantId: uuid("tenant_id")
    .notNull()
    .references(() => tenants.id),
  empresaId: uuid("empresa_id").references(() => empresas.id),
  proveedorId: uuid("proveedor_id").references(() => proveedores.id),

  // Origen
  canal: canalEnum("canal").notNull(),
  remitente: text("remitente").notNull(),   // email o número
  // Mensaje del que salió la factura (null para cargas que no vienen de un mensaje).
  mensajeId: uuid("mensaje_id").references(() => mensajesEntrantes.id),

  // Clave de idempotencia (claveDedup de extraccion/verificar.ts). Null si el comprobante vino incompleto:
  // sin clave no se puede deduplicar y el índice parcial no la restringe.
  claveDedup: text("clave_dedup"),
  moneda: text("moneda"),                    // código de la extracción (ARS, USD, ...)

  // Datos del comprobante
  tipo: text("tipo"),                        // FC A, FC B, etc.
  puntaVenta: integer("punta_venta"),
  numero: integer("numero"),
  cae: text("cae"),
  fechaEmision: timestamp("fecha_emision"),
  fechaVencimiento: timestamp("fecha_vencimiento"),

  // Montos. Ver el encabezado de extraccion/decidir-factura.ts: están REDONDEADOS a 2 decimales (el control `sumas`
  // corre sobre los números crudos), solo se guardan neto/iva/total (no_gravado, exento y otros_tributos están en
  // raw_json: no recalcular controles desde estas columnas), son por `moneda` sin conversión, y las notas de
  // crédito conservan el signo extraído (interpretar por `tipo`).
  neto:numeric("neto", { precision: 14, scale: 2 }),
  iva: numeric("iva", { precision: 14, scale: 2 }),
  total: numeric("total", { precision: 14, scale: 2 }),

  // Resultado
  estado: estadoFacturaEnum("estado").notNull().default("en_espera"),
  causal: text("causal"),

  // Archivo original
  archivoR2Key: text("archivo_r2_key"),

  // Lo que extrajo la IA (JSON crudo)
  rawJson: text("raw_json"),

  // ID en CQR una vez cargada (Fase 3)
  cqrId: text("cqr_id"),

  creadoEn: timestamp("creado_en").notNull().defaultNow(),
  actualizadoEn: timestamp("actualizado_en").notNull().defaultNow(),
  },
  (t) => [
    // Dedup por tenant. Parcial: las facturas sin clave (incompletas) no chocan entre sí.
    // El CAE NO es único a propósito: un dígito mal leído descartaría una factura legítima como duplicada.
    uniqueIndex("facturas_tenant_clave_dedup_uq").on(t.tenantId, t.claveDedup).where(sql`${t.claveDedup} is not null`),
    // Búsqueda del control cae_repetido.
    index("facturas_tenant_cae_idx").on(t.tenantId, t.cae).where(sql`${t.cae} is not null`),
    index("facturas_mensaje_id_idx").on(t.mensajeId),
  ],
);

// ─── Controles ────────────────────────────────────────────────────────────────
// Resultado de cada control para una factura. Arma el checklist del panel.

export const controles = pgTable(
  "controles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    facturaId: uuid("factura_id")
      .notNull()
      .references(() => facturas.id),
    nombre: text("nombre").notNull(),          // ej: "sumas", "empresa_por_cuit" (ver extraccion/decidir-factura.ts)
    resultado: resultadoControlEnum("resultado").notNull(),
    detalle: text("detalle"),
    creadoEn: timestamp("creado_en").notNull().defaultNow(),
  },
  // Un control se guarda una sola vez por factura.
  (t) => [uniqueIndex("controles_factura_nombre_uq").on(t.facturaId, t.nombre)],
);
