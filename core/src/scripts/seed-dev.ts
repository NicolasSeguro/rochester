/**
 * Carga idempotente del tenant y las 5 empresas. Se puede correr N veces.
 * Uso: npm run seed   (lee core/.env)
 */
import { eq } from "drizzle-orm";
import { cargarConfig } from "../config.js";
import { EMPRESAS } from "../config/empresas.js";
import { crearDb } from "../db/index.js";
import { empresas, tenants } from "../db/schema.js";
import { nombreDeTenant } from "./nombre-tenant.js";

try {
  process.loadEnvFile(".env");
} catch {
  // sin .env: puede que las variables ya estén en el entorno
}

const config = cargarConfig(process.env);
const { db, cerrar } = crearDb(config.databaseUrl);

try {
  // El nombre solo se setea al insertar; un tenant existente no se renombra.
  await db
    .insert(tenants)
    .values({ nombre: nombreDeTenant(config.tenantSlug), slug: config.tenantSlug })
    .onConflictDoNothing({ target: tenants.slug });

  const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, config.tenantSlug));
  if (!tenant) throw new Error(`No se pudo resolver el tenant "${config.tenantSlug}"`);

  for (const e of EMPRESAS) {
    await db
      .insert(empresas)
      .values({
        tenantId: tenant.id,
        slug: e.slug,
        nombre: e.nombre,
        cuit: e.cuit,
        activo: e.activaEnFacturas,
      })
      .onConflictDoUpdate({
        target: [empresas.tenantId, empresas.slug],
        // El CUIT NO se pisa (puede haberse cargado a mano cuando lo pase el cliente).
        set: { nombre: e.nombre, activo: e.activaEnFacturas },
      });
  }

  const activas = EMPRESAS.filter((e) => e.activaEnFacturas).map((e) => e.slug);
  console.log(`Seed OK -> tenant "${tenant.slug}" (${tenant.id}) con ${EMPRESAS.length} empresas`);
  console.log(`Facturas activas en esta etapa: ${activas.join(", ")}. CUIT de empresas sigue pendiente.`);
} finally {
  await cerrar();
}
