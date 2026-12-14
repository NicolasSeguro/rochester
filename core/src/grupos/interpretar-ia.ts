import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod/v4";
import { slugEmpresa } from "./interpretar-solicitud.js";
import type { LineaSolicitud, PropuestaLectura, TipoHabitacion } from "./tipos.js";

/**
 * La IA solo transcribe el pedido. No ve el rooming (ahí están los documentos) y no decide.
 * `decidirSolicitud` tira cualquier valor que no esté escrito en el texto.
 */
export const PROMPT_SISTEMA_GRUPOS = `Sos un extractor de pedidos de grupos hoteleros.
Tu única tarea es TRANSCRIBIR lo que está escrito en el pedido. Otra capa valida y decide.

Reglas:
- Extraé SOLO lo que el texto dice. Si un dato no está, devolvé null. Nunca inventes nombres, fechas, empresas ni cantidades.
- No calcules fechas a partir de prosa ("10 de abril"): si no está escrita como YYYY-MM-DD, devolvé null.
- "free" es una cantidad de habitaciones, no de personas. Si no dice free, free = 0.
- No devuelvas pasajeros, documentos ni nombres de huéspedes: el rooming se lee aparte.
- tipos de habitación: sim (single), matrimonial, twin, triple. No agregues tipos que el texto no nombra.`;

export const solicitudIaSchema = z.object({
  cliente: z.string().nullable().describe("Nombre del grupo o cliente, solo si está escrito"),
  empresa_slug: z.enum(["classic", "calafate", "bariloche", "lobos", "concept"]).nullable(),
  referencia: z.string().nullable(),
  fecha_entrada: z.string().nullable().describe("YYYY-MM-DD o null"),
  fecha_salida: z.string().nullable().describe("YYYY-MM-DD o null"),
  fecha_sena: z.string().nullable().describe("YYYY-MM-DD o null"),
  fecha_saldo: z.string().nullable().describe("YYYY-MM-DD o null"),
  fecha_rooming: z.string().nullable().describe("YYYY-MM-DD o null"),
  lineas: z.array(z.object({
    tipo: z.enum(["sim", "matrimonial", "twin", "triple"]),
    cantidad: z.number().int(),
    free: z.number().int().describe("Habitaciones free de este tipo. 0 si el texto no dice free."),
  })),
});

export type ClienteLecturaIa = Pick<Anthropic, "messages">;

export class LecturaIaInvalidaError extends Error {
  constructor(mensaje: string) {
    super(mensaje);
    this.name = "LecturaIaInvalidaError";
  }
}

type SalidaIa = z.infer<typeof solicitudIaSchema>;

/**
 * Manda únicamente el texto del pedido. El rooming no se incluye en `messages`.
 */
export async function proponerSolicitudConIa(
  client: ClienteLecturaIa,
  modelo: string,
  texto: string,
): Promise<PropuestaLectura> {
  const response = await client.messages
    .parse({
      model: modelo,
      max_tokens: 4000,
      system: PROMPT_SISTEMA_GRUPOS,
      messages: [{ role: "user", content: texto }],
      output_config: { format: zodOutputFormat(solicitudIaSchema) },
    })
    .catch((e: unknown) => {
      if (esFalloDeEstructura(e)) throw new LecturaIaInvalidaError("La IA devolvió una salida que no se pudo interpretar.");
      throw e;
    });

  if (response.stop_reason === "refusal" || response.stop_reason === "max_tokens" || response.parsed_output === null) {
    throw new LecturaIaInvalidaError("La IA devolvió una salida que no se pudo interpretar.");
  }
  return aPropuesta(response.parsed_output);
}

export function aPropuesta(salida: SalidaIa): PropuestaLectura {
  const lineas: LineaSolicitud[] = [];
  for (const linea of salida.lineas) {
    if (!Number.isInteger(linea.cantidad) || linea.cantidad < 1) continue;
    if (!Number.isInteger(linea.free) || linea.free < 0) continue;
    lineas.push({ tipo: linea.tipo as TipoHabitacion, cantidad: linea.cantidad, free: linea.free });
  }
  return {
    origen: "ia",
    cliente: textoONull(salida.cliente),
    empresaSlug: slugEmpresa(salida.empresa_slug),
    referencia: textoONull(salida.referencia),
    fechaEntrada: fechaONull(salida.fecha_entrada),
    fechaSalida: fechaONull(salida.fecha_salida),
    plazos: {
      sena: fechaONull(salida.fecha_sena),
      saldo: fechaONull(salida.fecha_saldo),
      rooming: fechaONull(salida.fecha_rooming),
    },
    lineas,
  };
}

function textoONull(valor: string | null): string | null {
  if (!valor) return null;
  const limpio = valor.replace(/\p{Cc}/gu, "").trim();
  return limpio.length > 0 ? limpio : null;
}

function fechaONull(valor: string | null): string | null {
  const limpio = textoONull(valor);
  return limpio && /^\d{4}-\d{2}-\d{2}$/.test(limpio) ? limpio : null;
}

function esFalloDeEstructura(e: unknown): boolean {
  if (!(e instanceof Error)) return false;
  const status = (e as { status?: unknown }).status;
  if (e.name === "AnthropicError" || e.name === "ZodError" || e.name === "SyntaxError") return true;
  if (e.name === "APIError") return typeof status !== "number";
  return false;
}
