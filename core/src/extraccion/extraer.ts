import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { limpiarCadenas } from "./limpiar-cadenas.js";
import { loteSchema, type LoteExtraido } from "./schema.js";

export const PROMPT_SISTEMA = `Sos un extractor de datos de comprobantes fiscales argentinos (facturas, notas de crédito/débito).
Tu única tarea es TRANSCRIBIR lo que está impreso en el documento. No decidís nada: otra capa valida y autoriza.

Reglas:
- Extraé SOLO lo que se ve en el documento. Si un dato no está o no se lee con certeza, devolvé null y explicalo en "observaciones". Nunca inventes ni deduzcas CUIT, CAE, números ni importes.
- NO recalcules importes: copiá los valores impresos, aunque no te cierren. Si las sumas del comprobante no cierran, igual transcribilas tal cual y anotalo en "observaciones".
- Números en formato argentino ("1.234,56") se devuelven como número decimal (1234.56).
- Fechas en formato YYYY-MM-DD.
- "emisor" es quien vende/factura (el proveedor). "receptor" es el cliente a quien se factura.
- punto_venta y numero: solo dígitos, tal cual impresos (ej. "00004" y "00012345").
- Si el archivo contiene varios comprobantes, devolvé uno por cada uno. Si no es un comprobante, devolvé un elemento con es_comprobante=false.`;

const MEDIA: Record<string, "image/jpeg" | "image/png" | "image/webp" | "image/gif"> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

export const EXTENSIONES_SOPORTADAS = [".pdf", ...Object.keys(MEDIA)];

export type ResultadoExtraccion = {
  lote: LoteExtraido;
  modelo: string;
  tokensEntrada: number;
  tokensSalida: number;
};

export const TEXTO_USUARIO = "Extraé los comprobantes de este archivo.";

export type MediaTypeExtraible = "application/pdf" | (typeof MEDIA)[keyof typeof MEDIA];

/**
 * Cliente mínimo: solo `messages.parse`. Se usa `Pick<Anthropic, "messages">` y no una interfaz propia porque
 * `parse` es genérico (infiere `parsed_output` desde `output_config.format`); reescribir esa firma a mano
 * obligaría a casts en producción. Los tests inyectan un fake con un cast acotado en el propio test.
 */
export type ClienteExtraccion = Pick<Anthropic, "messages">;

/** Pura. PDF => `document`; imágenes => `image` con su media_type. Base64 estándar (no base64url). */
export function construirBloqueArchivo({
  bytes,
  mediaType,
}: {
  bytes: Buffer;
  mediaType: MediaTypeExtraible;
}): Anthropic.ContentBlockParam {
  const data = bytes.toString("base64");
  if (mediaType === "application/pdf") {
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  }
  if (!Object.values(MEDIA).includes(mediaType)) throw new Error(`Media type no soportado: ${String(mediaType)}`);
  return { type: "image", source: { type: "base64", media_type: mediaType, data } };
}

function mediaTypeDeRuta(ruta: string): MediaTypeExtraible {
  const ext = extname(ruta).toLowerCase();
  if (ext === ".pdf") return "application/pdf";
  const media = MEDIA[ext];
  if (!media) throw new Error(`Extensión no soportada: ${ext}`);
  return media;
}

export async function extraerFacturas(
  client: ClienteExtraccion,
  modelo: string,
  ruta: string,
): Promise<ResultadoExtraccion> {
  const mediaType = mediaTypeDeRuta(ruta);
  return extraerFacturasDeBytes(client, modelo, { bytes: await readFile(ruta), mediaType, nombre: basename(ruta) });
}

/**
 * La extracción devolvió algo inutilizable para ESE documento (rechazo, truncado, salida inválida o vacía).
 * PERMANENTE (sin `code` ni `status`) y sin PII en el mensaje: reintentar gastaría otra llamada paga igual.
 */
export class ExtraccionInvalidaError extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "ExtraccionInvalidaError";
  }
}

/**
 * Fallos de structured output del SDK (JSON inválido o que no cumple el schema): un `AnthropicError` o `APIError`
 * pelado SIN status, o un SyntaxError/ZodError. Los errores genuinos de API (con status) y de conexión no entran.
 */
function esFalloDeEstructura(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const status = (e as { status?: unknown }).status;
  if (e.name === "AnthropicError") return true;
  if (e.name === "APIError") return typeof status !== "number";
  return e.name === "SyntaxError" || e.name === "ZodError";
}

/**
 * `nombre` es informativo para quien llama (logs propios); NO se manda a la IA ni se usa en mensajes de error
 * (los nombres de archivo son contenido del proveedor).
 */
export async function extraerFacturasDeBytes(
  client: ClienteExtraccion,
  modelo: string,
  { bytes, mediaType }: { bytes: Buffer; mediaType: MediaTypeExtraible; nombre?: string },
): Promise<ResultadoExtraccion> {
  const response = await client.messages
    .parse({
      model: modelo,
      max_tokens: 16000,
      system: PROMPT_SISTEMA,
      messages: [
        {
          role: "user",
          content: [construirBloqueArchivo({ bytes, mediaType }), { type: "text", text: TEXTO_USUARIO }],
        },
      ],
      output_config: { format: zodOutputFormat(loteSchema) },
    })
    .catch((e: unknown) => {
      if (esFalloDeEstructura(e)) throw new ExtraccionInvalidaError("La IA devolvió una salida que no se pudo interpretar.");
      throw e;
    });

  if (response.stop_reason === "refusal") {
    throw new ExtraccionInvalidaError(`La IA rechazó la solicitud (${response.stop_details?.category ?? "sin categoría"}).`);
  }
  if (response.stop_reason === "max_tokens") {
    throw new ExtraccionInvalidaError("Respuesta truncada por max_tokens: el archivo trae demasiados comprobantes.");
  }
  if (response.parsed_output === null) {
    throw new ExtraccionInvalidaError("La IA devolvió una salida que no cumple el schema.");
  }
  if (response.parsed_output.facturas.length === 0) {
    throw new ExtraccionInvalidaError("La IA no devolvió ningún comprobante.");
  }

  return {
    // Todo string del modelo se sanea acá (NUL y controles envenenarían la transacción de Postgres; ver limpiar-cadenas.ts).
    lote: limpiarCadenas(response.parsed_output),
    modelo: response.model,
    tokensEntrada: response.usage.input_tokens,
    tokensSalida: response.usage.output_tokens,
  };
}
