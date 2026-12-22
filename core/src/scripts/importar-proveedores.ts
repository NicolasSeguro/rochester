/**
 * Importa el padrón de proveedores autorizados de UNA empresa desde la planilla CQR
 * (xlsx, hoja Consolidado) o, para Concept, desde el JSON empaquetado.
 *
 * Uso:
 *   npm run import:proveedores -- --empresa concept
 *   npm run import:proveedores -- --empresa concept --xlsx ./tabla.xlsx
 *
 * Reutilizable: en febrero se corre igual con --empresa classic|calafate|bariloche.
 * No pisa `empresas.cuit`. No inventa CUIT de proveedor.
 */
import { eq } from "drizzle-orm";
import { cargarConfig } from "../config.js";
import { empresaPorSlug } from "../config/empresas.js";
import { crearDb } from "../db/index.js";
import { empresas, tenants } from "../db/schema.js";
import { leerHojaProveedores } from "../proveedores/leer-xlsx.js";
import { cargarPadronConceptDesdeJson } from "../proveedores/padron-concept.js";
import { parsearPlanillaProveedores, type ResultadoPlanilla } from "../proveedores/planilla.js";
import { persistirPadron } from "../proveedores/persistir.js";

try {
  process.loadEnvFile(".env");
} catch {
  // sin .env: puede que las variables ya estén en el entorno
}

function arg(nombre: string): string | undefined {
  const i = process.argv.indexOf(nombre);
  if (i < 0) return undefined;
  return process.argv[i + 1];
}

const empresaSlug = arg("--empresa") ?? "concept";
const xlsx = arg("--xlsx");
const empresa = empresaPorSlug(empresaSlug);
if (!empresa) {
  console.error(`Empresa desconocida: ${empresaSlug}`);
  process.exit(1);
}

let padron: ResultadoPlanilla;
if (xlsx) {
  const hoja = await leerHojaProveedores(xlsx);
  const r = parsearPlanillaProveedores({ empresaSlug, headers: hoja.headers, filas: hoja.filas });
  if (!r.ok) {
    for (const e of r.errores) console.error(`Fila ${e.fila}: ${e.mensaje}`);
    console.error(`Planilla inválida (${r.errores.length} error/es). No se escribió nada.`);
    process.exit(1);
  }
  padron = r.ok;
} else if (empresaSlug === "concept") {
  padron = cargarPadronConceptDesdeJson();
} else {
  console.error("Para empresas distintas de concept hay que pasar --xlsx <archivo>.");
  process.exit(1);
}

const config = cargarConfig(process.env);
const { db, cerrar } = crearDb(config.databaseUrl);

try {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.slug, config.tenantSlug));
  if (!tenant) throw new Error(`Tenant "${config.tenantSlug}" no existe. Corré primero: npm run seed`);
  const empresaDb = (await db.select().from(empresas).where(eq(empresas.tenantId, tenant.id))).find((e) => e.slug === empresaSlug);
  if (!empresaDb) throw new Error(`Empresa "${empresaSlug}" no existe. Corré primero: npm run seed`);

  const r = await persistirPadron(db, { tenantId: tenant.id, empresaId: empresaDb.id, padron });
  console.log(
    `Import OK -> ${empresa.nombre}: ${r.proveedoresNuevos} nuevos / ${r.proveedoresActualizados} actualizados; ` +
      `${padron.proveedores.length} proveedores; ${r.autorizacionesNuevas} autorizaciones nuevas / ${r.autorizacionesActualizadas} actualizadas.`,
  );
  console.log(`Cuentas internas Gate 0: ${padron.emailsInternos.join(", ")}`);
  if (empresaDb.cuit === null) {
    console.log(
      `AVISO: empresas.cuit de ${empresa.nombre} sigue vacío. La extracción IA no depende de ese dato; ` +
        `el control empresa_por_cuit queda en warn hasta cargarlo.`,
    );
  }
  for (const a of padron.avisos) console.log(`AVISO: ${a}`);
} finally {
  await cerrar();
}
