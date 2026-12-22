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

/**
 * El destinatario NO se puede/debe contestar (automático, nuestra casilla, ilegible). Es un SKIP deliberado, no un
 * fallo: quien llama debe ignorar el mensaje y NUNCA reintentarlo.
 */
export class DestinatarioNoRespondibleError extends Error {
  constructor(
    message: string,
    readonly razon: "automatico" | "propia_casilla" | "invalido",
  ) {
    super(message);
    this.name = "DestinatarioNoRespondibleError";
  }
}

const MAX_ASUNTO = 150; // code points del asunto original
const MAX_REFERENCIAS = 10;
const MAX_LARGO_ID = 250;
const MAX_BYTES_PALABRA = 45; // 45 bytes -> 60 chars base64 -> encoded-word de 72 (<= 75, RFC 2047)
const EMAIL_ESTRICTO = /^[^\s<>,"';()]+@[^\s<>,"';()]+\.[^\s<>,"';()]+$/;
const ASCII_IMPRIMIBLE = /^[\x21-\x7e]+$/;
const ID_MENSAJE = /^<[\x21-\x3b\x3d\x3f-\x7e]+>$/; // ASCII imprimible sin espacios ni < >
// Anclado en separadores: `no.reply`, `bounce+x` caen; `bernoreply` o `bouncer` no.
const LOCAL_AUTOMATICO =
  /(^|[._+-])(no[-_.]?reply\d*|do[-_.]?not[-_.]?reply\d*|auto[-_.]?reply|n(?:o|ao)[-_.]?responder|mailer[-_.]?daemon|postmaster|bounces?|notifications?)([._+-]|$)/i;
const MAX_LINEA = 78;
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

/** Decodifica encoded-words RFC 2047 (B/Q). Las inválidas quedan literales. */
function decodificarPalabras(texto: string): string {
  const palabra = "=\\?[^?\\s]+\\?[BbQq]\\?[^?\\s]*\\?=";
  const unido = texto.replace(new RegExp(`(${palabra})\\s+(?=${palabra})`, "g"), "$1");
  return unido.replace(/=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/g, (m, charset: string, enc: string, txt: string) => {
    try {
      const bytes =
        enc.toUpperCase() === "B"
          ? Buffer.from(txt, "base64")
          : Buffer.from(
              txt.replace(/_/g, " ").replace(/=([0-9A-Fa-f]{2})/g, (_x, hex: string) => String.fromCharCode(parseInt(hex, 16))),
              "latin1",
            );
      return new TextDecoder(charset, { fatal: true }).decode(bytes);
    } catch {
      return m;
    }
  });
}

/** Asunto visible de la respuesta (sin encoded-word ni folding). */
export function asuntoVisibleRebote(original: string | null): string {
  const limpio = Array.from(colapsar(decodificarPalabras(original ?? ""))).slice(0, MAX_ASUNTO).join("").trim();
  const base = limpio === "" ? "(sin asunto)" : limpio;
  return /^re:/i.test(base) ? base : `Re: ${base}`;
}

/** Asunto de la respuesta: sin CR/LF ni control, truncado, y encoded-word UTF-8 si no es ASCII. */
function codificarAsunto(original: string | null): string {
  const completo = asuntoVisibleRebote(original);
  if (/^[\x20-\x7e]*$/.test(completo)) return plegarAscii(completo);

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

/** Pliega un asunto ASCII en espacios para que ninguna línea del header pase de ~78 columnas. */
function plegarAscii(valor: string): string {
  const [primera = "", ...resto] = valor.split(" ");
  const lineas: string[] = [];
  let linea = `Subject: ${primera}`;
  for (const w of resto) {
    if (linea.length + 1 + w.length > MAX_LINEA) {
      lineas.push(linea);
      linea = ` ${w}`;
    } else {
      linea += ` ${w}`;
    }
  }
  lineas.push(linea);
  return lineas.join("\r\n").slice("Subject: ".length);
}

/** Forma canónica de un buzón para comparar: sin +tag; en gmail.com/googlemail.com además sin puntos. */
function canonicoBuzon(email: string): string {
  const e = email.trim().toLowerCase();
  const at = e.lastIndexOf("@");
  let local = e.slice(0, at).split("+")[0]!;
  let dominio = e.slice(at + 1);
  if (dominio === "gmail.com" || dominio === "googlemail.com") {
    local = local.replace(/\./g, "");
    dominio = "gmail.com";
  }
  return `${local}@${dominio}`;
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
 *
 * Defensa en profundidad (además del Gate):
 *  - Destino y Message-ID/References deben ser ASCII imprimible (`[\x21-\x7e]`); NUL, controles, U+0085 y no-ASCII se rechazan (destino) u omiten (ids).
 *  - Se lanza si el destino es la propia casilla (incluye alias +tag y, en gmail.com/googlemail.com, variantes con puntos)
 *    o una dirección automática (no-reply, do-not-reply, mailer-daemon, postmaster, bounce(s), notification(s)), detectada
 *    por tokens delimitados por . _ + - para no dar falsos positivos tipo `bernoreply`.
 *  - El asunto entrante se decodifica (RFC 2047), se sanea, se trunca y se re-codifica; los ASCII largos se pliegan a ~78 columnas.
 */
export function componerRebote(e: EntradaRebote): RespuestaSaliente {
  const causal: string = e.causal;
  if (causal === "remitente_no_verificado") {
    throw new Error("No se responde a remitentes no verificados (remitente_no_verificado): riesgo de backscatter");
  }
  const para = extraerEmail(e.from);
  if (!para || !ASCII_IMPRIMIBLE.test(para) || !EMAIL_ESTRICTO.test(para)) {
    throw new DestinatarioNoRespondibleError("No se pudo determinar un destinatario único y válido desde el From original", "invalido");
  }
  const desde = e.casillaPropia.trim();
  if (!EMAIL_ESTRICTO.test(desde)) throw new Error("casillaPropia inválida");
  if (canonicoBuzon(para) === canonicoBuzon(desde)) throw new DestinatarioNoRespondibleError("No se responde a la propia casilla (riesgo de loop)", "propia_casilla");
  if (LOCAL_AUTOMATICO.test(para.slice(0, para.lastIndexOf("@")))) {
    throw new DestinatarioNoRespondibleError("No se responde a direcciones automáticas (mailer-daemon, postmaster, no-reply)", "automatico");
  }

  const cuerpo = cuerpoVisibleRebote(e.causal, e.contactoSoporte).replace(/\n/g, "\r\n");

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

export type VistaPreviaRebote = {
  destinatario: string;
  asunto: string;
  cuerpo: string;
};

function cuerpoVisibleRebote(causal: CausalRebotable, contactoSoporte?: string): string {
  const contacto = colapsar(contactoSoporte ?? "").slice(0, 200);
  return [
    ...cuerpoPorCausal(causal),
    "",
    "Si necesitás enviar facturas, comunicate con la persona o el área que administra tu relación con el grupo para que revisen tu habilitación.",
    ...(contacto ? ["", `Contacto: ${contacto}`] : []),
    "",
    "Este mensaje fue generado automáticamente.",
    "",
  ].join("\n");
}

/**
 * Texto que se le respondería al remitente, sin armar el MIME ni enviar nada.
 * Sirve para persistir la vista previa en dry-run y para reconstruir filas viejas.
 */
export function vistaPreviaRebote(e: {
  causal: Causal;
  from: string;
  asunto: string | null;
  contactoSoporte?: string;
}): VistaPreviaRebote {
  if (e.causal === "remitente_no_verificado") {
    throw new Error("No se responde a remitentes no verificados (remitente_no_verificado): riesgo de backscatter");
  }
  const para = extraerEmail(e.from);
  if (!para || !ASCII_IMPRIMIBLE.test(para) || !EMAIL_ESTRICTO.test(para)) {
    throw new DestinatarioNoRespondibleError("No se pudo determinar un destinatario único y válido desde el From original", "invalido");
  }
  if (LOCAL_AUTOMATICO.test(para.slice(0, para.lastIndexOf("@")))) {
    throw new DestinatarioNoRespondibleError("No se responde a direcciones automáticas (mailer-daemon, postmaster, no-reply)", "automatico");
  }
  return {
    destinatario: para,
    asunto: asuntoVisibleRebote(e.asunto),
    cuerpo: cuerpoVisibleRebote(e.causal, e.contactoSoporte),
  };
}

/** Decodifica el `raw` de `componerRebote` a destinatario, asunto y cuerpo legibles. */
export function decodificarVistaPrevia(raw: string): VistaPreviaRebote {
  const rawMsg = Buffer.from(raw, "base64url").toString("utf8");
  const corte = rawMsg.indexOf("\r\n\r\n");
  if (corte < 0) throw new Error("rebote ilegible: falta el cuerpo");
  const headers = rawMsg.slice(0, corte).split("\r\n");
  const valor = (nombre: string) => {
    const i = headers.findIndex((h) => h.toLowerCase().startsWith(nombre.toLowerCase() + ":"));
    if (i < 0) return "";
    let v = headers[i]!.slice(nombre.length + 1).trim();
    for (let j = i + 1; j < headers.length && /^[ \t]/.test(headers[j]!); j++) v += headers[j];
    return v.replace(/\?=\s+=\?/g, "?==?").replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g, (_m, b64: string) =>
      Buffer.from(b64, "base64").toString("utf8"),
    );
  };
  const cuerpo = Buffer.from(rawMsg.slice(corte + 4).replace(/\r\n/g, ""), "base64").toString("utf8").replace(/\r\n/g, "\n");
  return { destinatario: valor("To"), asunto: valor("Subject"), cuerpo };
}
