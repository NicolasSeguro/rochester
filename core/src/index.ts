import Fastify from "fastify";
import cors from "@fastify/cors";
import { sql } from "drizzle-orm";
import { crearApagado } from "./apagado.js";
import { cargarConfig } from "./config.js";
import { crearDb } from "./db/index.js";
import { cargarEnvOpcional } from "./env.js";
import { crearContadorAmbiguos } from "./gate/ambiguos.js";
import { procesarMensaje } from "./gate/procesar-mensaje.js";
import { crearGmailClientDesdeConfig, crearGmailPort } from "./gmail/adapter.js";
import { crearMensajesRepoDrizzle } from "./mensajes/repo-drizzle.js";
import { crearPoller, type Poller } from "./poller/poller.js";
import { healthRoutes } from "./routes/health.js";

// Antes de leer la config: `npm run dev/start` no carga .env por sí solo (los imports no leen env al evaluarse).
cargarEnvOpcional((ruta) => process.loadEnvFile(ruta));

const config = cargarConfig(process.env);
const { db, cerrar } = crearDb(config.databaseUrl);

const app = Fastify({ logger: true });

let poller: Poller | null = null;

if (config.gmail === null) {
  app.log.info("polling desactivado (GMAIL_POLLING_ENABLED=false): no se lee Gmail ni se envían rebotes");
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

  poller = crearPoller({
    gmail,
    repo,
    tenantId,
    intervaloMs: config.pollIntervalMs,
    tamanoLote: config.pollBatchSize,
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
        log: app.log,
      }),
  });
}

await app.register(cors);
await app.register(healthRoutes, {
  ping: () => db.execute(sql`SELECT 1`),
  estadoPoller: poller ? () => poller!.estado() : undefined,
});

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
