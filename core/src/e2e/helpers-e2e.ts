import { procesarMensaje } from "../gate/procesar-mensaje.js";
import type { EntradaMaestro } from "../gate/evaluar-remitente.js";
import { crearGmailPort, type GmailClientMinimo } from "../gmail/adapter.js";
import type { MensajeApi, PartePayloadApi } from "../gmail/mapear-mensaje.js";
import type { MensajeGmail } from "../gmail/port.js";
import { crearExtraccion } from "../extraccion/crear-extraccion.js";
import type { ClienteExtraccion } from "../extraccion/extraer.js";
import type { FacturaExtraida } from "../extraccion/schema.js";
import { crearFacturasRepoMemoria, type FacturasRepoMemoria } from "../facturas/repo-memoria.js";
import { crearMensajesRepoMemoria, type MensajesRepoMemoria } from "../mensajes/repo-memoria.js";
import { crearPoller, type Agenda, type ResultadoCiclo } from "../poller/poller.js";

export const TENANT = "tenant-1";
export const T0 = Date.UTC(2026, 2, 10, 12, 0, 0); // instante de arranque
export const SEG = 1000;
export const HORA = 3600 * SEG;
export const CASILLA = "facturas@rochester.example";
export const AUTHSERV = "mx.google.com";

// ─── Fábrica de mensajes realistas (forma de `users.messages.get` con format=full) ───────────────────

/** Valor de `Authentication-Results` como lo agrega Gmail (con comentarios entre paréntesis y todo). */
export function authResults(dominio: string, dmarc: "pass" | "fail" = "pass", authserv = AUTHSERV): string {
  const dk = dmarc === "pass" ? "pass" : "fail";
  return (
    `${authserv}; ` +
    `dkim=${dk} header.i=@${dominio} header.s=selector1 header.b=Ab12Cd34; ` +
    `spf=${dk} (google.com: domain of billing@${dominio} designates 209.85.220.41 as permitted sender) smtp.mailfrom=billing@${dominio}; ` +
    `dmarc=${dmarc} (p=REJECT sp=REJECT dis=NONE) header.from=${dominio}`
  );
}

export type EspecMensaje = {
  id: string;
  ms: number;
  /** Header From completo, ej. `"Ana" <ana@prov.com>`. */
  from: string;
  asunto?: string;
  messageId?: string;
  /** undefined = Authentication-Results de mx.google.com con dmarc=pass; null = sin ese header; string = valor literal. */
  auth?: string | null;
  /** Reemplaza el Return-Path (default `<mail del From>`). */
  returnPath?: string;
  /** Headers extra (se agregan antes del From, como los de un MTA). */
  extra?: [string, string][];
  /** Agrega una parte PDF con attachmentId. */
  pdf?: { nombre: string; attachmentId: string; tamano?: number };
  /** Agrega varias partes PDF (además de `pdf`). */
  pdfs?: { nombre: string; attachmentId: string; tamano?: number }[];
};

const mailDe = (from: string): string => /<([^>]+)>/.exec(from)?.[1] ?? from.trim();

export function mensajeApi(e: EspecMensaje): MensajeApi {
  const mail = mailDe(e.from);
  const dominio = mail.split("@")[1] ?? "prov.com";
  const hs: [string, string][] = [
    ["Delivered-To", CASILLA],
    ["Received", `by 2002:a05:6a20:1234:b0:1a3:5f6c:9d8e with SMTP id abc123csp123456pxf; Tue, 10 Mar 2026 12:00:05 -0700 (PDT)`],
    ["ARC-Authentication-Results", `i=1; ${AUTHSERV}; dmarc=pass header.from=${dominio}`],
    ...(e.auth === null ? [] : ([["Authentication-Results", e.auth ?? authResults(dominio)]] as [string, string][])),
    ["Return-Path", e.returnPath ?? `<${mail}>`],
    ...(e.extra ?? []),
    ["From", e.from],
    ["To", `Facturas Rochester <${CASILLA}>`],
    ["Subject", e.asunto ?? "Factura marzo"],
    ["Message-ID", e.messageId ?? `<${e.id}.CAF3x9k=@mail.${dominio}>`],
    ["Date", new Date(e.ms).toUTCString()],
    ["MIME-Version", "1.0"],
    ["Content-Type", 'multipart/mixed; boundary="000000000000abc"'],
  ];
  const texto = (mime: string, s: string): PartePayloadApi => ({
    partId: "0.0",
    mimeType: mime,
    filename: "",
    headers: [{ name: "Content-Type", value: `${mime}; charset="UTF-8"` }],
    body: { size: s.length, data: Buffer.from(s).toString("base64url") },
  });
  const partes: PartePayloadApi[] = [
    {
      partId: "0",
      mimeType: "multipart/alternative",
      filename: "",
      headers: [{ name: "Content-Type", value: 'multipart/alternative; boundary="000000000000def"' }],
      body: { size: 0 },
      parts: [texto("text/plain", "Adjunto la factura.\r\n"), texto("text/html", "<div>Adjunto la factura.</div>")],
    },
  ];
  [...(e.pdf ? [e.pdf] : []), ...(e.pdfs ?? [])].forEach((pdf, i) => {
    partes.push({
      partId: String(i + 1),
      mimeType: "application/pdf",
      filename: pdf.nombre,
      headers: [
        { name: "Content-Type", value: `application/pdf; name="${pdf.nombre}"` },
        { name: "Content-Disposition", value: `attachment; filename="${pdf.nombre}"` },
        { name: "Content-Transfer-Encoding", value: "base64" },
        { name: "X-Attachment-Id", value: "f_abc" },
      ],
      body: { attachmentId: pdf.attachmentId, size: pdf.tamano ?? 48_213 },
    });
  });
  return {
    id: e.id,
    threadId: `th-${e.id}`,
    internalDate: String(e.ms),
    payload: {
      partId: "",
      mimeType: "multipart/mixed",
      filename: "",
      headers: hs.map(([name, value]) => ({ name, value })),
      body: { size: 0 },
      parts: partes,
    },
  };
}

// ─── Gmail falso: buzón en memoria detrás de la interfaz mínima de googleapis ────────────────────────

export type Enviado = { threadId?: string; raw: string };

export function crearGmailFalso() {
  const buzon: { ms: number; api: MensajeApi }[] = [];
  const enviados: Enviado[] = [];
  const getCalls = new Map<string, number>();
  let listCalls = 0;
  let intentosEnvio = 0;
  let descargasAdjuntos = 0;
  /** Contenido de los adjuntos por attachmentId (lo que devuelve `attachments.get`). */
  const archivos = new Map<string, Buffer>();
  const control = {
    /** Si está seteado, `list` lanza esto (persistente hasta que se limpie). */
    errorList: null as unknown,
    /** Cola de errores: cada `send` consume uno (si hay) y falla con él. */
    erroresEnvio: [] as unknown[],
  };

  const client: GmailClientMinimo = {
    users: {
      messages: {
        async list(p) {
          listCalls++;
          if (control.errorList) throw control.errorList;
          const a = Number(/after:(\d+)/.exec(p.q ?? "")?.[1] ?? 0);
          const b = Number(/before:(\d+)/.exec(p.q ?? "")?.[1] ?? Infinity);
          const todos = buzon.filter((m) => Math.floor(m.ms / SEG) >= a && Math.floor(m.ms / SEG) <= b).sort((x, y) => y.ms - x.ms);
          const off = Number(p.pageToken ?? 0);
          const size = p.maxResults ?? 100;
          return {
            data: {
              messages: todos.slice(off, off + size).map((m) => ({ id: m.api.id })),
              nextPageToken: off + size < todos.length ? String(off + size) : null,
            },
          };
        },
        async get(p) {
          getCalls.set(p.id, (getCalls.get(p.id) ?? 0) + 1);
          const m = buzon.find((x) => x.api.id === p.id);
          if (!m) throw Object.assign(new Error("Requested entity was not found."), { code: 404, response: { status: 404 } });
          return { data: m.api };
        },
        async send(p) {
          intentosEnvio++;
          const falla = control.erroresEnvio.shift();
          if (falla) throw falla;
          enviados.push({ threadId: p.requestBody.threadId, raw: p.requestBody.raw });
          return { data: { id: `sent-${enviados.length}` } };
        },
        attachments: {
          async get(p) {
            descargasAdjuntos++;
            const b = archivos.get(p.id);
            if (!b) return { data: {} };
            return { data: { data: b.toString("base64url") } };
          },
        },
      },
    },
  };

  return {
    client,
    control,
    enviados,
    getCalls,
    listCalls: () => listCalls,
    intentosEnvio: () => intentosEnvio,
    archivos,
    /** Cuántas veces se llamó a `attachments.get` (descargas reales de adjuntos). */
    descargasAdjuntos: () => descargasAdjuntos,
    /** Deposita un mensaje en INBOX. */
    recibir: (e: EspecMensaje) => buzon.push({ ms: e.ms, api: mensajeApi(e) }),
  };
}

// ─── Utilidades de errores tal como los arma googleapis/gaxios ───────────────────────────────────────

export const errorHttp = (status: number, msg: string) =>
  Object.assign(new Error(msg), { code: status, response: { status, data: { error: { code: status, message: msg } } } });

export const errorInvalidGrant = () =>
  Object.assign(new Error("invalid_grant"), {
    response: { status: 400, data: { error: "invalid_grant", error_description: "Token has been expired or revoked." } },
  });

// ─── Decodificación del RFC 2822 que recibe `send` ───────────────────────────────────────────────────

export function decodificarRaw(raw: string) {
  const texto = Buffer.from(raw, "base64url").toString("utf8");
  const corte = texto.indexOf("\r\n\r\n");
  const cabecera = texto.slice(0, corte);
  const cuerpoB64 = texto.slice(corte + 4);
  const headers = new Map<string, string>();
  for (const linea of cabecera.replace(/\r\n[ \t]+/g, " ").split("\r\n")) {
    const i = linea.indexOf(":");
    headers.set(linea.slice(0, i).toLowerCase(), linea.slice(i + 1).trim());
  }
  const cuerpo = Buffer.from(cuerpoB64.replace(/\s+/g, ""), "base64").toString("utf8");
  return { texto, headers, cuerpo };
}

// ─── Harness: Gmail falso -> crearGmailPort -> crearPoller -> procesarMensaje -> repo en memoria ─────

// ─── IA falsa + facturas para la extracción ──────────────────────────────────────────────────────────

const conDv = (b: string) => {
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const s = pesos.reduce((a, p, i) => a + p * Number(b[i]), 0);
  const dv = 11 - (s % 11);
  return `${b}${dv === 11 ? 0 : dv}`;
};
export const CUIT_EMISOR = conDv("2012345678");
export const CUIT_RECEPTOR = conDv("3071234567");

/** Factura extraída plausible (sumas cerradas, CUIT válidos). `n` diferencia número y CAE (clave de dedup). */
export function facturaFake(n: number, o: { total?: number; es?: boolean } = {}): FacturaExtraida {
  return {
    es_comprobante: o.es ?? true,
    tipo: "factura",
    letra: "A",
    punto_venta: "00004",
    numero: String(n).padStart(8, "0"),
    fecha_emision: "2026-03-05",
    fecha_vencimiento_pago: null,
    emisor: { cuit: CUIT_EMISOR, razon_social: "Proveedor Acme SA" },
    receptor: { cuit: CUIT_RECEPTOR, razon_social: "Rochester" },
    cae: String(n).padStart(14, "7"),
    cae_vencimiento: null,
    moneda: "ARS",
    importes: { neto_gravado: 100, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: o.total ?? 121 },
    alicuotas: [],
    observaciones: [],
  };
}

/** Error con la forma del SDK de Anthropic (nombre de clase + status), como lo clasifica `clasificarError`. */
export const errorAnthropic = (status: number, name: string) => Object.assign(new Error("error del proveedor (cuerpo con datos)"), { name, status });

/**
 * Cliente de Anthropic falso: `messages.parse` decodifica el archivo que recibe (el PDF falso es `%PDF-<tag>`) y responde
 * lo configurado para ese tag: facturas (respuesta válida con `usage`) o un Error para lanzar. Cuenta las llamadas.
 */
export function crearIaFalsa() {
  const respuestas = new Map<string, FacturaExtraida[] | Error>();
  const llamadas: string[] = [];
  const client = {
    messages: {
      async parse(params: { messages: { content: { type: string; source?: { data: string } }[] }[] }) {
        const bloque = params.messages[0]!.content.find((c) => c.source);
        const tag = Buffer.from(bloque!.source!.data, "base64").toString("latin1").replace(/^%PDF-/, "");
        llamadas.push(tag);
        const r = respuestas.get(tag);
        if (r instanceof Error) throw r;
        if (!r) throw new Error(`IA falsa: sin respuesta para ${tag}`);
        return {
          stop_reason: "end_turn",
          stop_details: null,
          parsed_output: { facturas: r },
          model: "modelo-falso",
          usage: { input_tokens: 100, output_tokens: 20 },
        };
      },
    },
  } as unknown as ClienteExtraccion;
  return { client, respuestas, llamadas };
}

export type OpcionesFlujo = {
  /** Enciende la extracción (equivale a EXTRACCION_ENABLED=true) con IA y repo de facturas falsos. */
  extraccion?: { maxAdjuntos?: number; maxBytes?: number } | true;
  maestro?: EntradaMaestro[];
  dryRun?: boolean;
  tamanoLote?: number;
  cooldownHoras?: number;
  authservId?: string;
  /** Simula un REINICIO del proceso: repos (la "DB"), Gmail falso e IA falsa se comparten; caché, escalador y poller son nuevos. */
  reutilizar?: {
    repo: MensajesRepoMemoria;
    gmail: ReturnType<typeof crearGmailFalso>;
    ia: ReturnType<typeof crearIaFalsa>;
    facturas: FacturasRepoMemoria;
    reloj(): number;
  };
};

export const MAESTRO_DEFAULT: EntradaMaestro[] = [
  { email: "ana@prov.com", activo: true },
  { email: "luis@otroprov.com.ar", activo: true },
  { email: "baja@prov.com", activo: false },
];

export function montarFlujo(o: OpcionesFlujo = {}) {
  const previo = o.reutilizar;
  let reloj = previo?.reloj() ?? T0;
  const ahora = () => new Date(reloj);
  const gmailFalso = previo?.gmail ?? crearGmailFalso();
  const gmail = crearGmailPort(gmailFalso.client, ahora);
  const repo =
    previo?.repo ??
    crearMensajesRepoMemoria({
      tenants: { rochester: TENANT },
      maestro: { [TENANT]: o.maestro ?? MAESTRO_DEFAULT },
    });

  const ia = previo?.ia ?? crearIaFalsa();
  const facturas = previo?.facturas ?? crearFacturasRepoMemoria({ empresas: { [TENANT]: [] } });

  const logs = { info: [] as object[], warn: [] as object[], error: [] as object[] };
  const log = {
    info: (x: object, msg?: string) => void logs.info.push({ ...x, msg }),
    warn: (x: object, msg?: string) => void logs.warn.push({ ...x, msg }),
    error: (x: object, msg?: string) => void logs.error.push({ ...x, msg }),
  };

  /** Lo que realmente llegó al Gate (ya mapeado por el adapter), en orden. */
  const vistos: MensajeGmail[] = [];
  const agenda: Agenda = { programar: () => () => {} }; // sin timers reales: los ciclos se disparan a mano
  const ext =
    o.extraccion === undefined
      ? undefined
      : crearExtraccion({
          client: ia.client,
          modelo: "modelo-falso",
          limites: { maxAdjuntos: (o.extraccion === true ? undefined : o.extraccion.maxAdjuntos) ?? 10, maxBytes: (o.extraccion === true ? undefined : o.extraccion.maxBytes) ?? 10_485_760 },
          gmail,
          facturas,
          ahora,
          log,
        });

  const poller = crearPoller({
    gmail,
    repo,
    tenantId: TENANT,
    intervaloMs: 60_000,
    tamanoLote: o.tamanoLote,
    ahora,
    log,
    agenda,
    azar: () => 0.5,
    procesar: async (msg) => {
      vistos.push(msg);
      return procesarMensaje(msg, {
        tenantId: TENANT,
        maestro: await repo.cargarMaestro(TENANT),
        casillaPropia: CASILLA,
        authservId: o.authservId ?? AUTHSERV,
        cooldownHoras: o.cooldownHoras ?? 24,
        ahora,
        dryRun: o.dryRun ?? false,
        repo,
        enviar: (r) => gmail.enviar(r),
        ...(ext ? { extraccion: ext } : {}),
        log,
      });
    },
  });

  return {
    poller,
    repo,
    gmail: gmailFalso,
    ia,
    facturas,
    /** Adjunta un PDF falso al buzón: su contenido es `%PDF-<attachmentId>` y la IA responde `facturasIa` (o lanza el Error). */
    pdf(attachmentId: string, facturasIa: FacturaExtraida[] | Error) {
      gmailFalso.archivos.set(attachmentId, Buffer.from(`%PDF-${attachmentId}`));
      ia.respuestas.set(attachmentId, facturasIa);
      return { nombre: `${attachmentId}.pdf`, attachmentId };
    },
    logs,
    vistos,
    avanzar: (ms: number) => void (reloj += ms),
    reloj: () => reloj,
    /** Primer ciclo: siembra el cursor con el instante de arranque (no se escanea historial). */
    sembrar: () => poller.cicloUnico(),
    /** Ciclos hasta que no haya más trabajo inmediato. Devuelve todos los resultados. */
    async drenar(max = 20): Promise<ResultadoCiclo[]> {
      const rs: ResultadoCiclo[] = [];
      do {
        rs.push(await poller.cicloUnico());
      } while (rs.at(-1)!.hayMas && rs.length < max);
      return rs;
    },
  };
}
