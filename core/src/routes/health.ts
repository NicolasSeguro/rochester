import type { FastifyInstance } from "fastify";
import type { EstadoPoller } from "../poller/poller.js";

export type HealthResultado = {
  status: 200 | 503;
  body: {
    ok: boolean;
    service: "rochester-core";
    db: "connected" | "unreachable";
    /** Informativo: un poller con fallos NO cambia el status (solo la DB decide 200/503). */
    poller?: EstadoPoller;
  };
};

/** Pura: el ping a la DB se inyecta, así se testea sin conexión real. */
export async function evaluarHealth(
  ping: () => Promise<unknown>,
  timeoutMs = 2000,
  estadoPoller?: () => EstadoPoller | null,
): Promise<HealthResultado> {
  let poller: EstadoPoller | undefined;
  try {
    poller = estadoPoller?.() ?? undefined;
  } catch {
    poller = undefined; // leer el estado jamás debe romper el health
  }
  const extra = poller ? { poller } : {};
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, rechazar) => {
      timer = setTimeout(() => rechazar(new Error("health timeout")), timeoutMs);
    });
    await Promise.race([ping(), timeout]);
    return { status: 200, body: { ok: true, service: "rochester-core", db: "connected", ...extra } };
  } catch {
    return { status: 503, body: { ok: false, service: "rochester-core", db: "unreachable", ...extra } };
  } finally {
    clearTimeout(timer);
  }
}

export type HealthOpciones = { ping: () => Promise<unknown>; estadoPoller?: () => EstadoPoller | null };

export async function healthRoutes(app: FastifyInstance, opciones: HealthOpciones) {
  app.get("/health", async (_, reply) => {
    const { status, body } = await evaluarHealth(opciones.ping, undefined, opciones.estadoPoller);
    return reply.status(status).send(body);
  });
}
