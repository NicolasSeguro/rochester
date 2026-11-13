/**
 * Saneo de lo que devuelve la IA antes de que toque la DB. Postgres rechaza U+0000 en `text` (SQLSTATE 22021, clase 22 =
 * error PERMANENTE de datos): un solo NUL en un CAE o un CUIT haría fallar la transacción de TODO el mail, perdiendo el
 * trabajo de IA ya pagado. Se quitan los caracteres de control (se conservan \t \n \r) y los sustitutos UTF-16 sueltos se
 * reemplazan por U+FFFD.
 */

// U+0000-U+0008, U+000B, U+000C, U+000E-U+001F, U+007F
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g;
// Alto sin bajo detrás, o bajo sin alto delante.
const SUSTITUTO_SUELTO = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

export function limpiarTexto(s: string): string {
  return s.replace(CONTROL, "").replace(SUSTITUTO_SUELTO, "�");
}

/** Pura: devuelve una copia profunda con todas las cadenas (valores y claves) saneadas. No muta la entrada. */
export function limpiarCadenas<T>(valor: T): T {
  if (typeof valor === "string") return limpiarTexto(valor) as T;
  if (Array.isArray(valor)) return valor.map((x) => limpiarCadenas(x)) as T;
  if (valor !== null && typeof valor === "object") {
    const salida: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(valor)) salida[limpiarTexto(k)] = limpiarCadenas(v);
    return salida as T;
  }
  return valor;
}
