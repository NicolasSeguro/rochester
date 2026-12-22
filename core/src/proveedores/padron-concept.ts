import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ResultadoPlanilla } from "./planilla.js";

type ConceptJson = {
  empresaSlug: string;
  proveedores: Array<{
    codigo: number;
    nombre: string;
    cuit: string | null;
    emailProveedor: string | null;
    emailsAutorizados: string[];
  }>;
};

/** Padrón Concept extraído de la planilla oficial. El import puede usarlo si no se pasa un xlsx. */
export function cargarPadronConceptDesdeJson(): ResultadoPlanilla {
  const ruta = join(dirname(fileURLToPath(import.meta.url)), "datos/concept.json");
  const raw = JSON.parse(readFileSync(ruta, "utf8")) as ConceptJson;
  const internos = new Set<string>();
  const emailsProveedor = new Set<string>();
  const avisos: string[] = [];
  const proveedores = raw.proveedores.map((p) => {
    const emailsInternos = p.emailsAutorizados.filter((e) => e !== p.emailProveedor);
    for (const e of emailsInternos) internos.add(e);
    if (p.emailProveedor) emailsProveedor.add(p.emailProveedor);
    if (p.cuit === null) {
      avisos.push(`Proveedor sin CUIT: ${p.nombre} (código ${p.codigo}). Queda cargado y el match por CUIT no va a poder resolverlo.`);
    }
    return {
      codigo: p.codigo,
      nombre: p.nombre,
      cuit: p.cuit,
      emailProveedor: p.emailProveedor,
      emailsInternos,
      emailsAutorizados: p.emailsAutorizados,
    };
  });
  return {
    empresa: {
      slug: "concept",
      nombre: "RH Concept",
      cuit: null,
      activaEnFacturas: true,
      razonSocialPlanilla: "E. BALONGA SACIFI",
      hotelPlanilla: "Rochester Concept",
    },
    proveedores,
    emailsInternos: [...internos].sort(),
    emailsProveedor: [...emailsProveedor].sort(),
    avisos,
  };
}
