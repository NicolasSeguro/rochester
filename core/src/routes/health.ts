import type { FastifyInstance } from "fastify";

export type HealthResultado = {
  status: 200 | 503;
  body: { ok: boolean; service: "rochester-core"; db: "connected" | "unreachable" };
};

/** Pura: el ping a la DB se inyecta, así se testea sin conexión real. */
export async function evaluarHealth(
  ping: () => Promise<unknown>,
  timeoutMs = 2000,
): Promise<HealthResultado> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, rechazar) => {
      timer = setTimeout(() => rechazar(new Error("health timeout")), timeoutMs);
    });
    await Promise.race([ping(), timeout]);
    return { status: 200, body: { ok: true, service: "rochester-core", db: "connected" } };
  } catch {
    return { status: 503, body: { ok: false, service: "rochester-core", db: "unreachable" } };
  } finally {
    clearTimeout(timer);
  }
}

export type HealthOpciones = { ping: () => Promise<unknown> };

export async function healthRoutes(app: FastifyInstance, opciones: HealthOpciones) {
  app.get("/health", async (_, reply) => {
    const { status, body } = await evaluarHealth(opciones.ping);
    return reply.status(status).send(body);
  });
}
