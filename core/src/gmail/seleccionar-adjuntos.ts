import type { AdjuntoGmail } from "./port.js";

export type TipoMedioExtraible =
  | "application/pdf"
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "image/gif";

const SOPORTADOS: ReadonlySet<string> = new Set<TipoMedioExtraible>([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
]);

const POR_EXTENSION: Record<string, TipoMedioExtraible> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

/** Imágenes por debajo de esto (con tamaño conocido) son píxeles de tracking o logos, no comprobantes. */
export const UMBRAL_IMAGEN_CHICA_BYTES = 10 * 1024;

/** Anthropic rechaza (400) imágenes de más de 5 MB: se omiten acá, visibles, en vez de envenenar el mensaje. */
export const MAX_BYTES_IMAGEN = 5 * 1024 * 1024;

export type Omitido = { adjunto: AdjuntoGmail; razon: string };

/**
 * Tipo de medio que se le manda a la IA, o null si no es extraíble. Usa el mimeType (sin parámetros); solo
 * `application/octet-stream` se resuelve por la extensión del nombre.
 */
export function tipoMedioDe(adjunto: Pick<AdjuntoGmail, "mimeType" | "nombre">): TipoMedioExtraible | null {
  const mime = adjunto.mimeType.split(";")[0]!.trim().toLowerCase();
  if (SOPORTADOS.has(mime)) return mime as TipoMedioExtraible;
  if (mime === "application/octet-stream") {
    const punto = adjunto.nombre.lastIndexOf(".");
    const ext = punto >= 0 ? adjunto.nombre.slice(punto).toLowerCase() : "";
    return POR_EXTENSION[ext] ?? null;
  }
  return null;
}

/**
 * Pura. Decide qué adjuntos se mandan a extraer. Nada se descarta en silencio: todo lo que queda afuera vuelve
 * en `omitidos` con una razón estable. Tamaño 0 = desconocido (así lo deja `mapearMensaje`): no dispara el piso
 * de imagen chica ni el tope de bytes (este último se vuelve a exigir al descargar).
 *
 * Razones: tipo_no_soportado, imagen_inline, imagen_muy_chica, demasiado_grande, tope_adjuntos.
 * `tope_adjuntos` se aplica al final, sobre los candidatos válidos, conservando los primeros N en orden original.
 */
export function seleccionarAdjuntosExtraibles(
  adjuntos: AdjuntoGmail[],
  limites: { maxAdjuntos: number; maxBytes: number },
): { elegidos: AdjuntoGmail[]; omitidos: Omitido[] } {
  const omitidos: Omitido[] = [];
  const candidatos: AdjuntoGmail[] = [];

  for (const a of adjuntos) {
    const tipo = tipoMedioDe(a);
    if (tipo === null) {
      omitidos.push({ adjunto: a, razon: "tipo_no_soportado" });
      continue;
    }
    const esImagen = tipo.startsWith("image/");
    if (esImagen && (a.inline || a.contentId)) {
      omitidos.push({ adjunto: a, razon: "imagen_inline" });
      continue;
    }
    if (esImagen && a.tamano > 0 && a.tamano < UMBRAL_IMAGEN_CHICA_BYTES) {
      omitidos.push({ adjunto: a, razon: "imagen_muy_chica" });
      continue;
    }
    if (esImagen && a.tamano > MAX_BYTES_IMAGEN) {
      omitidos.push({ adjunto: a, razon: "imagen_demasiado_grande" });
      continue;
    }
    if (a.tamano > limites.maxBytes) {
      omitidos.push({ adjunto: a, razon: "demasiado_grande" });
      continue;
    }
    candidatos.push(a);
  }

  const elegidos = candidatos.slice(0, limites.maxAdjuntos);
  for (const a of candidatos.slice(limites.maxAdjuntos)) omitidos.push({ adjunto: a, razon: "tope_adjuntos" });
  return { elegidos, omitidos };
}
