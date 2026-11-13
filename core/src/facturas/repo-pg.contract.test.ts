import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { afterAll, beforeAll, describe } from "vitest";
import { contratoFacturasRepo, type EscenarioFacturas } from "./repo-contrato.js";
import { crearFacturasRepoDrizzle } from "./repo-drizzle.js";

/**
 * Corre el MISMO contrato que la implementación en memoria, pero contra un Postgres real.
 * Solo si TEST_DATABASE_URL está definida (una base descartable: se le aplican las migraciones del repo).
 * Cada escenario crea sus propios tenants/empresas/mensajes con uuids nuevos y al final se borran SOLO esas filas.
 */
const URL_DB = process.env.TEST_DATABASE_URL;

describe.skipIf(!URL_DB)("FacturasRepo sobre Postgres real (TEST_DATABASE_URL)", () => {
  // Para un socket unix: postgres://usuario@localhost/base?host=/ruta/al/dir (postgres-js no respeta ese ?host= por sí solo).
  const url = new URL(URL_DB ?? "postgresql://sin-uso");
  const socket = url.searchParams.get("host");
  url.searchParams.delete("host");
  const client = postgres(url.toString(), { max: 10, onnotice: () => {}, ...(socket ? { host: socket } : {}) });
  const db = drizzle(client);
  const tenantsCreados: string[] = [];

  beforeAll(async () => {
    await migrate(db, { migrationsFolder: join(import.meta.dirname, "../../drizzle") });
  });

  afterAll(async () => {
    if (tenantsCreados.length > 0) {
      const ids = sql.join(tenantsCreados.map((t) => sql`${t}::uuid`), sql`, `);
      await db.execute(sql`delete from controles where factura_id in (select id from facturas where tenant_id in (${ids}))`);
      await db.execute(sql`delete from facturas where tenant_id in (${ids})`);
      await db.execute(sql`delete from mensajes_entrantes where tenant_id in (${ids})`);
      await db.execute(sql`delete from empresas where tenant_id in (${ids})`);
      await db.execute(sql`delete from tenants where id in (${ids})`);
    }
    await client.end();
  });

  async function crearTenant(): Promise<string> {
    const id = randomUUID();
    tenantsCreados.push(id);
    await db.execute(sql`insert into tenants (id, nombre, slug) values (${id}, 'test facturas', ${`test-${id}`})`);
    return id;
  }

  async function crearMensaje(tenantId: string): Promise<string> {
    const id = randomUUID();
    await db.execute(sql`insert into mensajes_entrantes (id, tenant_id, gmail_message_id) values (${id}, ${tenantId}, ${`g-${id}`})`);
    return id;
  }

  contratoFacturasRepo("postgres real", async (): Promise<EscenarioFacturas> => {
    const tenantA = await crearTenant();
    const tenantB = await crearTenant();
    // Dos sentencias separadas: creado_en distinto => el orden de cargarEmpresas es el de inserción.
    await db.execute(sql`insert into empresas (tenant_id, nombre, slug, cuit) values (${tenantA}, 'E1', 'e1', '30500010912')`);
    await db.execute(sql`insert into empresas (tenant_id, nombre, slug, cuit) values (${tenantA}, 'E2', 'e2', null)`);
    return {
      repo: crearFacturasRepoDrizzle(db),
      tenantA,
      tenantB,
      mensajeA1: await crearMensaje(tenantA),
      mensajeA2: await crearMensaje(tenantA),
      mensajeB1: await crearMensaje(tenantB),
      controlesDe: async (facturaId) => {
        const rs = await db.execute(sql`select nombre, resultado, detalle from controles where factura_id = ${facturaId}`);
        return Array.from(rs).map((r) => ({
          nombre: String(r.nombre),
          resultado: r.resultado as "ok" | "fail" | "warn",
          detalle: String(r.detalle),
        }));
      },
    };
  });
});
