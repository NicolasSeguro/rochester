import Fastify from "fastify";
import cors from "@fastify/cors";
import { sql } from "drizzle-orm";
import { crearApagado } from "./apagado.js";
import { cargarConfig } from "./config.js";
import { crearDb } from "./db/index.js";
import { healthRoutes } from "./routes/health.js";

const config = cargarConfig(process.env);
const { db, cerrar } = crearDb(config.databaseUrl);

const app = Fastify({ logger: true });

await app.register(cors);
await app.register(healthRoutes, { ping: () => db.execute(sql`SELECT 1`) });

app.addHook("onClose", async () => {
  await cerrar();
});

const apagar = crearApagado(() => app.close(), (codigo) => process.exit(codigo));
process.on("SIGTERM", apagar);
process.on("SIGINT", apagar);

await app.listen({ port: config.port, host: "0.0.0.0" });
