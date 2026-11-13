import { describe, expect, it } from "vitest";
import {
  SEG,
  T0,
  authResults,
  errorAnthropic,
  facturaFake,
  montarFlujo,
  type EspecMensaje,
} from "./helpers-e2e.js";

/**
 * e2e de la extracción: Gmail falso (con adjuntos reales) -> adapter -> poller -> Gate -> extracción (cableado de
 * producción `crearExtraccion` con IA falsa que pasa por `extraerFacturasDeBytes` real) -> repos en memoria.
 */

const ANA = '"Ana Prov" <ana@prov.com>';
const DESCONOCIDO = '"Pedro Estafa" <pedro@desconocido.com>';

type Flujo = ReturnType<typeof montarFlujo>;
const llega = (f: Flujo, e: Omit<EspecMensaje, "ms"> & { ms?: number }) => f.gmail.recibir({ ms: f.reloj(), ...e });

async function sembrado(o: Parameters<typeof montarFlujo>[0] = { extraccion: true }) {
  const f = montarFlujo(o);
  await f.sembrar();
  f.avanzar(30 * SEG);
  return f;
}
const ciclo = async (f: Flujo) => {
  f.avanzar(30 * SEG);
  return f.poller.cicloUnico();
};

describe("e2e extracción: mails aceptados", () => {
  it("1. autorizado + PDF: persiste la factura en_espera, marca aceptado con resultado ok y tokens, sin enviar nada", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA, pdf: f.pdf("p1", [facturaFake(1)]) });
    const r = await ciclo(f);

    expect(r).toMatchObject({ ok: true, procesados: 1 });
    const fila = f.repo.fila("m1")!;
    expect(fila).toMatchObject({ estado: "aceptado", extraccionResultado: "ok" });
    expect(fila.extraccionResumen).toMatchObject({ adjuntos: 1, elegidos: 1, comprobantes: 1, facturasInsertadas: 1, tokensEntrada: 100, tokensSalida: 20 });
    expect(f.facturas.filas()).toHaveLength(1);
    expect(f.facturas.filas()[0]).toMatchObject({ estado: "en_espera", causal: "pendiente_validacion_cqr", mensajeId: fila.id, canal: "email", remitente: "ana@prov.com" });
    expect(f.facturas.filas()[0]!.controles.length).toBeGreaterThan(0);
    expect(f.gmail.enviados).toHaveLength(0);
    expect(f.logs.info).toContainEqual(expect.objectContaining({ evento: "extraccion_resumen", resultado: "ok", gmailMessageId: "m1" }));
  });

  it("2. suma rota: la factura queda rechazada con la causal del control, el mail aceptado y NO se envía nada", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA, pdf: f.pdf("p1", [facturaFake(1, { total: 999 })]) });
    await ciclo(f);

    expect(f.facturas.filas()[0]).toMatchObject({ estado: "rechazada", causal: "sumas" });
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "ok" });
    expect(f.gmail.enviados).toHaveLength(0);
    expect(f.gmail.intentosEnvio()).toBe(0);
  });

  it("5. rechazo permanente (400) en un adjunto: los demás persisten y el resultado es parcial", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA, pdfs: [f.pdf("p1", errorAnthropic(400, "BadRequestError")), f.pdf("p2", [facturaFake(2)])] });
    const r = await ciclo(f);

    expect(r.ok).toBe(true);
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "parcial", intentos: 0 });
    expect(f.repo.fila("m1")!.extraccionResumen).toMatchObject({ fallosPorRazon: { proveedor_rechazo: 1 } });
    expect(f.facturas.filas()).toHaveLength(1);
    expect(f.ia.llamadas).toEqual(["p1", "p2"]);
  });

  it("6. ExtraccionInvalidaError en el único adjunto: aceptado + extraccion_invalida, IA llamada UNA vez y nunca reintentada", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA, pdf: f.pdf("p1", [] /* la IA no devuelve comprobantes => ExtraccionInvalidaError */) });
    await ciclo(f);
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "extraccion_invalida", intentos: 0 });
    expect(f.facturas.filas()).toHaveLength(0);

    llega(f, { id: "m2", from: ANA }); // ciclos posteriores
    await ciclo(f);
    await ciclo(f);
    expect(f.ia.llamadas.filter((t) => t === "p1")).toHaveLength(1);
  });

  it("7. sin adjuntos => sin_adjuntos; PDF que no es comprobante => sin_comprobantes; ambos aceptados (nunca 'error')", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA });
    llega(f, { id: "m2", from: ANA, pdf: f.pdf("p2", [facturaFake(1, { es: false })]) });
    await ciclo(f);
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "sin_adjuntos" });
    expect(f.repo.fila("m2")).toMatchObject({ estado: "aceptado", extraccionResultado: "sin_comprobantes" });
    expect(f.gmail.descargasAdjuntos()).toBe(1);
    expect(f.facturas.filas()).toHaveLength(0);
  });
});

describe("e2e extracción: la IA solo ve mails ACEPTADOS (seguridad)", () => {
  it("3. no autorizado / inactivo / spoof / auto-submitted / cooldown, todos con PDF: cero descargas y cero llamadas a la IA", async () => {
    const f = await sembrado({ extraccion: true, dryRun: false });
    let n = 0;
    const pdf = () => f.pdf(`x${++n}`, [facturaFake(n)]);
    llega(f, { id: "no-aut", from: DESCONOCIDO, pdf: pdf() });
    llega(f, { id: "cooldown", from: DESCONOCIDO, pdf: pdf() });
    llega(f, { id: "inactivo", from: '"Baja" <baja@prov.com>', pdf: pdf() });
    llega(f, { id: "spoof", from: ANA, auth: authResults("prov.com", "fail"), pdf: pdf() });
    llega(f, { id: "auto", from: ANA, extra: [["Auto-Submitted", "auto-generated"]], pdf: pdf() });
    llega(f, { id: "sin-auth", from: ANA, auth: null, pdf: pdf() });
    await ciclo(f);

    for (const id of ["no-aut", "cooldown", "inactivo", "spoof", "auto", "sin-auth"]) expect(f.repo.fila(id)!.estado, id).not.toBe("aceptado");
    expect(f.gmail.descargasAdjuntos()).toBe(0);
    expect(f.ia.llamadas).toHaveLength(0);
    expect(f.facturas.filas()).toHaveLength(0);
    for (const id of ["no-aut", "cooldown", "inactivo", "spoof", "auto", "sin-auth"]) expect(f.repo.fila(id)!.extraccionResultado, id).toBeNull();

    // control positivo: un autorizado SÍ mueve los contadores (el test no es vacío)
    llega(f, { id: "ok", from: ANA, pdf: pdf() });
    await ciclo(f);
    expect(f.gmail.descargasAdjuntos()).toBe(1);
    expect(f.ia.llamadas).toHaveLength(1);
  });

  it("9. extracción apagada: comportamiento idéntico al de antes (aceptado, sin descargas, sin IA, columnas en NULL)", async () => {
    const f = await sembrado({});
    llega(f, { id: "m1", from: ANA, pdf: f.pdf("p1", [facturaFake(1)]) });
    const r = await ciclo(f);
    expect(r).toMatchObject({ ok: true, procesados: 1 });
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: null, extraccionResumen: null });
    expect(f.gmail.descargasAdjuntos()).toBe(0);
    expect(f.ia.llamadas).toHaveLength(0);
    expect(f.facturas.filas()).toHaveLength(0);
  });
});

describe("e2e extracción: fallas transitorias e idempotencia", () => {
  it("4. 529 en el adjunto 2 de 3: el ciclo falla sin contar intentos; el siguiente completa; facturas UNA vez y cada adjunto pagado a lo sumo una vez", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA, pdfs: [f.pdf("p1", [facturaFake(1)]), f.pdf("p2", errorAnthropic(529, "InternalServerError")), f.pdf("p3", [facturaFake(3)])] });
    const r1 = await ciclo(f);

    expect(r1).toMatchObject({ ok: false });
    expect(r1.requiereAtencion).toBeFalsy();
    expect(f.repo.fila("m1")).toMatchObject({ estado: "pendiente", intentos: 0, extraccionResultado: null });
    expect(f.facturas.filas()).toHaveLength(0);

    f.ia.respuestas.set("p2", [facturaFake(2)]);
    const r2 = await ciclo(f);
    expect(r2).toMatchObject({ ok: true, procesados: 1 });
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "ok", intentos: 0 });
    expect(f.facturas.filas()).toHaveLength(3);
    // p1 salió del caché en el reintento; p2 se pagó dos veces solo porque la primera falló
    expect(f.ia.llamadas).toEqual(["p1", "p2", "p2", "p3"]);
    expect(f.repo.fila("m1")!.extraccionResumen).toMatchObject({ facturasInsertadas: 3, tokensEntrada: 300 });
  });

  it("8. crash entre persistir y marcar: el siguiente ciclo no llama a la IA ni descarga y el mensaje termina aceptado", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA, pdf: f.pdf("p1", [facturaFake(1)]) });
    const marcarReal = f.repo.marcar.bind(f.repo);
    let fallos = 0;
    f.repo.marcar = async (t, id, c) => {
      if (c.estado === "aceptado" && fallos++ === 0) throw Object.assign(new Error("conexión caída"), { code: "ECONNRESET" });
      return marcarReal(t, id, c);
    };

    const r1 = await ciclo(f);
    expect(r1.ok).toBe(false);
    expect(f.repo.fila("m1")!.estado).toBe("pendiente");
    expect(f.facturas.filas()).toHaveLength(1); // la persistencia sí se confirmó
    const iaAntes = f.ia.llamadas.length;
    const descargasAntes = f.gmail.descargasAdjuntos();

    const r2 = await ciclo(f);
    expect(r2.ok).toBe(true);
    expect(f.ia.llamadas.length).toBe(iaAntes);
    expect(f.gmail.descargasAdjuntos()).toBe(descargasAntes);
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "ok", intentos: 0 });
    expect(f.repo.fila("m1")!.extraccionResumen).toMatchObject({ yaPersistido: true });
    expect(f.facturas.filas()).toHaveLength(1);
  });

  it("8b. REINICIO del proceso entre persistir y marcar (caché y poller nuevos sobre los mismos repos): cero descargas y cero IA", async () => {
    const f1 = await sembrado();
    llega(f1, { id: "m1", from: ANA, pdf: f1.pdf("p1", [facturaFake(1)]) });
    const marcarReal = f1.repo.marcar.bind(f1.repo);
    let fallos = 0;
    f1.repo.marcar = async (t, id, c) => {
      if (c.estado === "aceptado" && fallos++ === 0) throw Object.assign(new Error("proceso muerto"), { code: "ECONNRESET" });
      return marcarReal(t, id, c);
    };
    expect((await ciclo(f1)).ok).toBe(false);
    expect(f1.repo.fila("m1")!.estado).toBe("pendiente");
    expect(f1.facturas.filas()).toHaveLength(1);
    expect(f1.ia.llamadas).toEqual(["p1"]);
    expect(f1.gmail.descargasAdjuntos()).toBe(1);

    // "Reinicio": todo lo que vive en el proceso (caché, escalador, poller) es nuevo; la DB (repos) y Gmail son los mismos.
    const f2 = montarFlujo({ extraccion: true, reutilizar: f1 });
    f2.avanzar(60 * SEG);
    const r = await f2.poller.cicloUnico();
    expect(r).toMatchObject({ ok: true, procesados: 1 });
    expect(f2.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "ok", intentos: 0 });
    expect(f2.repo.fila("m1")!.extraccionResumen).toMatchObject({ yaPersistido: true });
    expect(f2.ia.llamadas).toEqual(["p1"]); // sigue siendo la única llamada
    expect(f2.gmail.descargasAdjuntos()).toBe(1); // y la única descarga
    expect(f2.facturas.filas()).toHaveLength(1);
  });

  it("11. falla de autenticación de Anthropic (401) varios ciclos y recuperación: nada se pierde, queda para atención, sin contar intentos", async () => {
    const f = await sembrado();
    llega(f, { id: "m1", from: ANA, pdf: f.pdf("p1", errorAnthropic(401, "AuthenticationError")) });
    for (let i = 1; i <= 3; i++) {
      const r = await ciclo(f);
      expect(r).toMatchObject({ ok: false, requiereAtencion: true, motivo: "anthropic_auth_invalida" });
    }
    expect(f.repo.fila("m1")).toMatchObject({ estado: "pendiente", intentos: 0 });
    const atencion = f.logs.error.filter((l: any) => l.requiere_atencion === true && l.evento === "anthropic_auth_invalida");
    expect(atencion.length).toBeGreaterThanOrEqual(3);

    f.ia.respuestas.set("p1", [facturaFake(1)]);
    const r = await ciclo(f);
    expect(r).toMatchObject({ ok: true, procesados: 1 });
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", extraccionResultado: "ok", intentos: 0 });
    expect(f.facturas.filas()).toHaveLength(1);
  });
});

describe("e2e extracción: backlog", () => {
  it("10. 120 mensajes mezclados con lote de 50: se drena una sola vez y las llamadas a la IA == adjuntos de los aceptados", async () => {
    const f = await sembrado({ extraccion: true, dryRun: false, tamanoLote: 50 });
    let n = 0;
    let adjuntosAceptados = 0;
    for (let i = 1; i <= 120; i++) {
      const ms = T0 + 30 * SEG + i * SEG;
      switch (i % 4) {
        case 0: {
          // autorizado con 1 PDF
          adjuntosAceptados += 1;
          n++;
          f.gmail.recibir({ id: `m${i}`, ms, from: ANA, pdf: f.pdf(`p${n}`, [facturaFake(n)]) });
          break;
        }
        case 1: {
          // autorizado con 2 PDFs
          adjuntosAceptados += 2;
          n += 2;
          f.gmail.recibir({ id: `m${i}`, ms, from: ANA, pdfs: [f.pdf(`p${n - 1}`, [facturaFake(n - 1)]), f.pdf(`p${n}`, [facturaFake(n)])] });
          break;
        }
        case 2: {
          // no autorizado con PDF (la IA no debe verlo)
          n++;
          f.gmail.recibir({ id: `m${i}`, ms, from: `"Ext" <ext${i % 5}@externo.example>`, pdf: f.pdf(`p${n}`, [facturaFake(n)]) });
          break;
        }
        default:
          f.gmail.recibir({ id: `m${i}`, ms, from: ANA }); // autorizado sin adjuntos
      }
    }
    f.avanzar(10 * 60 * SEG);

    const rs = await f.drenar();
    expect(rs.every((r) => r.ok)).toBe(true);
    expect(rs.length).toBeGreaterThan(1);
    expect(f.repo.filas()).toHaveLength(120);
    expect(f.repo.filas().every((x) => x.estado !== "pendiente" && x.intentos === 0)).toBe(true);
    expect(f.ia.llamadas).toHaveLength(adjuntosAceptados);
    expect(new Set(f.ia.llamadas).size).toBe(adjuntosAceptados); // ninguno pagado dos veces
    expect(f.gmail.descargasAdjuntos()).toBe(adjuntosAceptados);
    expect(f.facturas.filas()).toHaveLength(adjuntosAceptados);
    expect(f.repo.filas().filter((x) => x.extraccionResultado === "ok")).toHaveLength(60);
    expect(f.repo.filas().filter((x) => x.extraccionResultado === "sin_adjuntos")).toHaveLength(30);
  });
});
