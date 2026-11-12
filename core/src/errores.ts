/**
 * Texto de error SEGURO para logs, columna `error` y /health.
 * `DrizzleQueryError.message` es "Failed query: <sql>\nparams: <params>": arrastra remitente/asunto (PII).
 * Regla: nunca se emite SQL ni params; de un error de consulta solo sale el mensaje del driver (`cause`).
 */
export const MAX_LARGO_ERROR_SEGURO = 300;
const GENERICO = "error desconocido";

function esErrorDeConsulta(e: object): boolean {
  const o = e as { query?: unknown; params?: unknown; message?: unknown };
  return (
    "query" in o ||
    "params" in o ||
    (typeof o.message === "string" && o.message.startsWith("Failed query"))
  );
}

function limpiar(texto: string): string {
  const corte = texto.search(/\bparams:/i);
  const sinParams = corte >= 0 ? texto.slice(0, corte) : texto;
  return sinParams.trim().slice(0, MAX_LARGO_ERROR_SEGURO);
}

export function sanitizarError(e: unknown, profundidad = 0): string {
  if (typeof e === "string") return limpiar(e) || GENERICO;
  if (!(e instanceof Error)) return GENERICO;

  if (esErrorDeConsulta(e)) {
    const causa = (e as { cause?: unknown }).cause;
    if (causa !== undefined && profundidad < 5) {
      const s = sanitizarError(causa, profundidad + 1);
      if (s !== GENERICO) return s;
    }
    return `${e.name || "Error"}: consulta fallida`;
  }
  return limpiar(e.message) || e.name || GENERICO;
}
