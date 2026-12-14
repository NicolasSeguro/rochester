import type { FilaHtrbcd } from "./bloqueo-htrbcd.js";
import type { MapeoTipo } from "./mapear-tipos.js";

/**
 * Contratos del módulo Grupos (reservas de grupos de huéspedes).
 * La IA y los lectores solo PROPONEN estos datos. Quién decide es la capa de
 * `validar.ts`: si falta un campo, queda null y nace una pregunta. Nunca se completa por inferencia.
 */

export const TIPOS_HABITACION = ["sim", "matrimonial", "twin", "triple"] as const;
export type TipoHabitacion = (typeof TIPOS_HABITACION)[number];

/** Habitaciones pedidas en la cotización. `free` cuenta habitaciones, no personas. */
export type LineaSolicitud = {
  tipo: TipoHabitacion;
  cantidad: number;
  free: number;
};

export type Faltante = {
  campo: string;
  /** Fila 1-based del rooming, cuando la pregunta es de un pasajero. */
  fila: number | null;
  pregunta: string;
};

/**
 * Una persona del rooming. Los null son datos que no vinieron: no hay placeholder.
 * `free === null` significa que el archivo no trae la columna (no se asume "no").
 */
export type Pasajero = {
  orden: number;
  apellido: string | null;
  nombre: string | null;
  tipoDocumento: string | null;
  numeroDocumento: string | null;
  tipoHabitacion: TipoHabitacion | null;
  habitacion: string | null;
  free: boolean | null;
};

export type HabitacionAsignada = {
  habitacion: string;
  tipo: TipoHabitacion;
  /** TIPHAB de HTTTHA. Vacío si el mapeo no se cerró. */
  tiphab: string;
  descripcionTipo: string;
  canpax: number;
  limpax: number;
  /** En el Excel provisorio se copia el TIPHAB. La columna real de Importar Pax todavía no está. */
  codigoCategoria: string;
  codigoTarifa: string;
  free: boolean;
  /** true si la etiqueta no venía en el rooming y el sistema la propuso para la revisión. */
  etiquetaPropuesta: boolean;
  pasajeros: Pasajero[];
};

export type PropuestaAsignacion = {
  habitaciones: HabitacionAsignada[];
  sinHabitacion: Pasajero[];
};

export type ResultadoControl = "ok" | "fail" | "warn";

export type ControlGrupo = {
  nombre: string;
  resultado: ResultadoControl;
  detalle: string;
};

/** Un plazo vencido solo cambia este estado. No existe un estado "cancelado" automático. */
export type EstadoPlazo = "pendiente" | "proximo" | "vencido" | "sin_fecha";

export type Plazo = {
  fecha: string | null;
  estado: EstadoPlazo;
};

export type EstadoGrupo = "borrador" | "en_revision" | "aprobado";

export type FichaBloqueo = {
  tenantId: string;
  /** Slug de `config/empresas.ts`. El id de la tabla `empresas` entra cuando haya persistencia. */
  empresaSlug: string | null;
  cliente: string | null;
  referencia: string | null;
  fechaEntrada: string | null;
  fechaSalida: string | null;
  plazos: { sena: Plazo; saldo: Plazo; rooming: Plazo };
  estado: EstadoGrupo;
  lineas: LineaSolicitud[];
};

export type RevisionHumana = {
  aprobada: boolean;
  revisor: string | null;
  /** ISO-8601. */
  en: string | null;
};

export type SolicitudCerrada = {
  cliente: string | null;
  empresaSlug: string | null;
  referencia: string | null;
  fechaEntrada: string | null;
  fechaSalida: string | null;
  plazos: { sena: string | null; saldo: string | null; rooming: string | null };
  lineas: LineaSolicitud[];
};

export type ResultadoConversion = {
  solicitud: SolicitudCerrada;
  ficha: FichaBloqueo;
  pasajeros: Pasajero[];
  propuesta: PropuestaAsignacion;
  controles: ControlGrupo[];
  preguntas: Faltante[];
  revision: RevisionHumana;
  /** true solo con checklist sin fail, sin preguntas abiertas y aprobación humana. */
  puedeExportar: boolean;
  catalogoProvisorio: boolean;
  plantillaProvisoria: boolean;
  mapeo: MapeoTipo[];
  /** Vista previa de HTRBCD. No se escribe en CQR. */
  bloqueo: FilaHtrbcd[];
};

/** Lo que un lector (texto o IA) cree haber visto. La decisión posterior puede descartarlo. */
export type PropuestaLectura = {
  origen: "texto" | "ia";
  cliente: string | null;
  empresaSlug: string | null;
  referencia: string | null;
  fechaEntrada: string | null;
  fechaSalida: string | null;
  plazos: { sena: string | null; saldo: string | null; rooming: string | null };
  lineas: LineaSolicitud[];
};
