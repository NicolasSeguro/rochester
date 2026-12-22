/**
 * Fuente única de las razones sociales (AGENTS.md sección 5).
 * Si se renombra una, se cambia SOLO acá.
 * Los CUIT reales están pendientes del cliente: no inventar valores.
 */
export type EmpresaConfig = {
  slug: string;
  nombre: string;
  cuit: string | null;
  /** Primera etapa de facturas: solo Concept. El resto se activa en febrero. */
  activaEnFacturas: boolean;
  /** Cómo figura la razón social en la planilla CQR de proveedores. */
  razonSocialPlanilla: string | null;
  hotelPlanilla: string | null;
};

export const EMPRESAS: readonly EmpresaConfig[] = [
  {
    slug: "classic",
    nombre: "RH Classic",
    cuit: null,
    activaEnFacturas: false,
    razonSocialPlanilla: "RIVOTEL SA",
    hotelPlanilla: "Rochester Classic",
  },
  {
    slug: "calafate",
    nombre: "Rochester Calafate",
    cuit: null,
    activaEnFacturas: false,
    razonSocialPlanilla: "ALMAGRANDE SA",
    hotelPlanilla: "Rochester Calafate",
  },
  {
    slug: "bariloche",
    nombre: "Rochester Bariloche",
    cuit: null,
    activaEnFacturas: false,
    razonSocialPlanilla: "EIVAN SA",
    hotelPlanilla: "Rochester Bariloche",
  },
  {
    slug: "lobos",
    nombre: "Rochester Lobos",
    cuit: null,
    activaEnFacturas: false,
    razonSocialPlanilla: null,
    hotelPlanilla: null,
  },
  {
    slug: "concept",
    nombre: "RH Concept",
    cuit: null,
    activaEnFacturas: true,
    razonSocialPlanilla: "E. BALONGA SACIFI",
    hotelPlanilla: "Rochester Concept",
  },
];

export const EMPRESA_CONCEPT = EMPRESAS.find((e) => e.slug === "concept")!;

export function empresaPorSlug(slug: string): EmpresaConfig | undefined {
  return EMPRESAS.find((e) => e.slug === slug);
}
