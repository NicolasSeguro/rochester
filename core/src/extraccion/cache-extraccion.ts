import type { ResultadoExtraccion } from "./extraer.js";

/**
 * Caché en proceso de resultados de la IA, por `sha256(bytes):mediaType` (se calcula tras descargar). Así:
 *  - una falla transitoria en el adjunto N no obliga a pagar de nuevo los adjuntos 1..N-1 en el reintento, aunque Gmail
 *    cambie los attachmentId entre llamadas;
 *  - el mismo PDF recibido en varios mails dentro del TTL se paga una sola vez.
 * Se guardan solo strings de clave (hash) y el resultado, nunca los buffers. `origen` es el gmailMessageId que pagó la
 * llamada: el resumen cuenta los tokens de un hit solo si el origen es el mismo mensaje.
 * Acotada (100 entradas, LRU) y con TTL de 1 hora. Se pierde al reiniciar el proceso: es una optimización de costo,
 * nunca una fuente de verdad (la idempotencia real la da la DB). Solo se guardan resultados EXITOSOS.
 */
export type EntradaCache = { valor: ResultadoExtraccion; origen: string };

export type CacheExtraccion = {
  get(clave: string): EntradaCache | undefined;
  set(clave: string, valor: ResultadoExtraccion, origen: string): void;
  size(): number;
  claves(): string[];
};

export function crearCacheExtraccion(o: { max?: number; ttlMs?: number; ahora: () => Date }): CacheExtraccion {
  const max = o.max ?? 100;
  const ttlMs = o.ttlMs ?? 3_600_000;
  // Map conserva el orden de inserción: la primera clave es la menos usada (get/set re-insertan al final).
  const m = new Map<string, EntradaCache & { venceEn: number }>();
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
      return { valor: e.valor, origen: e.origen };
    },
    set(clave, valor, origen) {
      m.delete(clave);
      m.set(clave, { valor, origen, venceEn: o.ahora().getTime() + ttlMs });
      while (m.size > max) m.delete(m.keys().next().value as string);
    },
    size: () => m.size,
    claves: () => [...m.keys()],
  };
}
