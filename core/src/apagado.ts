/**
 * Apagado ordenado: ejecuta `cerrar` una sola vez (SIGTERM + SIGINT seguidos no lo duplican)
 * y luego sale. Pura: `cerrar` y `salir` se inyectan.
 */
export function crearApagado(cerrar: () => Promise<void>, salir: (codigo: number) => void) {
  let enCurso: Promise<void> | null = null;
  return () => {
    enCurso ??= cerrar().then(
      () => salir(0),
      () => salir(1),
    );
    return enCurso;
  };
}
