import { procesarMensaje } from "../gate/procesar-mensaje.js";
import type { EntradaMaestro } from "../gate/evaluar-remitente.js";
import { crearGmailPort, type GmailClientMinimo } from "../gmail/adapter.js";
import type { MensajeApi, PartePayloadApi } from "../gmail/mapear-mensaje.js";
import type { MensajeGmail } from "../gmail/port.js";
import { crearMensajesRepoMemoria } from "../mensajes/repo-memoria.js";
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
  if (e.pdf) {
    partes.push({
      partId: "1",
      mimeType: "application/pdf",
      filename: e.pdf.nombre,
      headers: [
        { name: "Content-Type", value: `application/pdf; name="${e.pdf.nombre}"` },
        { name: "Content-Disposition", value: `attachment; filename="${e.pdf.nombre}"` },
        { name: "Content-Transfer-Encoding", value: "base64" },
        { name: "X-Attachment-Id", value: "f_abc" },
      ],
      body: { attachmentId: e.pdf.attachmentId, size: e.pdf.tamano ?? 48_213 },
    });
  }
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
        attachments: { get: async () => ({ data: {} }) },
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

export type OpcionesFlujo = {
  maestro?: EntradaMaestro[];
  dryRun?: boolean;
  tamanoLote?: number;
  cooldownHoras?: number;
  authservId?: string;
};

export const MAESTRO_DEFAULT: EntradaMaestro[] = [
  { email: "ana@prov.com", activo: true },
  { email: "luis@otroprov.com.ar", activo: true },
  { email: "baja@prov.com", activo: false },
];

export function montarFlujo(o: OpcionesFlujo = {}) {
  let reloj = T0;
  const ahora = () => new Date(reloj);
  const gmailFalso = crearGmailFalso();
  const gmail = crearGmailPort(gmailFalso.client, ahora);
  const repo = crearMensajesRepoMemoria({
    tenants: { rochester: TENANT },
    maestro: { [TENANT]: o.maestro ?? MAESTRO_DEFAULT },
  });

  const logs = { info: [] as object[], warn: [] as object[], error: [] as object[] };
  const log = {
    info: (x: object, msg?: string) => void logs.info.push({ ...x, msg }),
    warn: (x: object, msg?: string) => void logs.warn.push({ ...x, msg }),
    error: (x: object, msg?: string) => void logs.error.push({ ...x, msg }),
  };

  /** Lo que realmente llegó al Gate (ya mapeado por el adapter), en orden. */
  const vistos: MensajeGmail[] = [];
  const agenda: Agenda = { programar: () => () => {} }; // sin timers reales: los ciclos se disparan a mano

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
        log,
      });
    },
  });

  return {
    poller,
    repo,
    gmail: gmailFalso,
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
