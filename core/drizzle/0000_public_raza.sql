CREATE TYPE "public"."canal" AS ENUM('email', 'whatsapp');--> statement-breakpoint
CREATE TYPE "public"."causal_gate" AS ENUM('remitente_no_autorizado', 'remitente_inactivo', 'remitente_no_verificado');--> statement-breakpoint
CREATE TYPE "public"."estado_factura" AS ENUM('autorizada', 'en_espera', 'rechazada');--> statement-breakpoint
CREATE TYPE "public"."estado_mensaje" AS ENUM('pendiente', 'aceptado', 'rebotado', 'ignorado', 'error');--> statement-breakpoint
CREATE TYPE "public"."resultado_control" AS ENUM('ok', 'fail', 'warn');--> statement-breakpoint
CREATE TABLE "autorizaciones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nombre" text NOT NULL,
	"email" text,
	"whatsapp" text,
	"rubro" text,
	"cc" text,
	"tope_por_factura" numeric(14, 2),
	"tope_mensual" numeric(14, 2),
	"activo" boolean DEFAULT true NOT NULL,
	"creado_en" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "controles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"factura_id" uuid NOT NULL,
	"nombre" text NOT NULL,
	"resultado" "resultado_control" NOT NULL,
	"detalle" text,
	"creado_en" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "empresas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"nombre" text NOT NULL,
	"slug" text NOT NULL,
	"cuit" text,
	"activo" boolean DEFAULT true NOT NULL,
	"creado_en" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "facturas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"empresa_id" uuid,
	"proveedor_id" uuid,
	"canal" "canal" NOT NULL,
	"remitente" text NOT NULL,
	"tipo" text,
	"punta_venta" integer,
	"numero" integer,
	"cae" text,
	"fecha_emision" timestamp,
	"fecha_vencimiento" timestamp,
	"neto" numeric(14, 2),
	"iva" numeric(14, 2),
	"total" numeric(14, 2),
	"estado" "estado_factura" DEFAULT 'en_espera' NOT NULL,
	"causal" text,
	"archivo_r2_key" text,
	"raw_json" text,
	"cqr_id" text,
	"creado_en" timestamp DEFAULT now() NOT NULL,
	"actualizado_en" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mensajes_entrantes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"canal" "canal" DEFAULT 'email' NOT NULL,
	"gmail_message_id" text NOT NULL,
	"gmail_thread_id" text,
	"remitente" text,
	"asunto" text,
	"estado" "estado_mensaje" DEFAULT 'pendiente' NOT NULL,
	"causal" "causal_gate",
	"motivo_ignorado" text,
	"rebote_enviado_en" timestamp,
	"intentos" integer DEFAULT 0 NOT NULL,
	"error" text,
	"creado_en" timestamp DEFAULT now() NOT NULL,
	"actualizado_en" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "proveedores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"cuit" text NOT NULL,
	"nombre" text NOT NULL,
	"email_autorizacion" text,
	"email_pago" text,
	"cbu" text,
	"imputacion" text,
	"cc" text,
	"tope_por_factura" numeric(14, 2),
	"tope_mensual" numeric(14, 2),
	"activo" boolean DEFAULT true NOT NULL,
	"creado_en" timestamp DEFAULT now() NOT NULL,
	"actualizado_en" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "sync_state" (
	"tenant_id" uuid NOT NULL,
	"fuente" text NOT NULL,
	"history_id" text,
	"ultimo_poll_ok_en" timestamp,
	"actualizado_en" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "sync_state_tenant_id_fuente_pk" PRIMARY KEY("tenant_id","fuente")
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nombre" text NOT NULL,
	"slug" text NOT NULL,
	"activo" boolean DEFAULT true NOT NULL,
	"creado_en" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "tenants_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "autorizaciones" ADD CONSTRAINT "autorizaciones_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "controles" ADD CONSTRAINT "controles_factura_id_facturas_id_fk" FOREIGN KEY ("factura_id") REFERENCES "public"."facturas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "empresas" ADD CONSTRAINT "empresas_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facturas" ADD CONSTRAINT "facturas_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facturas" ADD CONSTRAINT "facturas_empresa_id_empresas_id_fk" FOREIGN KEY ("empresa_id") REFERENCES "public"."empresas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "facturas" ADD CONSTRAINT "facturas_proveedor_id_proveedores_id_fk" FOREIGN KEY ("proveedor_id") REFERENCES "public"."proveedores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mensajes_entrantes" ADD CONSTRAINT "mensajes_entrantes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proveedores" ADD CONSTRAINT "proveedores_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sync_state" ADD CONSTRAINT "sync_state_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "autorizaciones_tenant_email_uq" ON "autorizaciones" USING btree ("tenant_id",lower("email"));--> statement-breakpoint
CREATE UNIQUE INDEX "mensajes_entrantes_gmail_message_id_uq" ON "mensajes_entrantes" USING btree ("gmail_message_id");--> statement-breakpoint
CREATE INDEX "mensajes_entrantes_cooldown_idx" ON "mensajes_entrantes" USING btree ("tenant_id","remitente","rebote_enviado_en");