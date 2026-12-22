import { describe, expect, it } from "vitest";
import { evaluarHealth } from "../routes/health.js";
import {
  CASILLA,
  HORA,
  MAESTRO_DEFAULT,
  SEG,
  T0,
  authResults,
  decodificarRaw,
  errorHttp,
  errorInvalidGrant,
  montarFlujo,
  type EspecMensaje,
} from "./helpers-e2e.js";

/**
 * End-to-end del Gate 0 con piezas REALES (adapter de Gmail, mapeo, poller, procesarMensaje, componerRebote) y puertos
 * en memoria: un Gmail falso (list/get/send con payloads realistas) y el repo en memoria. Nada de red ni de DB.
 */

const ANA = '"Ana Prov" <ana@prov.com>';
const DESCONOCIDO = '"Pedro Estafa" <pedro@desconocido.com>';

/** Mensaje que llega "ahora" (reloj del flujo). */
const llega = (f: ReturnType<typeof montarFlujo>, e: Omit<EspecMensaje, "ms"> & { ms?: number }) => f.gmail.recibir({ ms: f.reloj(), ...e });

async function sembrado(o: Parameters<typeof montarFlujo>[0] = {}) {
  const f = montarFlujo(o);
  await f.sembrar();
  return f;
}

describe("e2e Gate 0: Gmail falso -> adapter -> poller -> gate -> repo en memoria", () => {
  it("1. remitente autorizado (maestro, activo, dmarc=pass) -> aceptado y sin envío", async () => {
    const f = await sembrado();
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: ANA, asunto: "Factura A 0001-00001234" });
    f.avanzar(30 * SEG);

    const r = await f.poller.cicloUnico();

    expect(r).toMatchObject({ ok: true, procesados: 1 });
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado", causal: null, motivoIgnorado: null, reboteEnviadoEn: null, remitente: "ana@prov.com" });
    expect(f.gmail.enviados).toHaveLength(0);
    expect(f.gmail.intentosEnvio()).toBe(0);
  });

  it("2. no autorizado en vivo -> exactamente 1 rebote RFC 2822 correcto, sin revelar el maestro", async () => {
    const f = await sembrado({ dryRun: false });
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: DESCONOCIDO, asunto: "Factura marzo", messageId: "<CAF3x9kOriginal=@mail.desconocido.com>" });
    f.avanzar(30 * SEG);

    const r = await f.poller.cicloUnico();

    expect(r).toMatchObject({ ok: true, procesados: 1 });
    expect(f.gmail.enviados).toHaveLength(1);
    const env = f.gmail.enviados[0]!;
    expect(env.threadId).toBe("th-m1");

    const { headers, cuerpo, texto } = decodificarRaw(env.raw);
    expect(headers.get("from")).toBe(CASILLA);
    expect(headers.get("to")).toBe("pedro@desconocido.com");
    expect(headers.get("subject")).toBe("Re: Factura marzo");
    expect(headers.get("in-reply-to")).toBe("<CAF3x9kOriginal=@mail.desconocido.com>");
    expect(headers.get("references")).toBe("<CAF3x9kOriginal=@mail.desconocido.com>");
    expect(headers.get("auto-submitted")).toBe("auto-replied");
    expect(headers.get("x-auto-response-suppress")).toBe("All");
    expect(headers.get("precedence")).toBe("bulk");
    expect(headers.get("content-type")).toBe("text/plain; charset=UTF-8");
    expect(cuerpo).toContain("La factura NO fue procesada ni cargada.");
    expect(cuerpo).toContain("no está habilitada");
    // No filtra el contenido del maestro: ni un solo mail, ni cuántos hay.
    for (const m of MAESTRO_DEFAULT) {
      expect(texto).not.toContain(m.email!);
      expect(cuerpo).not.toContain(m.email!);
    }
    expect(cuerpo).not.toMatch(/maestro|autorizaciones|prov\.com|otroprov/i);

    const fila = f.repo.fila("m1")!;
    expect(fila).toMatchObject({ estado: "rebotado", causal: "remitente_no_autorizado", motivoIgnorado: null });
    expect(fila.reboteEnviadoEn).toEqual(new Date(T0 + 60 * SEG));
  });

  it("2b. el rebote conserva la cadena References del original", async () => {
    const f = await sembrado({ dryRun: false });
    f.avanzar(30 * SEG);
    llega(f, {
      id: "m1",
      from: DESCONOCIDO,
      messageId: "<tres@mail.desconocido.com>",
      extra: [["References", "<uno@mail.desconocido.com> <dos@mail.desconocido.com>"]],
    });
    f.avanzar(30 * SEG);
    await f.poller.cicloUnico();
    const { headers } = decodificarRaw(f.gmail.enviados[0]!.raw);
    expect(headers.get("references")).toBe("<uno@mail.desconocido.com> <dos@mail.desconocido.com> <tres@mail.desconocido.com>");
  });

  it("3. el mismo no autorizado en dryRun=true -> no hay envío, queda ignorado/dry_run con la causal", async () => {
    const f = await sembrado({ dryRun: true });
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: DESCONOCIDO });
    f.avanzar(30 * SEG);

    await f.poller.cicloUnico();

    expect(f.gmail.intentosEnvio()).toBe(0);
    expect(f.gmail.enviados).toHaveLength(0);
    expect(f.repo.fila("m1")).toMatchObject({
      estado: "ignorado",
      causal: "remitente_no_autorizado",
      motivoIgnorado: "dry_run",
      reboteEnviadoEn: null,
    });
    expect(f.repo.fila("m1")?.respuestaPreview).toMatchObject({
      tipo: "rebote",
      dryRun: true,
      enviado: false,
    });
    expect(f.repo.fila("m1")?.respuestaPreview?.cuerpo).toContain("NO fue procesada");
    // La decisión queda registrada en el log (visible en el video).
    expect(f.logs.info).toContainEqual(expect.objectContaining({ accion: "rebotar", causal: "remitente_no_autorizado", dryRun: true }));
  });

  it("4. remitente inactivo en el maestro -> rebote con causal remitente_inactivo (modo vivo)", async () => {
    const f = await sembrado({ dryRun: false });
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: '"Baja" <baja@prov.com>', asunto: "Factura vieja" });
    f.avanzar(30 * SEG);

    await f.poller.cicloUnico();

    expect(f.repo.fila("m1")).toMatchObject({ estado: "rebotado", causal: "remitente_inactivo" });
    expect(f.gmail.enviados).toHaveLength(1);
    const { headers, cuerpo } = decodificarRaw(f.gmail.enviados[0]!.raw);
    expect(headers.get("to")).toBe("baja@prov.com");
    expect(cuerpo).toContain("no está vigente");
    expect(cuerpo).toContain("La factura NO fue procesada ni cargada.");
  });

  describe("5. identidad no verificable: JAMÁS se rebota (backscatter a la víctima del spoofing)", () => {
    const casos: { nombre: string; auth: EspecMensaje["auth"]; extra?: EspecMensaje["extra"] }[] = [
      { nombre: "dmarc=fail de mx.google.com", auth: authResults("prov.com", "fail") },
      { nombre: "sin Authentication-Results (solo un ARC pass)", auth: null },
      { nombre: "Authentication-Results de OTRO authserv-id con dmarc=pass (inyectado por el atacante)", auth: authResults("prov.com", "pass", "mx.atacante.example") },
      {
        nombre: "header inyectado con pass + el verdadero de mx.google.com con fail",
        auth: authResults("prov.com", "fail"),
        extra: [["Authentication-Results", authResults("prov.com", "pass", "evil.example")]],
      },
    ];
    for (const c of casos) {
      it(`${c.nombre} (From de una dirección AUTORIZADA) -> ignorado remitente_no_verificado`, async () => {
        const f = await sembrado({ dryRun: false });
        f.avanzar(30 * SEG);
        llega(f, { id: "m1", from: ANA, auth: c.auth, extra: c.extra });
        f.avanzar(30 * SEG);

        await f.poller.cicloUnico();

        expect(f.repo.fila("m1")).toMatchObject({ estado: "ignorado", causal: "remitente_no_verificado", motivoIgnorado: null });
        expect(f.gmail.intentosEnvio()).toBe(0);
      });
    }

    it("un From NO autorizado y no verificable tampoco recibe nada", async () => {
      const f = await sembrado({ dryRun: false });
      f.avanzar(30 * SEG);
      llega(f, { id: "m1", from: DESCONOCIDO, auth: authResults("desconocido.com", "fail") });
      f.avanzar(30 * SEG);
      await f.poller.cicloUnico();
      expect(f.repo.fila("m1")).toMatchObject({ estado: "ignorado", causal: "remitente_no_verificado" });
      expect(f.gmail.intentosEnvio()).toBe(0);
    });

    it("GMAIL_AUTHSERV_ID configurado distinto: se confía en ese y no en mx.google.com", async () => {
      const f = await sembrado({ dryRun: false, authservId: "mx.otro.example" });
      f.avanzar(30 * SEG);
      llega(f, { id: "m1", from: ANA }); // pass, pero de mx.google.com
      llega(f, { id: "m2", ms: f.reloj() + SEG, from: ANA, auth: authResults("prov.com", "pass", "mx.otro.example") });
      f.avanzar(30 * SEG);
      await f.poller.cicloUnico();
      expect(f.repo.fila("m1")).toMatchObject({ estado: "ignorado", causal: "remitente_no_verificado" });
      expect(f.repo.fila("m2")).toMatchObject({ estado: "aceptado" });
    });
  });

  describe("6. mails automáticos / listas / propios: ignorados sin responder (aunque el remitente NO esté autorizado)", () => {
    const casos: { nombre: string; motivo: string; spec: Omit<EspecMensaje, "id" | "ms"> }[] = [
      { nombre: "Auto-Submitted: auto-replied", motivo: "auto_submitted", spec: { from: DESCONOCIDO, extra: [["Auto-Submitted", "auto-replied"]] } },
      { nombre: "Precedence: bulk", motivo: "precedence", spec: { from: DESCONOCIDO, extra: [["Precedence", "bulk"]] } },
      {
        nombre: "List-Unsubscribe",
        motivo: "lista_distribucion",
        spec: { from: '"Novedades" <novedades@plataforma.com>', extra: [["List-Unsubscribe", "<mailto:baja@plataforma.com>"]] },
      },
      { nombre: "Return-Path: <>", motivo: "return_path_nulo", spec: { from: DESCONOCIDO, returnPath: "<>" } },
      {
        nombre: "remitente mailer-daemon",
        motivo: "remitente_sistema",
        spec: { from: '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>', returnPath: "<>" , extra: [] },
      },
      { nombre: "mail de nuestra propia casilla", motivo: "propia_casilla", spec: { from: `"Rochester" <${CASILLA}>` } },
    ];
    for (const c of casos) {
      it(`${c.nombre} -> ignorado/${c.motivo}, sin envío`, async () => {
        const f = await sembrado({ dryRun: false });
        f.avanzar(30 * SEG);
        llega(f, { id: "m1", ...c.spec });
        f.avanzar(30 * SEG);

        await f.poller.cicloUnico();

        const fila = f.repo.fila("m1")!;
        expect(fila.estado).toBe("ignorado");
        // mailer-daemon con Return-Path <> puede caer antes por return_path_nulo: el orden de reglas es del Gate.
        if (c.motivo === "remitente_sistema") expect(["return_path_nulo", "remitente_sistema"]).toContain(fila.motivoIgnorado);
        else expect(fila.motivoIgnorado).toBe(c.motivo);
        expect(f.gmail.intentosEnvio()).toBe(0);
      });
    }

    it("mailer-daemon SIN Return-Path nulo -> motivo remitente_sistema exacto", async () => {
      const f = await sembrado({ dryRun: false });
      f.avanzar(30 * SEG);
      llega(f, { id: "m1", from: '"Mail Delivery Subsystem" <mailer-daemon@googlemail.com>' });
      f.avanzar(30 * SEG);
      await f.poller.cicloUnico();
      expect(f.repo.fila("m1")).toMatchObject({ estado: "ignorado", motivoIgnorado: "remitente_sistema" });
      expect(f.gmail.intentosEnvio()).toBe(0);
    });
  });

  it("7. el mismo mensaje en dos ciclos consecutivos (re-listado por el margen de ventana) se procesa UNA vez", async () => {
    const f = await sembrado({ dryRun: false });
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: DESCONOCIDO });
    f.avanzar(30 * SEG);

    await f.poller.cicloUnico();
    const listasTrasPrimero = f.gmail.listCalls();
    f.avanzar(10 * SEG); // el mensaje sigue dentro de cursor-300s: Gmail lo vuelve a listar
    const r2 = await f.poller.cicloUnico();
    f.avanzar(10 * SEG);
    await f.poller.cicloUnico();

    expect(f.gmail.listCalls()).toBeGreaterThan(listasTrasPrimero); // se volvió a listar de verdad
    expect(r2).toMatchObject({ ok: true, procesados: 0 });
    expect(f.gmail.getCalls.get("m1")).toBe(1); // ni siquiera se vuelve a descargar
    expect(f.vistos.map((m) => m.id)).toEqual(["m1"]);
    expect(f.gmail.enviados).toHaveLength(1);
    expect(f.gmail.intentosEnvio()).toBe(1);
  });

  it("8. segundo mail no autorizado del mismo remitente dentro del cooldown -> sin segundo rebote; pasado el cooldown, rebota otra vez", async () => {
    const f = await sembrado({ dryRun: false, cooldownHoras: 24 });
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: DESCONOCIDO });
    f.avanzar(30 * SEG);
    await f.poller.cicloUnico();
    expect(f.gmail.enviados).toHaveLength(1);
    const primero = f.repo.fila("m1")!.reboteEnviadoEn!;

    // 2 h después, mismo remitente (con otra capitalización y alias +tag: misma clave de cooldown)
    f.avanzar(2 * HORA);
    llega(f, { id: "m2", from: '"Pedro" <Pedro+facturas@Desconocido.com>' });
    await f.poller.cicloUnico();
    expect(f.repo.fila("m2")).toMatchObject({ estado: "ignorado", causal: "remitente_no_autorizado", motivoIgnorado: "cooldown_rebote", reboteEnviadoEn: null });
    expect(f.gmail.enviados).toHaveLength(1);

    // 25 h después del primer rebote: vuelve a rebotar
    f.avanzar(25 * HORA);
    llega(f, { id: "m3", from: DESCONOCIDO });
    await f.poller.cicloUnico();
    expect(f.repo.fila("m3")).toMatchObject({ estado: "rebotado", causal: "remitente_no_autorizado" });
    expect(f.gmail.enviados).toHaveLength(2);
    expect(f.repo.fila("m3")!.reboteEnviadoEn!.getTime() - primero.getTime()).toBeGreaterThanOrEqual(24 * HORA);
  });

  describe("9. fallos al enviar el rebote", () => {
    it("503 (ambiguo): queda rebotado, NO se reintenta ni se duplica en el ciclo siguiente", async () => {
      const f = await sembrado({ dryRun: false });
      f.gmail.control.erroresEnvio.push(errorHttp(503, "The service is currently unavailable."));
      f.avanzar(30 * SEG);
      llega(f, { id: "m1", from: DESCONOCIDO });
      f.avanzar(30 * SEG);

      const r1 = await f.poller.cicloUnico();
      expect(r1.ok).toBe(true);
      expect(f.repo.fila("m1")).toMatchObject({ estado: "rebotado", causal: "remitente_no_autorizado" });
      expect(f.repo.fila("m1")!.reboteEnviadoEn).not.toBeNull();
      expect(f.repo.fila("m1")!.error).toMatch(/^envio_ambiguo: /); // queda rastro en la DB
      expect(f.logs.warn).toContainEqual(expect.objectContaining({ envio_ambiguo: true, accion: "rebotado" }));

      f.avanzar(60 * SEG);
      await f.poller.cicloUnico();
      f.avanzar(60 * SEG);
      await f.poller.cicloUnico();

      expect(f.gmail.intentosEnvio()).toBe(1);
      expect(f.gmail.enviados).toHaveLength(0); // el único intento "falló" (pudo salir o no; no lo repetimos)
      expect(f.repo.fila("m1")!.estado).toBe("rebotado");
    });

    it("400 (rechazo explícito): vuelve a pendiente, se reintenta en el ciclo siguiente y sale UNA vez", async () => {
      const f = await sembrado({ dryRun: false });
      f.gmail.control.erroresEnvio.push(errorHttp(400, "Invalid To header"));
      f.avanzar(30 * SEG);
      llega(f, { id: "m1", from: DESCONOCIDO });
      f.avanzar(30 * SEG);

      const r1 = await f.poller.cicloUnico();
      expect(r1.ok).toBe(false);
      expect(f.repo.fila("m1")).toMatchObject({ estado: "pendiente", reboteEnviadoEn: null, intentos: 1 });
      expect(f.gmail.enviados).toHaveLength(0);

      f.avanzar(60 * SEG);
      const r2 = await f.poller.cicloUnico();
      expect(r2).toMatchObject({ ok: true, procesados: 1 });
      expect(f.repo.fila("m1")).toMatchObject({ estado: "rebotado", causal: "remitente_no_autorizado" });
      expect(f.repo.fila("m1")!.reboteEnviadoEn).not.toBeNull();

      f.avanzar(60 * SEG);
      await f.poller.cicloUnico();
      expect(f.gmail.intentosEnvio()).toBe(2);
      expect(f.gmail.enviados).toHaveLength(1);
      expect(f.poller.estado().fallosConsecutivos).toBe(0);
    });
  });

  it("10. backlog de 120 mensajes mezclados con lote de 50: se drena en varios ciclos, cada mensaje exactamente una vez", async () => {
    const f = await sembrado({ dryRun: false, tamanoLote: 50 });

    type Esp = { id: string; esperado: { estado: string; causal?: string; motivo?: string } };
    const esperados: Esp[] = [];
    const bounceados = new Set<string>(); // clave de cooldown de quien ya recibió rebote
    for (let i = 1; i <= 120; i++) {
      const id = `m${i}`;
      const ms = T0 + i * SEG;
      const ext = `ext${i % 7}@externo.example`;
      switch (i % 6) {
        case 0: // autorizado
          f.gmail.recibir({ id, ms, from: ANA });
          esperados.push({ id, esperado: { estado: "aceptado" } });
          break;
        case 1: // no autorizado (7 remitentes distintos, repetidos)
        case 5:
          f.gmail.recibir({ id, ms, from: `"Ext" <${ext}>` });
          esperados.push({
            id,
            esperado: bounceados.has(ext)
              ? { estado: "ignorado", causal: "remitente_no_autorizado", motivo: "cooldown_rebote" }
              : { estado: "rebotado", causal: "remitente_no_autorizado" },
          });
          bounceados.add(ext);
          break;
        case 2: // spoofing de un autorizado
          f.gmail.recibir({ id, ms, from: ANA, auth: authResults("prov.com", "fail") });
          esperados.push({ id, esperado: { estado: "ignorado", causal: "remitente_no_verificado" } });
          break;
        case 3: // auto-respuesta
          f.gmail.recibir({ id, ms, from: `"Ext" <${ext}>`, extra: [["Auto-Submitted", "auto-replied"]] });
          esperados.push({ id, esperado: { estado: "ignorado", motivo: "auto_submitted" } });
          break;
        case 4: // inactivo (un único remitente: 1 rebote y el resto cooldown)
          f.gmail.recibir({ id, ms, from: '"Baja" <baja@prov.com>' });
          esperados.push({
            id,
            esperado: bounceados.has("baja@prov.com")
              ? { estado: "ignorado", causal: "remitente_inactivo", motivo: "cooldown_rebote" }
              : { estado: "rebotado", causal: "remitente_inactivo" },
          });
          bounceados.add("baja@prov.com");
          break;
      }
    }
    f.avanzar(200 * SEG);

    const ciclos = await f.drenar();
    expect(ciclos.length).toBeGreaterThanOrEqual(3);
    expect(ciclos.every((c) => c.ok)).toBe(true);
    expect(ciclos.map((c) => c.procesados).reduce((a, b) => a + b, 0)).toBe(120);

    // Cada mensaje: una descarga y un paso por el Gate.
    expect(f.vistos).toHaveLength(120);
    expect(new Set(f.vistos.map((m) => m.id)).size).toBe(120);
    for (const [id, n] of f.gmail.getCalls) expect(n, id).toBe(1);

    for (const { id, esperado } of esperados) {
      const fila = f.repo.fila(id)!;
      expect(fila.estado, id).toBe(esperado.estado);
      expect(fila.causal ?? undefined, id).toBe(esperado.causal);
      expect(fila.motivoIgnorado ?? undefined, id).toBe(esperado.motivo);
    }
    const porEstado = (e: string) => f.repo.filas().filter((x) => x.estado === e).length;
    expect(f.repo.filas()).toHaveLength(120);
    expect(porEstado("aceptado")).toBe(20);
    expect(porEstado("pendiente")).toBe(0);
    expect(porEstado("error")).toBe(0);
    expect(porEstado("rebotado") + porEstado("ignorado")).toBe(100);

    // Un rebote por remitente distinto: 7 externos + 1 inactivo.
    expect(bounceados.size).toBe(8);
    expect(f.gmail.enviados).toHaveLength(8);
    expect(porEstado("rebotado")).toBe(8);
    const destinos = f.gmail.enviados.map((e) => decodificarRaw(e.raw).headers.get("to")).sort();
    expect(new Set(destinos).size).toBe(8);
  });

  it("11. falla de credenciales (invalid_grant) varios ciclos y recuperación: no se pierde nada y queda registrado para atención", async () => {
    const f = await sembrado({ dryRun: false });
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: DESCONOCIDO });
    f.avanzar(30 * SEG);

    f.gmail.control.errorList = errorInvalidGrant();
    for (let i = 1; i <= 3; i++) {
      const r = await f.poller.cicloUnico();
      expect(r).toMatchObject({ ok: false, requiereAtencion: true, motivo: "gmail_auth_invalida" });
      expect(f.poller.estado()).toMatchObject({ fallosConsecutivos: i });
      f.avanzar(60 * SEG);
      if (i === 2) llega(f, { id: "m2", from: ANA }); // llega un mail durante la caída
    }
    expect(f.repo.filas()).toHaveLength(0); // nada se procesó
    expect(f.gmail.intentosEnvio()).toBe(0);

    const durante = await evaluarHealth(async () => 1, 2000, () => f.poller.estado());
    expect(durante.status).toBe(200); // la salud de la DB manda el status
    expect(durante.body.poller).toMatchObject({ fallosConsecutivos: 3, hayError: true, colgado: false });

    const atencion = f.logs.error.filter((l: any) => l.requiere_atencion === true && l.evento === "gmail_auth_invalida");
    expect(atencion).toHaveLength(3);

    // Recuperación (se renovó el refresh token)
    f.gmail.control.errorList = null;
    const r = await f.poller.cicloUnico();
    expect(r).toMatchObject({ ok: true, procesados: 2 });
    expect(f.repo.fila("m1")).toMatchObject({ estado: "rebotado" });
    expect(f.repo.fila("m2")).toMatchObject({ estado: "aceptado" });
    expect(f.gmail.enviados).toHaveLength(1);
    expect(f.poller.estado()).toMatchObject({ fallosConsecutivos: 0, ultimoError: null });
    const despues = await evaluarHealth(async () => 1, 2000, () => f.poller.estado());
    expect(despues.body.poller).toMatchObject({ fallosConsecutivos: 0, hayError: false });
    expect(despues.body.poller?.ultimoCicloOkEn).toEqual(new Date(f.reloj()));
  });

  it("12. mail con PDF de un autorizado: los adjuntos llegan mapeados al Gate (la extracción es del Bloque E)", async () => {
    const f = await sembrado();
    f.avanzar(30 * SEG);
    llega(f, { id: "m1", from: ANA, pdf: { nombre: "factura-0001-00001234.pdf", attachmentId: "ANGjdJ_Xy12", tamano: 48_213 } });
    f.avanzar(30 * SEG);

    await f.poller.cicloUnico();

    expect(f.vistos).toHaveLength(1);
    const visto = f.vistos[0]!;
    expect(visto.adjuntos).toEqual([
      {
        nombre: "factura-0001-00001234.pdf",
        mimeType: "application/pdf",
        attachmentId: "ANGjdJ_Xy12",
        data: null,
        contentId: null,
        inline: false,
        tamano: 48_213,
      },
    ]);
    expect(visto.omitidas).toBe(0);
    expect(visto.threadId).toBe("th-m1");
    expect(visto.from).toBe(ANA);
    expect(f.repo.fila("m1")).toMatchObject({ estado: "aceptado" });
    expect(f.gmail.enviados).toHaveLength(0);
  });
});
