/**
 * Importa el maestro de autorizaciones (Gate 0) desde un CSV.
 * Upsert por (tenant_id, lower(email)). Si hay errores de validación, NO escribe nada.
 *
 * Reglas de re-importación:
 * - Celda vacía = CONSERVAR el valor guardado (whatsapp, rubro, cc, topes).
 * - nombre es obligatorio y siempre se sobrescribe.
 * - `activo` NUNCA se modifica desde el import.
 *
 * Uso: npm run import:autorizaciones -- ./autorizaciones.ejemplo.csv
 */
import { readFileSync } from "node:fs";
import { eq } from "drizzle-orm";
import { cargarConfig } from "../config.js";
import { crearDb } from "../db/index.js";
import { tenants } from "../db/schema.js";
import { parsearAutorizacionesCsv } from "./autorizaciones-csv.js";
import { construirUpsertAutorizacion } from "./autorizaciones-sql.js";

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
if (filas.length === 0) {
  console.error("El CSV no tiene filas de datos. No se escribió nada.");
  process.exit(1);
}

const config = cargarConfig(process.env);
const { db, cerrar } = crearDb(config.databaseUrl);

try {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, config.tenantSlug));
  if (!tenant) throw new Error(`Tenant "${config.tenantSlug}" no existe. Corré primero: npm run seed`);

  let nuevas = 0;
  let actualizadas = 0;
  await db.transaction(async (tx) => {
    for (const f of filas) {
      const resultado = (await tx.execute(construirUpsertAutorizacion(tenant.id, f))) as unknown as {
        insertada: boolean;
      }[];
      if (resultado[0]?.insertada) nuevas++;
      else actualizadas++;
    }
  });

  console.log(`Import OK -> ${nuevas} nuevas / ${actualizadas} actualizadas en tenant "${tenant.slug}"`);
  console.log("Celdas vacías conservan el valor guardado; 'activo' no se modifica.");
} finally {
  await cerrar();
}
