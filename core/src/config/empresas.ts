/**
 * Fuente única de las razones sociales (AGENTS.md sección 5).
 * Si se renombra una, se cambia SOLO acá.
 * Los CUIT reales están pendientes del cliente: no inventar valores.
 */
export type EmpresaConfig = {
  slug: string;
  nombre: string;
  cuit: string | null;
};

export const EMPRESAS: readonly EmpresaConfig[] = [
  { slug: "classic", nombre: "RH Classic", cuit: null },
  { slug: "calafate", nombre: "Rochester Calafate", cuit: null },
  { slug: "bariloche", nombre: "Rochester Bariloche", cuit: null },
  { slug: "lobos", nombre: "Rochester Lobos", cuit: null },
  { slug: "concept", nombre: "RH Concept", cuit: null },
];
