import Anthropic from "@anthropic-ai/sdk";
import Fastify from "fastify";
import cors from "@fastify/cors";
import { sql } from "drizzle-orm";
import { crearApagado } from "./apagado.js";
import { MAX_LOTE_CON_EXTRACCION, cargarConfig, tamanoLoteEfectivo } from "./config.js";
import { crearDb } from "./db/index.js";
import { cargarEnvOpcional } from "./env.js";
import { crearExtraccion } from "./extraccion/crear-extraccion.js";
import { crearFacturasRepoDrizzle } from "./facturas/repo-drizzle.js";
import { crearContadorAmbiguos } from "./gate/ambiguos.js";
import { procesarMensaje } from "./gate/procesar-mensaje.js";
import { crearGmailClientDesdeConfig, crearGmailPort } from "./gmail/adapter.js";
import { crearMensajesRepoDrizzle } from "./mensajes/repo-drizzle.js";
import { crearPoller, type Poller } from "./poller/poller.js";
import { healthRoutes } from "./routes/health.js";
import { crearRepoGruposMemoria } from "./grupos/repo-memoria.js";
import { montarGrupos } from "./routes/grupos.js";
import { crearLectorPanel, montarPanel } from "./routes/panel.js";

// Antes de leer la config: `npm run dev/start` no carga .env por sí solo (los imports no leen env al evaluarse).
cargarEnvOpcional((ruta) => process.loadEnvFile(ruta));

/** Con extracción un ciclo puede procesar varios mails con varios adjuntos (hasta ~2 min por llamada a la IA): 15 min en vez de 5. */
const CICLO_TIMEOUT_EXTRACCION_MS = 15 * 60_000;

const config = cargarConfig(process.env);
const { db, client, cerrar } = crearDb(config.databaseUrl);

const app = Fastify({ logger: true });

let poller: Poller | null = null;

if (config.gmail === null) {
  app.log.info("polling desactivado (GMAIL_POLLING_ENABLED=false): no se lee Gmail ni se envían rebotes");
  if (config.extraccion !== null) {
    app.log.warn("EXTRACCION_ENABLED=true pero GMAIL_POLLING_ENABLED=false: la extracción no hace nada sin el polling");
  }
} else {
  const gmailConfig = config.gmail;
  const repo = crearMensajesRepoDrizzle({ execute: (q) => db.execute(q) });
  // Falla al arrancar, con mensaje claro, si el tenant no existe (seed sin correr).
  const tenantId = await repo.resolverTenantId(config.tenantSlug);
  const gmail = crearGmailPort(crearGmailClientDesdeConfig(gmailConfig));

  if (config.bounceDryRun) {
    app.log.warn("BOUNCE_DRY_RUN=ON: se decide y se registra, pero NO se envía ningún rebote (ignorado/dry_run)");
  } else {
    app.log.warn("BOUNCE_DRY_RUN=OFF: los rebotes se ENVIARAN DE VERDAD a los remitentes no autorizados");
  }

  const ambiguos = crearContadorAmbiguos();

  // Extracción de facturas (opcional, EXTRACCION_ENABLED). Apagada: el Gate se comporta exactamente como antes.
  let extraccion: ReturnType<typeof crearExtraccion> | undefined;
  if (config.extraccion !== null) {
    const ex = config.extraccion;
    // Timeout explícito de 120 s por request. maxRetries queda en el default del SDK (2 reintentos ante 429/5xx/conexión):
    // son baratos y el poller además reintenta el mensaje entero sin contar intentos si igual falla.
    const client = new Anthropic({ apiKey: ex.apiKey, timeout: 120_000 });
    // Mismo estilo de adaptación que el repo de mensajes: solo se expone `execute` (y la transacción de drizzle).
    const facturas = crearFacturasRepoDrizzle({
      execute: (q) => db.execute(q),
      transaction: (fn) => db.transaction((tx) => fn({ execute: (q) => tx.execute(q) })),
    });
    extraccion = crearExtraccion({
      client,
      modelo: ex.modelo,
      limites: { maxAdjuntos: ex.maxAdjuntos, maxBytes: ex.maxBytes },
      gmail,
      facturas,
      ahora: () => new Date(),
      log: app.log,
    });
    // Sin la API key en el log.
    app.log.info(`extraccion: ON (modelo ${ex.modelo}, maxAdjuntos ${ex.maxAdjuntos}, maxBytes ${ex.maxBytes})`);
    app.log.info(`extraccion: cicloTimeoutMs subido a ${CICLO_TIMEOUT_EXTRACCION_MS} ms (un mail con varios adjuntos puede tardar varios minutos)`);
  } else {
    app.log.info("extraccion: OFF (EXTRACCION_ENABLED!=true): los mails aceptados no se leen con IA");
  }

  const tamanoLote = tamanoLoteEfectivo(config.pollBatchSize, extraccion !== undefined);
  app.log.info(
    `poller: lote efectivo ${tamanoLote}` +
      (tamanoLote !== config.pollBatchSize ? ` (POLL_BATCH_SIZE=${config.pollBatchSize} topeado a ${MAX_LOTE_CON_EXTRACCION} con extracción)` : ""),
  );

  poller = crearPoller({
    cicloTimeoutMs: extraccion ? CICLO_TIMEOUT_EXTRACCION_MS : undefined,
    gmail,
    repo,
    tenantId,
    intervaloMs: config.pollIntervalMs,
    tamanoLote,
    ahora: () => new Date(),
    log: app.log,
    procesar: async (msg) =>
      procesarMensaje(msg, {
        tenantId,
        // Se relee por mensaje: los cambios del maestro (import:autorizaciones) aplican sin reiniciar.
        maestro: await repo.cargarMaestro(tenantId),
        casillaPropia: gmailConfig.user,
        authservId: gmailConfig.authservId,
        cooldownHoras: config.bounceCooldownHours,
        ahora: () => new Date(),
        dryRun: config.bounceDryRun,
        repo,
        enviar: (r) => gmail.enviar(r),
        ambiguos,
        ...(extraccion ? { extraccion } : {}),
        log: app.log,
      }),
  });
}

await app.register(cors);
await app.register(healthRoutes, {
  ping: () => db.execute(sql`SELECT 1`),
  estadoPoller: poller ? () => poller!.estado() : undefined,
});

// Grupos no toca el poller ni la extracción. Apagado por defecto: los endpoints llevan datos de pasajeros.
const grupos = await montarGrupos(app, process.env, {
  repo: crearRepoGruposMemoria(),
  ahora: () => new Date(),
});
app.log.info(grupos.habilitado
  ? "grupos: ON (token requerido; no escribe en CQR ni manda el rooming a la IA)"
  : "grupos: OFF (GRUPOS_API_ENABLED!=true). Los endpoints de pasajeros no se publican.");

// Panel de solo lectura para el hotel (modo test). Apagado sin PANEL_LECTURA_TOKEN. Solo SELECT en transacción READ ONLY.
const panel = await montarPanel(app, process.env, {
  leer: crearLectorPanel(client as unknown as Parameters<typeof crearLectorPanel>[0], config.bounceDryRun),
  estadoPoller: poller ? () => poller!.estado() : undefined,
  modo: { bounceDryRun: config.bounceDryRun, extraccion: config.extraccion !== null, polling: config.gmail !== null },
});
app.log.info(panel.habilitado
  ? "panel: ON (GET /panel/mensajes, token requerido, solo lectura)"
  : "panel: OFF (sin PANEL_LECTURA_TOKEN)");

// APAGADO: Docker/Railway mandan SIGTERM y, tras el período de gracia (típicamente 10 s), SIGKILL. `poller.detener()`
// espera como máximo `detenerTimeoutMs` (5 s por defecto) al ciclo en vuelo; así `cerrar()` de la DB corre bien antes del
// SIGKILL. Si se sube ese tope hay que subir también el grace period de la plataforma.
//
// ALERTAS: /health responde 200/503 SOLO según el ping a la DB (un poller enfermo no debe reiniciar el contenedor).
// Para alertar hay que mirar el bloque `poller` del body: `poller.colgado` (ciclo pendiente > cicloTimeoutMs),
// `poller.obsoleto` (sin ciclos OK en max(3*intervalo, 5 min)), `poller.hayError` y `poller.fallosConsecutivos`;
// y en logs las entradas con `requiere_atencion: true` (p. ej. `gmail_auth_invalida`).
//
// Un único hook con orden explícito: primero se frena el poller (espera el ciclo en vuelo), recién después se cierra la DB.
app.addHook("onClose", async () => {
  await poller?.detener();
  await cerrar();
});

const apagar = crearApagado(() => app.close(), (codigo) => process.exit(codigo));
process.on("SIGTERM", apagar);
process.on("SIGINT", apagar);

await app.listen({ port: config.port, host: "0.0.0.0" });
poller?.iniciar();
