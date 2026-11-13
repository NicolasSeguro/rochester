import type { ResultadoExtraccion } from "./extraer.js";

/**
 * Caché en proceso de resultados de la IA, por `${gmailMessageId}:${attachmentId}`. Existe para que una falla
 * transitoria en el adjunto N no obligue a pagar de nuevo los adjuntos 1..N-1 cuando el poller reintenta el mensaje.
 * Acotada (100 entradas, LRU) y con TTL de 1 hora. Se pierde al reiniciar el proceso: es una optimización de costo,
 * nunca una fuente de verdad (la idempotencia real la da la DB). Solo se guardan resultados EXITOSOS.
 */
export type CacheExtraccion = {
  get(clave: string): ResultadoExtraccion | undefined;
  set(clave: string, valor: ResultadoExtraccion): void;
  size(): number;
};

export function crearCacheExtraccion(o: { max?: number; ttlMs?: number; ahora: () => Date }): CacheExtraccion {
  const max = o.max ?? 100;
  const ttlMs = o.ttlMs ?? 3_600_000;
  // Map conserva el orden de inserción: la primera clave es la menos usada (get/set re-insertan al final).
  const m = new Map<string, { valor: ResultadoExtraccion; venceEn: number }>();
  return {
    get(clave) {
      const e = m.get(clave);
      if (!e) return undefined;
      if (o.ahora().getTime() > e.venceEn) {
        m.delete(clave);
        return undefined;
      }
      m.delete(clave);
      m.set(clave, e);
      return e.valor;
    },
    set(clave, valor) {
      m.delete(clave);
      m.set(clave, { valor, venceEn: o.ahora().getTime() + ttlMs });
      while (m.size > max) m.delete(m.keys().next().value as string);
    },
    size: () => m.size,
  };
}
