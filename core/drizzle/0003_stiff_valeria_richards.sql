ALTER TABLE "facturas" ADD COLUMN "mensaje_id" uuid;--> statement-breakpoint
ALTER TABLE "facturas" ADD COLUMN "clave_dedup" text;--> statement-breakpoint
ALTER TABLE "facturas" ADD COLUMN "moneda" text;--> statement-breakpoint
ALTER TABLE "facturas" ADD CONSTRAINT "facturas_mensaje_id_mensajes_entrantes_id_fk" FOREIGN KEY ("mensaje_id") REFERENCES "public"."mensajes_entrantes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "controles_factura_nombre_uq" ON "controles" USING btree ("factura_id","nombre");--> statement-breakpoint
CREATE UNIQUE INDEX "facturas_tenant_clave_dedup_uq" ON "facturas" USING btree ("tenant_id","clave_dedup") WHERE "facturas"."clave_dedup" is not null;--> statement-breakpoint
CREATE INDEX "facturas_tenant_cae_idx" ON "facturas" USING btree ("tenant_id","cae") WHERE "facturas"."cae" is not null;--> statement-breakpoint
CREATE INDEX "facturas_mensaje_id_idx" ON "facturas" USING btree ("mensaje_id");