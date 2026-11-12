import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema.js";

/**
 * Factory: importar este módulo NO abre ninguna conexión.
 * La URL llega validada desde `cargarConfig`.
 */
export function crearDb(url: string) {
  const client = postgres(url, { max: 10 });
  const db = drizzle(client, { schema });
  return { db, client, cerrar: () => client.end() };
}

export type Db = ReturnType<typeof crearDb>["db"];
