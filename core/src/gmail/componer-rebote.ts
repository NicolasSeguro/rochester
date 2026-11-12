import { extraerEmail, type Causal } from "../gate/evaluar-remitente.js";
import type { RespuestaSaliente } from "./port.js";

/**
 * Causales a las que se puede responder. `remitente_no_verificado` queda FUERA del tipo:
 * DMARC sin pass implica From posiblemente falsificado y responderle sería backscatter
 * hacia una víctima. También se valida en runtime.
 */
export type CausalRebotable = Exclude<Causal, "remitente_no_verificado">;

export type EntradaRebote = {
  causal: CausalRebotable;
  /** Header From del mensaje original. El destinatario sale de acá, nunca de Reply-To. */
  from: string;
  asunto: string | null;
  messageIdOriginal: string | null;
  referencesOriginal: string | null;
  casillaPropia: string;
  threadId: string;
  /** Texto libre y genérico (ej. un área o un mail de contacto). Si falta, no se muestra la línea. */
  contactoSoporte?: string;
};

const MAX_ASUNTO = 150; // code points del asunto original
const MAX_REFERENCIAS = 10;
const MAX_LARGO_ID = 250;
const MAX_BYTES_PALABRA = 45; // 45 bytes -> 60 chars base64 -> encoded-word de 72 (<= 75, RFC 2047)
const EMAIL_ESTRICTO = /^[^\s<>,"';()]+@[^\s<>,"';()]+\.[^\s<>,"';()]+$/;
const ID_MENSAJE = /^<[^<>\s]+>$/;
const CONTROL = new RegExp("[\\u0000-\\u001f\\u007f\\u0085\\u2028\\u2029]", "g");

const colapsar = (s: string) => s.replace(CONTROL, " ").replace(/\s+/g, " ").trim();

function cuerpoPorCausal(causal: CausalRebotable): string[] {
  switch (causal) {
    case "remitente_no_autorizado":
      return [
        "Hola,",
        "",
        "Recibimos tu mensaje, pero esta casilla solo procesa comprobantes enviados desde direcciones habilitadas, y la dirección desde la que escribiste no está habilitada.",
        "",
        "La factura NO fue procesada ni cargada.",
      ];
    case "remitente_inactivo":
      return [
        "Hola,",
        "",
        "Recibimos tu mensaje, pero la habilitación de la dirección desde la que escribiste no está vigente en este momento.",
        "",
        "La factura NO fue procesada ni cargada.",
      ];
    default:
      throw new Error(`Causal no rebotable: ${String(causal)}`);
  }
}

/** Asunto de la respuesta: sin CR/LF ni control, truncado, y encoded-word UTF-8 si no es ASCII. */
function codificarAsunto(original: string | null): string {
  const limpio = Array.from(colapsar(original ?? "")).slice(0, MAX_ASUNTO).join("").trim();
  const base = limpio === "" ? "(sin asunto)" : limpio;
  const completo = /^re:/i.test(base) ? base : `Re: ${base}`;
  if (/^[\x20-\x7e]*$/.test(completo)) return completo;

  // RFC 2047: palabras de <= 75 chars, partidas por code point (nunca en medio de un carácter multibyte).
  const palabras: string[] = [];
  let actual = "";
  for (const ch of completo) {
    if (Buffer.byteLength(actual + ch, "utf8") > MAX_BYTES_PALABRA) {
      palabras.push(actual);
      actual = "";
    }
    actual += ch;
  }
  if (actual) palabras.push(actual);
  return palabras.map((p) => `=?UTF-8?B?${Buffer.from(p, "utf8").toString("base64")}?=`).join("\r\n ");
}

function idValido(s: string): boolean {
  return s.length <= MAX_LARGO_ID && ID_MENSAJE.test(s);
}

/** In-Reply-To / References. Si el Message-ID original falta o es sospechoso, se omiten ambos. */
function cabecerasHilo(messageId: string | null, references: string | null): string[] {
  const id = (messageId ?? "").trim();
  if (!idValido(id)) return [];
  const previos = (references?.match(/<[^<>\s]+>/g) ?? []).filter(idValido).slice(-MAX_REFERENCIAS);
  return [`In-Reply-To: ${id}`, `References: ${[...previos, id].join(" ")}`];
}

function base64En76(texto: string): string {
  const b64 = Buffer.from(texto, "utf8").toString("base64");
  return (b64.match(/.{1,76}/g) ?? []).join("\r\n");
}

/**
 * Compone el rebote como mensaje RFC 2822 de texto plano, en base64url. Pura: no envía nada.
 * El cuerpo no cita el original, no menciona reglas internas ni el contenido del maestro.
 */
export function componerRebote(e: EntradaRebote): RespuestaSaliente {
  const causal: string = e.causal;
  if (causal === "remitente_no_verificado") {
    throw new Error("No se responde a remitentes no verificados (remitente_no_verificado): riesgo de backscatter");
  }
  const lineasCuerpo = cuerpoPorCausal(e.causal);

  const para = extraerEmail(e.from);
  if (!para || !EMAIL_ESTRICTO.test(para)) {
    throw new Error("No se pudo determinar un destinatario único y válido desde el From original");
  }
  const desde = e.casillaPropia.trim();
  if (!EMAIL_ESTRICTO.test(desde)) throw new Error("casillaPropia inválida");

  const contacto = colapsar(e.contactoSoporte ?? "").slice(0, 200);
  const cuerpo = [
    ...lineasCuerpo,
    "",
    "Si necesitás enviar facturas, comunicate con la persona o el área que administra tu relación con el grupo para que revisen tu habilitación.",
    ...(contacto ? ["", `Contacto: ${contacto}`] : []),
    "",
    "Este mensaje fue generado automáticamente.",
    "",
  ].join("\r\n");

  const headers = [
    `From: ${desde}`,
    `To: ${para}`,
    `Subject: ${codificarAsunto(e.asunto)}`,
    ...cabecerasHilo(e.messageIdOriginal, e.referencesOriginal),
    "Auto-Submitted: auto-replied",
    "X-Auto-Response-Suppress: All",
    "Precedence: bulk",
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
  ];

  const mensaje = `${headers.join("\r\n")}\r\n\r\n${base64En76(cuerpo)}\r\n`;
  return { threadId: e.threadId, raw: Buffer.from(mensaje, "utf8").toString("base64url") };
}
