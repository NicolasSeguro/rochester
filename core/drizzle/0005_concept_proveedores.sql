CREATE TABLE "proveedor_remitentes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"empresa_id" uuid NOT NULL,
	"proveedor_id" uuid NOT NULL,
	"email" text NOT NULL,
	"origen" text NOT NULL,
	"creado_en" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "proveedores" ALTER COLUMN "cuit" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "proveedores" ADD COLUMN "empresa_id" uuid NOT NULL;--> statement-breakpoint
ALTER TABLE "proveedores" ADD COLUMN "codigo" integer;--> statement-breakpoint
ALTER TABLE "proveedor_remitentes" ADD CONSTRAINT "proveedor_remitentes_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proveedor_remitentes" ADD CONSTRAINT "proveedor_remitentes_empresa_id_empresas_id_fk" FOREIGN KEY ("empresa_id") REFERENCES "public"."empresas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "proveedor_remitentes" ADD CONSTRAINT "proveedor_remitentes_proveedor_id_proveedores_id_fk" FOREIGN KEY ("proveedor_id") REFERENCES "public"."proveedores"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "proveedor_remitentes_proveedor_email_uq" ON "proveedor_remitentes" USING btree ("proveedor_id",lower("email"));--> statement-breakpoint
CREATE INDEX "proveedor_remitentes_tenant_email_idx" ON "proveedor_remitentes" USING btree ("tenant_id",lower("email"));--> statement-breakpoint
ALTER TABLE "proveedores" ADD CONSTRAINT "proveedores_empresa_id_empresas_id_fk" FOREIGN KEY ("empresa_id") REFERENCES "public"."empresas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "proveedores_tenant_empresa_cuit_uq" ON "proveedores" USING btree ("tenant_id","empresa_id","cuit") WHERE "proveedores"."cuit" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "proveedores_tenant_empresa_codigo_nombre_uq" ON "proveedores" USING btree ("tenant_id","empresa_id","codigo",lower("nombre"));--> statement-breakpoint
CREATE INDEX "proveedores_tenant_cuit_idx" ON "proveedores" USING btree ("tenant_id","cuit") WHERE "proveedores"."cuit" is not null;