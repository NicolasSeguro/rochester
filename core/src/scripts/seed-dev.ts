/**
 * Carga idempotente del tenant y las 5 empresas. Se puede correr N veces.
 * Uso: npm run seed   (lee core/.env)
 */
import { and, eq } from "drizzle-orm";
import { cargarConfig } from "../config.js";
import { EMPRESAS } from "../config/empresas.js";
import { crearDb } from "../db/index.js";
import { empresas, tenants } from "../db/schema.js";

try {
  process.loadEnvFile(".env");
} catch {
  // sin .env: puede que las variables ya estén en el entorno
}

const config = cargarConfig(process.env);
const { db, cerrar } = crearDb(config.databaseUrl);

try {
  await db
    .insert(tenants)
    .values({ nombre: "Rochester", slug: config.tenantSlug })
    .onConflictDoNothing({ target: tenants.slug });

  const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, config.tenantSlug));
  if (!tenant) throw new Error(`No se pudo resolver el tenant "${config.tenantSlug}"`);

  for (const e of EMPRESAS) {
    const [existente] = await db
      .select({ id: empresas.id })
      .from(empresas)
      .where(and(eq(empresas.tenantId, tenant.id), eq(empresas.slug, e.slug)));

    if (existente) {
      // El CUIT NO se pisa: puede haberse cargado a mano cuando lo pase el cliente.
      await db.update(empresas).set({ nombre: e.nombre }).where(eq(empresas.id, existente.id));
    } else {
      await db.insert(empresas).values({ tenantId: tenant.id, slug: e.slug, nombre: e.nombre, cuit: e.cuit });
    }
  }

  console.log(`Seed OK -> tenant "${tenant.slug}" (${tenant.id}) con ${EMPRESAS.length} empresas`);
} finally {
  await cerrar();
}
