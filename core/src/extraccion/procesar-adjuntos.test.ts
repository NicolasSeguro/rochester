import { describe, expect, it } from "vitest";
import { crearFacturasRepoMemoria } from "../facturas/repo-memoria.js";
import { AdjuntoCorruptoError, AdjuntoDemasiadoGrandeError, type AdjuntoGmail, type MensajeGmail } from "../gmail/port.js";
import { MAX_BYTES_IMAGEN } from "../gmail/seleccionar-adjuntos.js";
import { crearCacheExtraccion } from "./cache-extraccion.js";
import { crearEscaladorRequestInvalida } from "./escalador-request-invalida.js";
import { ExtraccionInvalidaError, type MediaTypeExtraible, type ResultadoExtraccion } from "./extraer.js";
import { procesarAdjuntosDeMensaje } from "./procesar-adjuntos.js";
import type { FacturaExtraida } from "./schema.js";
import { cuitValido } from "./verificar.js";

const AHORA = new Date("2026-03-10T12:00:00.000Z");
const TENANT = "tenant-1";
const ROW = "row-1";
const NOMBRE_SECRETO = "Factura-Secreta-Acme.pdf";

const conDv = (b: string) => {
  const pesos = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const s = pesos.reduce((a, p, i) => a + p * Number(b[i]), 0);
  let dv = 11 - (s % 11);
  if (dv === 11) dv = 0;
  return `${b}${dv}`;
};
const CUIT_EMISOR = conDv("2012345678");
const CUIT_RECEPTOR = conDv("3071234567");

function factura(o: { numero?: string; cae?: string; total?: number; neto?: number; iva?: number; es?: boolean } = {}): FacturaExtraida {
  const neto = o.neto ?? 100;
  const iva = o.iva ?? 21;
  return {
    es_comprobante: o.es ?? true,
    tipo: "factura",
    letra: "A",
    punto_venta: "00004",
    numero: o.numero ?? "00000001",
    fecha_emision: "2026-03-05",
    fecha_vencimiento_pago: null,
    emisor: { cuit: CUIT_EMISOR, razon_social: "Proveedor Acme SA" },
    receptor: { cuit: CUIT_RECEPTOR, razon_social: "Rochester" },
    cae: o.cae ?? "12345678901234",
    cae_vencimiento: null,
    moneda: "ARS",
    importes: { neto_gravado: neto, no_gravado: null, exento: null, iva_total: iva, otros_tributos: null, total: o.total ?? neto + iva },
    alicuotas: [],
    observaciones: [],
  };
}

const resultado = (fs: FacturaExtraida[], tokens = 10): ResultadoExtraccion => ({
  lote: { facturas: fs },
  modelo: "m",
  tokensEntrada: tokens,
  tokensSalida: tokens / 2,
});

const adjunto = (id: string, o: Partial<AdjuntoGmail> = {}): AdjuntoGmail => ({
  nombre: NOMBRE_SECRETO,
  mimeType: "application/pdf",
  attachmentId: id,
  data: null,
  contentId: null,
  inline: false,
  tamano: 1000,
  ...o,
});

const mensaje = (id: string, adjuntos: AdjuntoGmail[]): MensajeGmail => ({
  id,
  threadId: `th-${id}`,
  headers: [],
  asunto: "Factura secreta",
  from: "Ana <ana@prov.com>",
  adjuntos,
  fechaInterna: AHORA,
  omitidas: 0,
});

const pdf = (tag: string) => Buffer.from(`%PDF-${tag}`);
const err = (name: string, status: number) => Object.assign(new Error("boom con datos del documento"), { name, status });

function montar(o: { maxAdjuntos?: number; maxBytes?: number; empresas?: { id: string; cuit: string | null }[]; semillaRepo?: ReturnType<typeof crearFacturasRepoMemoria> } = {}) {
  const descargas: string[] = [];
  const llamadasIA: string[] = [];
  const tiposIA: string[] = [];
  const optsDescarga: { maxBytes: number }[] = [];
  const bytesPorId = new Map<string, Buffer | Error>();
  const ia = new Map<string, ResultadoExtraccion | Error>();
  let enVuelo = 0;
  let maxEnVuelo = 0;
  const logs: { nivel: string; x: Record<string, unknown>; msg?: string }[] = [];
  const log = {
    info: (x: object, msg?: string) => void logs.push({ nivel: "info", x: x as Record<string, unknown>, msg }),
    warn: (x: object, msg?: string) => void logs.push({ nivel: "warn", x: x as Record<string, unknown>, msg }),
    error: (x: object, msg?: string) => void logs.push({ nivel: "error", x: x as Record<string, unknown>, msg }),
  };
  const repo = o.semillaRepo ?? crearFacturasRepoMemoria({ empresas: { [TENANT]: o.empresas ?? [] } });
  const cache = crearCacheExtraccion({ ahora: () => AHORA });
  const escalador = crearEscaladorRequestInvalida();
  const llamadasGuardar: number[] = [];
  const facturas = {
    cargarEmpresas: repo.cargarEmpresas,
    cargarProveedores: repo.cargarProveedores,
    existeCae: repo.existeCae,
    facturasDeMensaje: repo.facturasDeMensaje,
    guardarFacturasDeMensaje: async (...a: Parameters<typeof repo.guardarFacturasDeMensaje>) => {
      llamadasGuardar.push(a[2].length);
      return repo.guardarFacturasDeMensaje(...a);
    },
  };
  const deps = {
    gmail: {
      async descargarAdjunto(messageId: string, a: AdjuntoGmail, opts: { maxBytes: number }) {
        descargas.push(`${messageId}:${a.attachmentId}`);
        optsDescarga.push(opts);
        const r = bytesPorId.get(a.attachmentId ?? "");
        if (r instanceof Error) throw r;
        if (!r) throw new Error("no está en el fake");
        return r;
      },
    },
    async extraer(bytes: Buffer, mediaType: MediaTypeExtraible) {
      const tag = bytes.toString("latin1");
      llamadasIA.push(tag);
      tiposIA.push(mediaType);
      enVuelo++;
      maxEnVuelo = Math.max(maxEnVuelo, enVuelo);
      try {
        await Promise.resolve();
        const r = ia.get(tag);
        if (r instanceof Error) throw r;
        if (!r) throw new Error("sin respuesta de IA configurada");
        return r;
      } finally {
        enVuelo--;
      }
    },
    facturas,
    ahora: () => AHORA,
    limites: { maxAdjuntos: o.maxAdjuntos ?? 10, maxBytes: o.maxBytes ?? 10_485_760 },
    cache,
    escalador,
    log,
  };
  /** Registra un adjunto PDF: bytes, y respuesta de la IA (resultado o error). */
  const dar = (id: string, r: ResultadoExtraccion | Error) => {
    bytesPorId.set(id, pdf(id));
    ia.set(`%PDF-${id}`, r);
  };
  const correr = (msg: MensajeGmail, mensajeId = ROW) => procesarAdjuntosDeMensaje({ tenantId: TENANT, mensajeId, msg }, deps);
  return { deps, repo, cache, logs, descargas, llamadasIA, tiposIA, optsDescarga, bytesPorId, ia, dar, correr, llamadasGuardar, maxEnVuelo: () => maxEnVuelo };
}

describe("procesarAdjuntosDeMensaje: caminos felices", () => {
  it("un PDF con una factura: ok, persiste en_espera, suma tokens y pasa los límites de descarga", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()], 100));
    const r = await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(r.resultado).toBe("ok");
    expect(r.resumen).toMatchObject({
      adjuntos: 1,
      elegidos: 1,
      comprobantes: 1,
      noComprobantes: 0,
      facturasInsertadas: 1,
      duplicadas: 0,
      yaPersistido: false,
      tokensEntrada: 100,
      tokensSalida: 50,
      omitidosPorRazon: {},
      fallosPorRazon: {},
    });
    const filas = m.repo.filas();
    expect(filas).toHaveLength(1);
    expect(filas[0]).toMatchObject({ estado: "en_espera", causal: "pendiente_validacion_cqr", mensajeId: ROW, canal: "email", remitente: "ana@prov.com", tenantId: TENANT });
    expect(m.optsDescarga[0]).toEqual({ maxBytes: 10_485_760 });
    expect(m.tiposIA).toEqual(["application/pdf"]);
  });

  it("varios adjuntos: se procesan en secuencia (nunca en paralelo) y se persisten en UNA sola llamada", async () => {
    const m = montar();
    m.dar("a1", resultado([factura({ numero: "00000001", cae: "11111111111111" })], 10));
    m.dar("a2", resultado([factura({ numero: "00000002", cae: "22222222222222" }), factura({ numero: "00000003", cae: "33333333333333" })], 20));
    m.dar("a3", resultado([factura({ numero: "00000004", cae: "44444444444444" })], 30));
    const r = await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2"), adjunto("a3")]));
    expect(r.resultado).toBe("ok");
    expect(r.resumen.facturasInsertadas).toBe(4);
    expect(r.resumen.tokensEntrada).toBe(60);
    expect(m.maxEnVuelo()).toBe(1);
    expect(m.llamadasGuardar).toEqual([4]);
    expect(m.descargas).toEqual(["g1:a1", "g1:a2", "g1:a3"]);
  });

  it("nunca produce 'autorizada': solo en_espera o rechazada", async () => {
    const m = montar();
    m.dar("a1", resultado([factura(), factura({ numero: "00000002", cae: "22222222222222", total: 999 })]));
    await m.correr(mensaje("g1", [adjunto("a1")]));
    const estados = m.repo.filas().map((f) => f.estado).sort();
    expect(estados).toEqual(["en_espera", "rechazada"]);
  });

  it("controles: suma rota => rechazada con causal que nombra el control", async () => {
    const m = montar();
    m.dar("a1", resultado([factura({ total: 999 })]));
    await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(m.repo.filas()[0]).toMatchObject({ estado: "rechazada", causal: "sumas" });
  });

  it("ctx: empresa por CUIT receptor, CAE repetido contra otro mensaje y fecha del reloj inyectado", async () => {
    const m = montar({ empresas: [{ id: "emp-1", cuit: CUIT_RECEPTOR }] });
    m.dar("a1", resultado([factura({ numero: "00000001", cae: "55555555555555" })]));
    m.dar("b1", resultado([factura({ numero: "00000002", cae: "55555555555555" })]));
    await m.correr(mensaje("g1", [adjunto("a1")]), "row-1");
    await m.correr(mensaje("g2", [adjunto("b1")]), "row-2");
    const [f1, f2] = m.repo.filas();
    expect(f1!.empresaId).toBe("emp-1");
    expect(f1!.controles.find((c) => c.nombre === "cae_repetido")!.resultado).toBe("ok");
    expect(f2!.controles.find((c) => c.nombre === "cae_repetido")!.resultado).toBe("warn");
    expect(f2!.controles.find((c) => c.nombre === "datos_comprobante")!.resultado).toBe("ok");
  });

  it("duplicados dentro del mismo mail: se conserva la primera y se cuenta la duplicada", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()]));
    m.dar("a2", resultado([factura()]));
    const r = await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2")]));
    expect(r.resumen).toMatchObject({ comprobantes: 2, facturasInsertadas: 1, duplicadas: 1 });
    expect(m.repo.filas()).toHaveLength(1);
  });
});

describe("procesarAdjuntosDeMensaje: resultados vacíos y parciales (nunca 'error')", () => {
  it("sin adjuntos: sin_adjuntos, cero descargas, cero IA", async () => {
    const m = montar();
    const r = await m.correr(mensaje("g1", []));
    expect(r.resultado).toBe("sin_adjuntos");
    expect(r.resumen).toMatchObject({ adjuntos: 0, elegidos: 0, facturasInsertadas: 0 });
    expect(m.descargas).toHaveLength(0);
    expect(m.llamadasIA).toHaveLength(0);
    expect(m.llamadasGuardar).toHaveLength(0);
  });

  it("solo adjuntos no extraíbles: sin_adjuntos con las razones de omisión", async () => {
    const m = montar();
    const r = await m.correr(mensaje("g1", [adjunto("x", { mimeType: "text/plain", nombre: "notas.txt" })]));
    expect(r.resultado).toBe("sin_adjuntos");
    expect(r.resumen.omitidosPorRazon).toEqual({ tipo_no_soportado: 1 });
    expect(m.descargas).toHaveLength(0);
  });

  it("solo no-comprobantes: sin_comprobantes, nada se persiste y se cuentan", async () => {
    const m = montar();
    m.dar("a1", resultado([factura({ es: false }), factura({ es: false })]));
    const r = await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(r.resultado).toBe("sin_comprobantes");
    expect(r.resumen).toMatchObject({ comprobantes: 0, noComprobantes: 2, facturasInsertadas: 0 });
    expect(m.llamadasGuardar).toHaveLength(0);
    expect(m.repo.filas()).toHaveLength(0);
  });

  it("todos los adjuntos fallan definitivamente: extraccion_invalida, sin persistir", async () => {
    const m = montar();
    m.dar("a1", new ExtraccionInvalidaError("x"));
    m.dar("a2", new ExtraccionInvalidaError("x"));
    const r = await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2")]));
    expect(r.resultado).toBe("extraccion_invalida");
    expect(r.resumen.fallosPorRazon).toEqual({ extraccion_invalida: 2 });
    expect(m.llamadasGuardar).toHaveLength(0);
  });

  it("mezcla ok y fallado: parcial, y lo bueno se persiste; cada adjunto llama a la IA una sola vez", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()]));
    m.dar("a2", new ExtraccionInvalidaError("x"));
    m.dar("a3", resultado([factura({ numero: "00000009", cae: "99999999999999" })]));
    const r = await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2"), adjunto("a3")]));
    expect(r.resultado).toBe("parcial");
    expect(r.resumen.fallosPorRazon).toEqual({ extraccion_invalida: 1 });
    expect(m.repo.filas()).toHaveLength(2);
    expect(m.llamadasIA).toEqual(["%PDF-a1", "%PDF-a2", "%PDF-a3"]);
  });

  it("AdjuntoDemasiadoGrande / AdjuntoCorrupto en la descarga: fallo por adjunto, el resto sigue", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()]));
    m.bytesPorId.set("a2", new AdjuntoDemasiadoGrandeError(99, 10));
    m.bytesPorId.set("a3", new AdjuntoCorruptoError(0, 5));
    const r = await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2"), adjunto("a3")]));
    expect(r.resultado).toBe("parcial");
    expect(r.resumen.fallosPorRazon).toEqual({ adjunto_demasiado_grande: 1, adjunto_corrupto: 1 });
    expect(m.llamadasIA).toEqual(["%PDF-a1"]);
  });

  it("rechazo permanente del proveedor (400) en un adjunto: fallo final, los otros persisten, resultado parcial", async () => {
    const m = montar();
    m.dar("a1", err("BadRequestError", 400));
    m.dar("a2", resultado([factura()]));
    const r = await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2")]));
    expect(r.resultado).toBe("parcial");
    expect(r.resumen.fallosPorRazon).toEqual({ proveedor_rechazo: 1 });
    expect(m.repo.filas()).toHaveLength(1);
  });

  it.each([[413, "ContentTooLargeError"], [422, "UnprocessableEntityError"]])("status %i del proveedor también es final por adjunto", async (status, name) => {
    const m = montar();
    m.dar("a1", err(name, status));
    const r = await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(r.resultado).toBe("extraccion_invalida");
    expect(r.resumen.fallosPorRazon).toEqual({ proveedor_rechazo: 1 });
  });
});

describe("procesarAdjuntosDeMensaje: sniff, límites de imagen y selección", () => {
  const generico = (id: string, o: Partial<AdjuntoGmail> = {}) => adjunto(id, { mimeType: "application/octet-stream", nombre: "factura", tamano: 0, ...o });

  it("octet-stream sin extensión: se descarga, se detecta PDF por contenido y se manda como application/pdf", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()]));
    const r = await m.correr(mensaje("g1", [generico("a1")]));
    expect(r.resultado).toBe("ok");
    expect(m.tiposIA).toEqual(["application/pdf"]);
    expect(m.optsDescarga[0]).toEqual({ maxBytes: 10_485_760 });
  });

  it("sniff que no reconoce el contenido: se omite con tipo_no_soportado y no se llama a la IA", async () => {
    const m = montar();
    m.bytesPorId.set("a1", Buffer.from("esto no es ni pdf ni imagen"));
    const r = await m.correr(mensaje("g1", [generico("a1")]));
    expect(r.resultado).toBe("sin_adjuntos");
    expect(r.resumen.omitidosPorRazon).toEqual({ tipo_no_soportado: 1 });
    expect(m.llamadasIA).toHaveLength(0);
  });

  it("imagen con tamaño desconocido que resulta enorme tras descargar: imagen_demasiado_grande", async () => {
    const m = montar();
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(MAX_BYTES_IMAGEN + 10)]);
    m.bytesPorId.set("a1", png);
    const r = await m.correr(mensaje("g1", [adjunto("a1", { mimeType: "image/png", nombre: "f.png", tamano: 0 })]));
    expect(r.resumen.omitidosPorRazon).toEqual({ imagen_demasiado_grande: 1 });
    expect(r.resultado).toBe("sin_adjuntos");
    expect(m.llamadasIA).toHaveLength(0);
  });

  it("imagen sniffeada diminuta: imagen_muy_chica", async () => {
    const m = montar();
    m.bytesPorId.set("a1", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(100)]));
    const r = await m.correr(mensaje("g1", [generico("a1")]));
    expect(r.resumen.omitidosPorRazon).toEqual({ imagen_muy_chica: 1 });
    expect(m.llamadasIA).toHaveLength(0);
  });

  it("respeta maxAdjuntos (tope_adjuntos queda visible) y maxBytes", async () => {
    const m = montar({ maxAdjuntos: 1, maxBytes: 5000 });
    m.dar("a1", resultado([factura()]));
    m.dar("a2", resultado([factura({ numero: "00000002", cae: "22222222222222" })]));
    const r = await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2")]));
    expect(r.resumen).toMatchObject({ adjuntos: 2, elegidos: 1, omitidosPorRazon: { tope_adjuntos: 1 } });
    expect(m.optsDescarga[0]).toEqual({ maxBytes: 5000 });
    expect(m.llamadasIA).toHaveLength(1);
  });
});

describe("procesarAdjuntosDeMensaje: errores transitorios, caché e idempotencia", () => {
  it("transitorio (529) en el adjunto 2 de 3: lanza sin persistir; el reintento solo vuelve a pagar el adjunto 2 (y 3)", async () => {
    const m = montar();
    m.dar("a1", resultado([factura({ numero: "00000001", cae: "11111111111111" })]));
    m.dar("a2", err("InternalServerError", 529));
    m.dar("a3", resultado([factura({ numero: "00000003", cae: "33333333333333" })]));
    const msg = mensaje("g1", [adjunto("a1"), adjunto("a2"), adjunto("a3")]);
    await expect(m.correr(msg)).rejects.toMatchObject({ status: 529 });
    expect(m.repo.filas()).toHaveLength(0);
    expect(m.llamadasIA).toEqual(["%PDF-a1", "%PDF-a2"]);

    m.ia.set("%PDF-a2", resultado([factura({ numero: "00000002", cae: "22222222222222" })]));
    const r = await m.correr(msg);
    expect(r.resultado).toBe("ok");
    expect(m.llamadasIA).toEqual(["%PDF-a1", "%PDF-a2", "%PDF-a2", "%PDF-a3"]);
    // la descarga es barata y se repite; lo que no se repite es la IA (la clave del caché es el hash del contenido)
    expect(m.descargas).toEqual(["g1:a1", "g1:a2", "g1:a1", "g1:a2", "g1:a3"]);
    expect(r.resumen.facturasInsertadas).toBe(3);
    // los tokens del adjunto 1 (pagados en el intento anterior de ESTE mismo mensaje) se siguen contando una sola vez
    expect(r.resumen.tokensEntrada).toBe(30);
    expect(r.resumen.cacheHits).toBe(1);
  });

  it("si Gmail cambia el attachmentId entre llamadas, el mismo contenido sigue saliendo del caché", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()], 40));
    m.dar("a2", err("InternalServerError", 529));
    await expect(m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2")]))).rejects.toMatchObject({ status: 529 });
    m.bytesPorId.set("renombrado", pdf("a1")); // mismo PDF, otro id
    m.ia.set("%PDF-a2", resultado([factura({ numero: "00000002", cae: "22222222222222" })], 10));
    const r = await m.correr(mensaje("g1", [adjunto("renombrado"), adjunto("a2")]));
    expect(m.llamadasIA.filter((t) => t === "%PDF-a1")).toHaveLength(1);
    expect(r.resumen).toMatchObject({ cacheHits: 1, tokensEntrada: 50 });
  });

  it("el mismo PDF en OTRO mensaje reutiliza el caché sin gastar IA, y sus tokens cuentan 0 (los pagó el otro mensaje)", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()], 100));
    m.bytesPorId.set("copia", pdf("a1"));
    const r1 = await m.correr(mensaje("g1", [adjunto("a1")]), "row-1");
    const r2 = await m.correr(mensaje("g2", [adjunto("copia")]), "row-2");
    expect(r1.resumen).toMatchObject({ tokensEntrada: 100, cacheHits: 0 });
    expect(r2.resumen).toMatchObject({ tokensEntrada: 0, tokensSalida: 0, cacheHits: 1, duplicadas: 1 });
    expect(m.llamadasIA).toHaveLength(1);
  });

  it("el caché guarda claves sha256:tipo (strings), nunca buffers", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()]));
    await m.correr(mensaje("g1", [adjunto("a1")]));
    const claves = m.cache.claves();
    expect(claves).toHaveLength(1);
    expect(claves[0]).toMatch(/^[0-9a-f]{64}:application\/pdf$/);
  });

  it.each([
    ["429", err("RateLimitError", 429)],
    ["401 (clave)", err("AuthenticationError", 401)],
    ["404 (modelo)", err("NotFoundError", 404)],
    ["conexión", Object.assign(new Error("x"), { name: "APIConnectionError" })],
  ])("%s del proveedor se propaga (el poller reintenta sin contar intentos)", async (_n, e) => {
    const m = montar();
    m.dar("a1", e);
    await expect(m.correr(mensaje("g1", [adjunto("a1")]))).rejects.toBe(e);
    expect(m.cache.size()).toBe(0);
  });

  it("transitorio de Gmail al descargar (429) se propaga", async () => {
    const m = montar();
    const e = Object.assign(new Error("rate"), { code: 429 });
    m.bytesPorId.set("a1", e);
    await expect(m.correr(mensaje("g1", [adjunto("a1")]))).rejects.toBe(e);
  });

  it("un error permanente sin forma de proveedor (bug) también se propaga: que lo cuente el poller", async () => {
    const m = montar();
    m.dar("a1", new TypeError("bug"));
    await expect(m.correr(mensaje("g1", [adjunto("a1")]))).rejects.toThrow("bug");
  });

  it("solo se cachean éxitos: un fallo definitivo no entra al caché", async () => {
    const m = montar();
    m.dar("a1", new ExtraccionInvalidaError("x"));
    await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(m.cache.size()).toBe(0);
  });

  it("yaPersistido desde el repo (carrera): se cuenta y no se inserta", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()]));
    m.deps.facturas.guardarFacturasDeMensaje = async () => ({ yaPersistido: true, insertadas: [], duplicadas: [] });
    const r = await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(r.resumen).toMatchObject({ yaPersistido: true, facturasInsertadas: 0 });
    expect(r.resultado).toBe("ok");
  });

  it("crash entre persistir y marcar: la siguiente pasada no descarga ni llama a la IA, y sigue siendo ok", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()], 100));
    const msg = mensaje("g1", [adjunto("a1")]);
    const primera = await m.correr(msg);
    expect(primera.resultado).toBe("ok");
    // (el llamador falla al marcar 'aceptado' y el poller reintenta: el reloj de la caché ya no ayuda tras reinicio)
    const antesDescargas = m.descargas.length;
    const antesIA = m.llamadasIA.length;
    const segunda = await m.correr(msg);
    expect(m.descargas.length).toBe(antesDescargas);
    expect(m.llamadasIA.length).toBe(antesIA);
    expect(segunda.resultado).toBe("ok");
    expect(segunda.resumen).toMatchObject({ yaPersistido: true, facturasInsertadas: 0, comprobantes: 1 });
    expect(m.repo.filas()).toHaveLength(1);
  });

  it("si el mensaje ya tiene facturas, no se mira ni la selección (cero descargas aunque haya adjuntos)", async () => {
    const m = montar();
    m.dar("a1", resultado([factura()]));
    await m.correr(mensaje("g1", [adjunto("a1")]));
    m.descargas.length = 0;
    await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2"), adjunto("a3")]));
    expect(m.descargas).toHaveLength(0);
  });
});

describe("procesarAdjuntosDeMensaje: caracteres de control en lo que devuelve la IA (NUL envenenaba el mail en Postgres)", () => {
  const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
  const casos: [string, (f: FacturaExtraida) => FacturaExtraida][] = [
    ["cae = NUL", (f) => ({ ...f, cae: "\u0000" })],
    ["NUL en medio del CAE", (f) => ({ ...f, cae: "1234\u00005678901234" })],
    ["NUL en el CUIT del emisor", (f) => ({ ...f, emisor: { ...f.emisor, cuit: `${CUIT_EMISOR.slice(0, 5)}\u0000${CUIT_EMISOR.slice(5)}` } })],
    ["NUL en la razón social", (f) => ({ ...f, emisor: { ...f.emisor, razon_social: "Acme\u0000 SA" } })],
    ["NUL en observaciones", (f) => ({ ...f, observaciones: ["ilegible\u0000", "ok"] })],
    ["NUL en la moneda", (f) => ({ ...f, moneda: "AR\u0000S" })],
    ["sustituto suelto en el CAE", (f) => ({ ...f, cae: "1234\ud8005678901234" })],
  ];

  it.each(casos)("%s: la factura se persiste y nada llega a la DB con caracteres de control", async (_n, mutar) => {
    const m = montar();
    m.dar("a1", resultado([mutar(factura())]));
    const r = await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(r.resultado).toBe("ok");
    expect(r.resumen.facturasInsertadas).toBe(1);
    const fila = m.repo.filas()[0]!;
    expect(["en_espera", "rechazada"]).toContain(fila.estado);
    for (const c of fila.controles) expect(c.detalle, c.nombre).not.toMatch(CONTROL);
    for (const v of [fila.cae, fila.claveDedup, fila.moneda, fila.remitente, fila.causal]) if (v !== null) expect(v).not.toMatch(CONTROL);
    for (const c of fila.controles) expect(c.detalle.isWellFormed(), c.nombre).toBe(true);
    for (const v of [fila.cae, fila.claveDedup, fila.moneda]) if (v !== null) expect(v.isWellFormed()).toBe(true);
    expect(fila.rawJson).not.toContain("\\u0000");
    expect(fila.rawJson).not.toMatch(CONTROL);
  });

  it("existeCae se consulta con el CAE ya limpio", async () => {
    const m = montar();
    const consultados: string[] = [];
    const real = m.deps.facturas.existeCae;
    m.deps.facturas.existeCae = async (t, cae) => (consultados.push(cae), real(t, cae));
    m.dar("a1", resultado([factura({ cae: "1234\u00005678901234" })]));
    await m.correr(mensaje("g1", [adjunto("a1")]));
    expect(consultados).toEqual(["12345678901234"]);
  });
});

describe("procesarAdjuntosDeMensaje: escalado y privacidad de logs", () => {
  it("5 adjuntos de mensajes DISTINTOS rechazados con 400 => UN solo log error anthropic_request_invalida", async () => {
    const m = montar();
    for (let i = 1; i <= 7; i++) {
      m.dar(`a${i}`, err("BadRequestError", 400));
      await m.correr(mensaje(`g${i}`, [adjunto(`a${i}`)]), `row-${i}`);
    }
    const errores = m.logs.filter((l) => l.nivel === "error");
    expect(errores).toHaveLength(1);
    expect(errores[0]!.x).toMatchObject({ evento: "anthropic_request_invalida", requiere_atencion: true });
    expect(errores[0]!.msg).toContain("anthropic_request_invalida");
  });

  it("ExtraccionInvalidaError (documento malo) no alimenta el escalador", async () => {
    const m = montar();
    for (let i = 1; i <= 8; i++) {
      m.dar(`a${i}`, new ExtraccionInvalidaError("x"));
      await m.correr(mensaje(`g${i}`, [adjunto(`a${i}`)]), `row-${i}`);
    }
    expect(m.logs.filter((l) => l.nivel === "error")).toHaveLength(0);
  });

  it("los logs no llevan nombres de archivo, CUIT, importes ni mails", async () => {
    const m = montar();
    m.dar("a1", resultado([factura({ neto: 10203.04, iva: 2142.63, total: 12345.67 })]));
    m.dar("a2", err("BadRequestError", 400));
    m.dar("a3", new ExtraccionInvalidaError("x"));
    for (let i = 4; i <= 9; i++) {
      m.dar(`a${i}`, err("BadRequestError", 400));
      await m.correr(mensaje(`g${i}`, [adjunto(`a${i}`)]), `row-${i}`);
    }
    await m.correr(mensaje("g1", [adjunto("a1"), adjunto("a2"), adjunto("a3")]));
    expect(m.logs.length).toBeGreaterThan(0);
    const todo = JSON.stringify(m.logs);
    for (const prohibido of [NOMBRE_SECRETO, "Acme", CUIT_EMISOR, CUIT_RECEPTOR, "12345.67", "ana@prov.com", "prov.com", "datos del documento"]) {
      expect(todo, prohibido).not.toContain(prohibido);
    }
  });

  it("los CUIT usados en el test son válidos (sanidad del fixture)", () => {
    expect(cuitValido(CUIT_EMISOR)).toBe(true);
    expect(cuitValido(CUIT_RECEPTOR)).toBe(true);
  });
});
