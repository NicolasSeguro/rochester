/**
 * Carga un archivo .env si existe. `process.loadEnvFile` NO pisa variables que ya estén en el entorno (verificado en
 * Node 24: con FOO ya seteada conserva el valor del entorno), así que lo real (Railway, shell) siempre gana.
 * Un .env ausente (ENOENT) es normal; cualquier otro error se propaga.
 */
export function cargarEnvOpcional(cargar: (ruta: string) => void, ruta = ".env"): void {
  try {
    cargar(ruta);
  } catch (e) {
    if ((e as { code?: string }).code !== "ENOENT") throw e;
  }
}
