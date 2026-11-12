/**
 * Importa el maestro de autorizaciones (Gate 0) desde un CSV.
 * Upsert por (tenant_id, lower(email)). Si hay errores de validación, NO escribe nada.
 * Uso: npm run import:autorizaciones -- ./autorizaciones.ejemplo.csv
 */
import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { cargarConfig } from "../config.js";
import { crearDb } from "../db/index.js";
import { autorizaciones, tenants } from "../db/schema.js";
import { parsearAutorizacionesCsv } from "./autorizaciones-csv.js";

try {
  process.loadEnvFile(".env");
} catch {
  // sin .env: puede que las variables ya estén en el entorno
}

const ruta = process.argv[2];
if (!ruta) {
  console.error("Uso: npm run import:autorizaciones -- <archivo.csv>");
  process.exit(1);
}

const { filas, errores } = parsearAutorizacionesCsv(readFileSync(ruta, "utf8"));
if (errores.length > 0) {
  for (const e of errores) console.error(`Línea ${e.linea}: ${e.mensaje}`);
  console.error(`CSV inválido (${errores.length} error/es). No se escribió nada.`);
  process.exit(1);
}

const config = cargarConfig(process.env);
const { db, cerrar } = crearDb(config.databaseUrl);

try {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, config.tenantSlug));
  if (!tenant) throw new Error(`Tenant "${config.tenantSlug}" no existe. Corré primero: npm run seed`);

  await db.transaction(async (tx) => {
    for (const f of filas) {
      const valores = {
        tenantId: tenant.id,
        nombre: f.nombre,
        email: f.email,
        whatsapp: f.whatsapp,
        rubro: f.rubro,
        cc: f.cc,
        topePorFactura: f.topePorFactura,
        topeMensual: f.topeMensual,
      };
      await tx
        .insert(autorizaciones)
        .values(valores)
        .onConflictDoUpdate({
          // Índice único funcional: autorizaciones_tenant_email_uq (tenant_id, lower(email))
          target: [autorizaciones.tenantId, sql`lower(${autorizaciones.email})`],
          set: {
            nombre: f.nombre,
            whatsapp: f.whatsapp,
            rubro: f.rubro,
            cc: f.cc,
            topePorFactura: f.topePorFactura,
            topeMensual: f.topeMensual,
          },
        });
    }
  });

  console.log(`Import OK -> ${filas.length} autorización(es) en tenant "${tenant.slug}"`);
} finally {
  await cerrar();
}
