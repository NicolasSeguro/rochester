/**
 * Detector barato de envíos ambiguos repetidos: `max` en `ventanaMs` -> avisa UNA vez y se silencia `silencioMs`.
 * Una sola falla ambigua es esperable (timeout puntual); varias seguidas suelen indicar un problema real (Gmail caído,
 * bug) que estaría perdiendo avisos de rebote en silencio.
 */
export function crearContadorAmbiguos(o: { max?: number; ventanaMs?: number; silencioMs?: number } = {}) {
  const max = o.max ?? 5;
  const ventanaMs = o.ventanaMs ?? 15 * 60_000;
  const silencioMs = o.silencioMs ?? 15 * 60_000;
  let eventos: number[] = [];
  let ultimoAviso: number | null = null;
  return {
    /** Registra un envío ambiguo; devuelve true si corresponde emitir el aviso reiterado. */
    registrar(ahora: Date): boolean {
      const t = ahora.getTime();
      eventos = [...eventos.filter((x) => t - x < ventanaMs), t];
      if (eventos.length < max) return false;
      if (ultimoAviso !== null && t - ultimoAviso < silencioMs) return false;
      ultimoAviso = t;
      return true;
    },
  };
}
