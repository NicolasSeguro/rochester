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

/** Alias que mandan clientes de mail viejos o raros. */
const ALIAS: Record<string, TipoMedioExtraible> = {
  "image/jpg": "image/jpeg",
  "image/pjpeg": "image/jpeg",
  "application/x-pdf": "application/pdf",
  "application/acrobat": "application/pdf",
  "applications/pdf": "application/pdf",
};

/** Tipos genéricos: no dicen qué es el archivo, así que decide la extensión (o el contenido). */
const GENERICOS: ReadonlySet<string> = new Set([
  "",
  "application/octet-stream",
  "binary/octet-stream",
  "application/force-download",
  "application/download",
  "application/x-download",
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
/** Una imagen inline por debajo de esto es casi seguro un logo de firma; por encima puede ser una foto de la factura. */
export const UMBRAL_INLINE_LOGO_BYTES = 51_200;
/** Anthropic rechaza (400) imágenes de más de 5 MB: se omiten acá, visibles, en vez de envenenar el mensaje. */
export const MAX_BYTES_IMAGEN = 5 * 1024 * 1024;

export type Omitido = { adjunto: AdjuntoGmail; razon: string };

export type Elegido = {
  adjunto: AdjuntoGmail;
  /** null solo si `requiereSniff`: el tipo se decide con `detectarTipoPorContenido` tras descargar. */
  tipoMedio: TipoMedioExtraible | null;
  requiereSniff: boolean;
};

export type ResultadoSeleccion = {
  elegidos: Elegido[];
  omitidos: Omitido[];
  /** Para loguear por mensaje sin nombres de archivo (PII). */
  resumen: { total: number; elegidos: number; omitidosPorRazon: Record<string, number> };
};

const mimeBase = (a: Pick<AdjuntoGmail, "mimeType">) => (a.mimeType ?? "").split(";")[0]!.trim().toLowerCase();

/** Extensión en minúsculas con el punto, o "" si no hay una utilizable (sin punto, o punto al final). */
function extensionDe(nombre: string): string {
  const punto = nombre.lastIndexOf(".");
  return punto < 0 || punto === nombre.length - 1 ? "" : nombre.slice(punto).toLowerCase();
}

/**
 * Tipo de medio que se le manda a la IA, o null si no es extraíble por metadata. Normaliza alias (image/jpg,
 * application/x-pdf...). Solo los tipos genéricos (octet-stream, vacío...) se resuelven por la extensión del nombre.
 */
export function tipoMedioDe(adjunto: Pick<AdjuntoGmail, "mimeType" | "nombre">): TipoMedioExtraible | null {
  const mime = mimeBase(adjunto);
  if (SOPORTADOS.has(mime)) return mime as TipoMedioExtraible;
  if (ALIAS[mime]) return ALIAS[mime]!;
  if (GENERICOS.has(mime)) return POR_EXTENSION[extensionDe(adjunto.nombre)] ?? null;
  return null;
}

/** Tipo genérico SIN extensión utilizable: la metadata no alcanza y hay que mirar el contenido. */
function ambiguo(a: Pick<AdjuntoGmail, "mimeType" | "nombre">): boolean {
  return GENERICOS.has(mimeBase(a)) && extensionDe(a.nombre) === "";
}

/**
 * Pura. Tipo por magic bytes: `%PDF-` en los primeros 1024 bytes (se toleran basuras antes del header), JPEG
 * (FF D8 FF), PNG (89 50 4E 47 0D 0A 1A 0A), WEBP (RIFF....WEBP) y GIF (GIF87a / GIF89a). Si no, null.
 */
export function detectarTipoPorContenido(bytes: Buffer): TipoMedioExtraible | null {
  if (bytes.subarray(0, 1024).includes("%PDF-", 0, "latin1")) return "application/pdf";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (bytes.length >= 12 && bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp";
  if (bytes.length >= 6 && /^GIF8[79]a$/.test(bytes.toString("latin1", 0, 6))) return "image/gif";
  return null;
}

type Candidato = Elegido & { indice: number; grupo: 0 | 1 | 2 };

/**
 * Pura. Decide qué adjuntos se mandan a extraer. Nada se descarta en silencio: todo lo que queda afuera vuelve
 * en `omitidos` con una razón estable. Tamaño 0 = desconocido (así lo deja `mapearMensaje`).
 *
 * Razones: tipo_no_soportado, imagen_muy_chica, imagen_demasiado_grande, demasiado_grande, imagen_inline,
 * tope_adjuntos.
 *
 * - Tipo genérico sin extensión (ej. un PDF llamado "factura"): se conserva con `requiereSniff` para decidir tras
 *   descargar con `detectarTipoPorContenido`.
 * - Imagen inline: se omite si es chica (< 51200 bytes, tamaño conocido) o si el mail tiene OTRO candidato
 *   extraíble (PDF, imagen no inline o parte a sniffear); si no, se conserva (foto de factura pegada en el cuerpo).
 * - Orden antes del tope: PDFs (y partes a sniffear), imágenes no inline, imágenes inline; estable dentro de cada
 *   grupo. Lo que el tope deja afuera se reporta como `tope_adjuntos`.
 * - `omitidos` queda en el orden original del mail, con los de `tope_adjuntos` al final.
 */
export function seleccionarAdjuntosExtraibles(
  adjuntos: AdjuntoGmail[],
  limites: { maxAdjuntos: number; maxBytes: number },
): ResultadoSeleccion {
  const filtrados: { indice: number; omitido: Omitido }[] = [];
  const candidatos: Candidato[] = [];

  adjuntos.forEach((a, indice) => {
    const omitir = (razon: string) => filtrados.push({ indice, omitido: { adjunto: a, razon } });
    const tipo = tipoMedioDe(a);
    const sniff = tipo === null && ambiguo(a);
    if (tipo === null && !sniff) return omitir("tipo_no_soportado");

    const esImagen = tipo !== null && tipo.startsWith("image/");
    if (esImagen && a.tamano > 0 && a.tamano < UMBRAL_IMAGEN_CHICA_BYTES) return omitir("imagen_muy_chica");
    if (esImagen && a.tamano > MAX_BYTES_IMAGEN) return omitir("imagen_demasiado_grande");
    if (a.tamano > limites.maxBytes) return omitir("demasiado_grande");

    const inline = esImagen && (a.inline || a.contentId !== null);
    candidatos.push({ adjunto: a, tipoMedio: tipo, requiereSniff: sniff, indice, grupo: esImagen ? (inline ? 2 : 1) : 0 });
  });

  // Imagen inline: solo se conserva si es grande o es lo único extraíble del mail.
  const hayOtro = candidatos.some((c) => c.grupo !== 2);
  const vigentes = candidatos.filter((c) => {
    if (c.grupo !== 2) return true;
    const chica = c.adjunto.tamano > 0 && c.adjunto.tamano < UMBRAL_INLINE_LOGO_BYTES;
    if (chica || hayOtro) {
      filtrados.push({ indice: c.indice, omitido: { adjunto: c.adjunto, razon: "imagen_inline" } });
      return false;
    }
    return true;
  });

  const ordenados = [...vigentes].sort((x, y) => x.grupo - y.grupo || x.indice - y.indice);
  const conservados = ordenados.slice(0, limites.maxAdjuntos);
  const omitidos: Omitido[] = [
    ...filtrados.sort((x, y) => x.indice - y.indice).map((f) => f.omitido),
    ...ordenados.slice(limites.maxAdjuntos).map((c) => ({ adjunto: c.adjunto, razon: "tope_adjuntos" })),
  ];
  const elegidos: Elegido[] = conservados.map(({ adjunto, tipoMedio, requiereSniff }) => ({ adjunto, tipoMedio, requiereSniff }));

  const omitidosPorRazon: Record<string, number> = {};
  for (const o of omitidos) omitidosPorRazon[o.razon] = (omitidosPorRazon[o.razon] ?? 0) + 1;
  return { elegidos, omitidos, resumen: { total: adjuntos.length, elegidos: elegidos.length, omitidosPorRazon } };
}
