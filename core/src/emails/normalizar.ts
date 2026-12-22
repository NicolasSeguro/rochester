/**
 * Normalización única de emails del maestro y del Gate 0.
 * minúsculas, trim y sin tildes: `tesorería@rochester-hotel.com` queda
 * `tesoreria@rochester-hotel.com`. No toca puntos ni `+alias`.
 */
export function normalizarEmail(valor: string): string {
  return valor
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "");
}

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;

export function emailValido(valor: string): boolean {
  return EMAIL_RE.test(valor);
}
