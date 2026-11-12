import { detalleError, esHttp404, sanitizarError } from "../errores.js";
import type { LogMinimo } from "../gate/procesar-mensaje.js";
import type { GmailPort, MensajeGmail } from "../gmail/port.js";
import { esTerminal, type MensajesRepo } from "../mensajes/repo.js";

/**
 * Poller de Gmail. Reglas (ver doc de `GmailPort.listarNuevos`):
 *
 * CURSOR (`sync_state.ultimo_poll_ok_en`)
 *  - Primera corrida (sin cursor): se siembra con `ahora()` (instante de arranque) y se persiste. Nunca se escanea historial.
 *  - Tras procesar `ids` oldest-first: si NO hubo fallo y `ventanaCompleta` -> cursor = `cotaSuperior`; si no ->
 *    cursor = `fechaInterna` del último mensaje procesado POR COMPLETO. Nunca se avanza más allá de trabajo sin
 *    procesar y nunca se retrocede (`guardarCursor` es monótono y además acá solo se guarda si es mayor).
 *  - Si `hayMas` y el ciclo salió bien se relista de inmediato; si no, se espera `intervaloMs`.
 *
 * MENSAJE VENENO
 *  - Los errores TRANSITORIOS (red, 5xx, 429, cuota, timeouts, 401/403; ver `clasificarError`) NO cuentan intentos: frenan
 *    el lote, dejan el cursor en el último completo y se reintentan indefinidamente con backoff (nunca se pierde un mensaje por una caída).
 *  - Un fallo PERMANENTE incrementa `intentos` (en la fila, creándola si todavía no existía). Con
 *    intentos < maxIntentos el lote SE DETIENE (el cursor queda en el último completo) y el ciclo cuenta como fallido.
 *  - Con intentos >= maxIntentos el mensaje pasa a `error` (terminal, con el texto del error, log ERROR) y se
 *    trata como procesado: `conocidos` lo filtra desde entonces y el resto del lote sigue.
 *
 * PLANIFICACIÓN: setTimeout encadenado (jamás dos ciclos a la vez), backoff exponencial con jitter ante ciclos
 * fallidos (tope 5 min). Nada de lo que ocurra dentro de un ciclo escapa como excepción.
 */

export type Agenda = {
  /** Programa `fn` dentro de `ms`; devuelve la función que lo cancela. */
  programar(fn: () => void, ms: number): () => void;
};

export const agendaReal: Agenda = {
  programar(fn, ms) {
    const t = setTimeout(fn, ms);
    t.unref(); // el servidor HTTP es quien mantiene vivo el proceso
    return () => clearTimeout(t);
  },
};

export type ResultadoCiclo = {
  ok: boolean;
  procesados: number;
  hayMas: boolean;
  error?: string;
  /** El error requiere intervención humana (credenciales, etc.): se loguea con `requiere_atencion: true`. */
  requiereAtencion?: boolean;
  motivo?: string;
};

export type EstadoPoller = {
  corriendo: boolean;
  ultimoCicloOkEn: Date | null;
  ultimoError: string | null;
  fallosConsecutivos: number;
  cursor: Date | null;
  /** Hay un ciclo pendiente más allá de `cicloTimeoutMs`. Se limpia solo cuando ese ciclo termina. */
  colgado: boolean;
  /** Último ciclo OK (o el arranque, si nunca hubo uno) más viejo que max(3*intervaloMs, 5 min). */
  obsoleto: boolean;
};

export type RepoPoller = Pick<
  MensajesRepo,
  "leerCursor" | "guardarCursor" | "conocidos" | "marcar" | "incrementarIntentos" | "registrarSiNuevo"
>;

export type OpcionesPoller = {
  gmail: GmailPort;
  repo: RepoPoller;
  procesar: (msg: MensajeGmail) => Promise<unknown>;
  tenantId: string;
  intervaloMs: number;
  ahora: () => Date;
  log: LogMinimo;
  maxIntentos?: number;
  tamanoLote?: number;
  /** Inyectables para tests. */
  agenda?: Agenda;
  azar?: () => number;
  backoffMaxMs?: number;
  /** Un ciclo que supera esto se marca `colgado` (default 5 min). No se lanza otro mientras siga pendiente. */
  cicloTimeoutMs?: number;
  /** Tope de espera de `detener()` por el ciclo en vuelo (default 5 s). */
  detenerTimeoutMs?: number;
};

const textoError = sanitizarError;

/** Intentos de 404 consecutivos antes de dar por no disponible un mensaje. */
export const INTENTOS_404 = 3;

export function crearPoller(o: OpcionesPoller) {
  const { gmail, repo, procesar, tenantId, intervaloMs, ahora } = o;
  // Un logger que lanza jamás debe tumbar un ciclo ni el lazo.
  const seguro = (f: (obj: object, msg?: string) => void) => (obj: object, msg?: string) => {
    try {
      f.call(o.log, obj, msg);
    } catch {
      /* sin nada más que hacer */
    }
  };
  const log: LogMinimo = { info: seguro(o.log.info), warn: seguro(o.log.warn), error: seguro(o.log.error) };
  const maxIntentos = o.maxIntentos ?? 10;
  const tamanoLote = o.tamanoLote ?? 50;
  const agenda = o.agenda ?? agendaReal;
  const azar = o.azar ?? Math.random;
  const backoffMax = o.backoffMaxMs ?? 300_000;
  const cicloTimeoutMs = o.cicloTimeoutMs ?? 300_000;
  const detenerTimeoutMs = o.detenerTimeoutMs ?? 5_000;
  const creadoEn = ahora();
  const umbralObsoletoMs = Math.max(3 * intervaloMs, 300_000);

  let corriendo = false;
  let ultimoCicloOkEn: Date | null = null;
  let ultimoError: string | null = null;
  let fallos = 0;
  let cursorVisto: Date | null = null;
  let enCurso: Promise<ResultadoCiclo> | null = null;
  let cancelarTimer: (() => void) | null = null;
  let colgado = false;
  let watchdogDisparado = false;

  /** Cuenta un fallo del mensaje `id`. Devuelve true si es veneno (se saltea) y false si hay que frenar el lote. */
  async function contarFallo(id: string, msg: MensajeGmail | null, texto: string): Promise<boolean> {
    // La fila puede no existir (falló `obtener` o `procesar` antes de registrarla): se asegura sin pisar la existente.
    const fila = await repo.registrarSiNuevo({
      tenantId,
      gmailMessageId: id,
      threadId: msg?.threadId ?? "",
      remitente: null,
      asunto: null,
    });
    if (esTerminal(fila.estado)) {
      log.warn({ gmailMessageId: id, estado: fila.estado }, "falló pero el mensaje ya estaba en estado terminal; se da por procesado");
      return true;
    }
    const intentos = await repo.incrementarIntentos(tenantId, fila.id, texto);
    if (intentos >= maxIntentos) {
      await repo.marcar(tenantId, fila.id, { estado: "error", error: texto });
      log.error({ gmailMessageId: id, intentos, err: texto, requiere_atencion: true }, "mensaje veneno: se marca 'error' y se saltea");
      return true;
    }
    log.warn({ gmailMessageId: id, intentos, maxIntentos, err: texto }, "falló el procesamiento; se reintenta en el próximo ciclo");
    return false;
  }

  /**
   * 404 al obtener: casi siempre es un mail borrado, pero la consistencia eventual de Gmail (o un proxy mal
   * configurado) también puede dar 404 transitorios sobre una factura legítima. Por eso NO se descarta de entrada:
   * cuenta intentos (la fila queda `pendiente`) y recién al `INTENTOS_404`-ésimo se ignora (terminal).
   * Devuelve true si ya se ignoró (se puede seguir con el lote) y false si hay que frenar el lote.
   */
  async function noDisponible(id: string): Promise<boolean> {
    const fila = await repo.registrarSiNuevo({ tenantId, gmailMessageId: id, threadId: "", remitente: null, asunto: null });
    if (esTerminal(fila.estado)) return true;
    const intentos = await repo.incrementarIntentos(tenantId, fila.id, "mensaje_no_disponible");
    if (intentos >= INTENTOS_404) {
      await repo.marcar(tenantId, fila.id, { estado: "ignorado", motivoIgnorado: "mensaje_no_disponible" });
      log.warn({ gmailMessageId: id, intentos }, "mensaje_no_disponible: Gmail devolvió 404 repetidamente; se ignora");
      return true;
    }
    log.warn({ gmailMessageId: id, intentos, maximo: INTENTOS_404 }, "mensaje_no_disponible: 404 al obtener; se reintenta en el próximo ciclo");
    return false;
  }

  async function ciclo(): Promise<ResultadoCiclo> {
    let cur = await repo.leerCursor(tenantId);
    if (!cur) {
      cur = ahora();
      await repo.guardarCursor(tenantId, cur);
      log.info({ cursor: cur.toISOString() }, "cursor sembrado con el instante de arranque (no se escanea historial)");
    }
    cursorVisto = cur;

    const r = await gmail.listarNuevos({
      desde: cur,
      max: tamanoLote,
      conocidos: (ids) => repo.conocidos(tenantId, ids),
    });

    let ultima: Date | null = null;
    let procesados = 0;
    let fallo: unknown = null;
    const adelantar = (f: Date) => {
      if (!ultima || f > ultima) ultima = f;
    };

    try {
      for (const id of r.ids) {
        let msg: MensajeGmail | null = null;
        let enObtener = true;
        try {
          msg = await gmail.obtener(id);
          enObtener = false;
          await procesar(msg);
          adelantar(msg.fechaInterna);
          procesados++;
        } catch (e) {
          if (enObtener && esHttp404(e)) {
            if (await noDisponible(id)) {
              procesados++;
              continue;
            }
            fallo = e; // head-of-line: el lote se frena unos ciclos hasta confirmar si el mail existe
            break;
          }
          const texto = textoError(e);
          const { clase, requiereAtencion } = detalleError(e);
          if (clase === "transitorio") {
            // Infraestructura (red, 5xx, cuota, credenciales): NO es culpa del mensaje. No cuenta intentos;
            // se frena el lote y se reintenta (con backoff) mientras haga falta.
            if (requiereAtencion) {
              const motivo = detalleError(e).motivo ?? "requiere_atencion";
              log.error({ gmailMessageId: id, err: texto, requiere_atencion: true, evento: motivo }, motivo);
            } else {
              log.warn({ gmailMessageId: id, err: texto }, "error transitorio de infraestructura; se reintenta sin contar intentos");
            }
            fallo = e;
            break;
          }
          const veneno = await contarFallo(id, msg, texto);
          if (!veneno) {
            fallo = e;
            break;
          }
          if (msg) adelantar(msg.fechaInterna);
          procesados++;
        }
      }
    } catch (e) {
      // Falló el propio conteo (DB caída): se frena el lote; lo ya completo igual se persiste abajo.
      fallo = e;
    }

    const objetivo: Date | null = fallo === null && r.ventanaCompleta ? r.cotaSuperior : ultima;
    if (objetivo && objetivo > cur) {
      await repo.guardarCursor(tenantId, objetivo);
      cursorVisto = objetivo;
    }

    if (fallo !== null) {
      const d = detalleError(fallo);
      return { ok: false, procesados, hayMas: false, error: textoError(fallo), requiereAtencion: d.requiereAtencion, motivo: d.motivo };
    }
    return { ok: true, procesados, hayMas: r.hayMas && procesados > 0 };
  }

  async function ejecutar(): Promise<ResultadoCiclo> {
    let res: ResultadoCiclo;
    try {
      res = await ciclo();
    } catch (e) {
      const d = detalleError(e);
      res = { ok: false, procesados: 0, hayMas: false, error: textoError(e), requiereAtencion: d.requiereAtencion, motivo: d.motivo };
    }
    const yaContado = watchdogDisparado; // el watchdog ya sumó este ciclo como fallido
    watchdogDisparado = false;
    colgado = false;
    if (res.ok) {
      ultimoCicloOkEn = ahora();
      ultimoError = null;
      fallos = 0;
    } else {
      if (!yaContado) fallos++;
      ultimoError = res.error ?? "error desconocido";
      if (res.requiereAtencion) {
        const motivo = res.motivo ?? "requiere_atencion";
        log.error({ fallosConsecutivos: fallos, err: ultimoError, requiere_atencion: true, evento: motivo }, motivo);
      } else {
        log.error({ fallosConsecutivos: fallos, err: ultimoError }, "ciclo de polling fallido");
      }
    }
    return res;
  }

  /** Un solo ciclo a la vez: llamadas concurrentes comparten el que está en vuelo. */
  function cicloUnico(): Promise<ResultadoCiclo> {
    if (enCurso) return enCurso;
    // Watchdog: NO cancela ni solapa nada; solo hace visible el cuelgue. El ciclo sigue siendo `enCurso`.
    const cancelarWd = agenda.programar(() => {
      colgado = true;
      watchdogDisparado = true;
      fallos++;
      ultimoError = `ciclo colgado: supera ${cicloTimeoutMs} ms`;
      log.error({ fallosConsecutivos: fallos, requiere_atencion: true }, "ciclo de polling colgado (watchdog)");
    }, cicloTimeoutMs);
    enCurso = ejecutar().finally(() => {
      cancelarWd();
      enCurso = null;
    });
    return enCurso;
  }

  function espera(res: ResultadoCiclo): number {
    if (!res.ok) {
      const exp = Math.min(backoffMax, intervaloMs * 2 ** Math.min(fallos - 1, 30));
      return Math.max(intervaloMs, Math.round(exp * (0.5 + 0.5 * azar())));
    }
    return res.hayMas ? 0 : intervaloMs;
  }

  /** Cada iniciar()/detener() abre una generación nueva: un `correr` viejo (p. ej. un ciclo colgado que por fin termina) no reprograma. */
  let generacion = 0;

  function programar(ms: number, gen: number) {
    if (!corriendo || gen !== generacion) return;
    const disparo = () => {
      cancelarTimer = null;
      void correr(gen).catch((e) => log.error({ err: textoError(e) }, "error inesperado en el lazo del poller"));
    };
    try {
      cancelarTimer = agenda.programar(disparo, ms);
    } catch (e) {
      // La agenda inyectada falló: se cae al timer real para no dejar el lazo muerto.
      log.error({ err: textoError(e) }, "no se pudo programar el próximo ciclo; se usa el timer por defecto");
      cancelarTimer = agendaReal.programar(disparo, ms);
    }
  }

  async function correr(gen: number) {
    const res = await cicloUnico();
    programar(espera(res), gen);
  }

  return {
    cicloUnico,
    iniciar() {
      if (corriendo) return;
      corriendo = true;
      programar(0, ++generacion);
    },
    async detener() {
      corriendo = false;
      generacion++;
      cancelarTimer?.();
      cancelarTimer = null;
      const pendiente = enCurso;
      if (!pendiente) return;
      // Espera acotada: un ciclo colgado no puede bloquear el apagado.
      await new Promise<void>((resolver) => {
        const cancelar = agenda.programar(() => {
          log.warn({ detenerTimeoutMs }, "detener: el ciclo en vuelo no terminó a tiempo; se continúa con el apagado");
          resolver();
        }, detenerTimeoutMs);
        void pendiente.then(() => {
          cancelar();
          resolver();
        });
      });
    },
    estado(): EstadoPoller {
      const ref = ultimoCicloOkEn ?? creadoEn;
      return {
        corriendo,
        ultimoCicloOkEn,
        ultimoError,
        fallosConsecutivos: fallos,
        cursor: cursorVisto,
        colgado,
        obsoleto: ahora().getTime() - ref.getTime() > umbralObsoletoMs,
      };
    },
  };
}

export type Poller = ReturnType<typeof crearPoller>;
