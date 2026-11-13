/**
 * Detecta un patrón sospechoso: varios adjuntos de mensajes DISTINTOS rechazados con un error permanente del proveedor
 * de IA (400/413/422...). Un documento malo es normal; cinco seguidos en poco tiempo apuntan a un bug en la forma del
 * request (o en la configuración) que estaría dejando facturas sin extraer en silencio.
 * `max` mensajes distintos en `ventanaMs` -> avisa UNA vez y se silencia `silencioMs` (mismo esquema que gate/ambiguos.ts).
 */
export function crearEscaladorRequestInvalida(o: { max?: number; ventanaMs?: number; silencioMs?: number } = {}) {
  const max = o.max ?? 5;
  const ventanaMs = o.ventanaMs ?? 15 * 60_000;
  const silencioMs = o.silencioMs ?? 15 * 60_000;
  let eventos: { t: number; id: string }[] = [];
  let ultimoAviso: number | null = null;
  return {
    /** Registra un rechazo permanente; devuelve true si corresponde emitir el aviso. */
    registrar(gmailMessageId: string, ahora: Date): boolean {
      const t = ahora.getTime();
      eventos = [...eventos.filter((x) => t - x.t < ventanaMs), { t, id: gmailMessageId }];
      if (new Set(eventos.map((x) => x.id)).size < max) return false;
      if (ultimoAviso !== null && t - ultimoAviso < silencioMs) return false;
      ultimoAviso = t;
      return true;
    },
  };
}

export type EscaladorRequestInvalida = ReturnType<typeof crearEscaladorRequestInvalida>;
