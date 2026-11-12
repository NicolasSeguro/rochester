/**
 * Parseo y validación PURA del CSV del maestro de autorizaciones.
 * Sin I/O: recibe el texto y devuelve filas válidas + errores por línea.
 */

export const COLUMNAS_REQUERIDAS = [
  "nombre",
  "email",
  "whatsapp",
  "rubro",
  "cc",
  "tope_por_factura",
  "tope_mensual",
] as const;

export type FilaAutorizacion = {
  nombre: string;
  /** Siempre en minúsculas: es la clave de upsert (lower(email)). */
  email: string;
  whatsapp: string | null;
  rubro: string | null;
  cc: string | null;
  /** String numérico listo para columnas `numeric` de Postgres. */
  topePorFactura: string | null;
  topeMensual: string | null;
};

export type ErrorCsv = { linea: number; mensaje: string };

export type ResultadoCsv = { filas: FilaAutorizacion[]; errores: ErrorCsv[] };

const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/;
const NUMERO_RE = /^\d+(\.\d{1,2})?$/;

type Registro = { linea: number; celdas: string[] };

/** Tokenizador RFC 4180: comillas, comillas escapadas ("") y saltos de línea dentro de campos. */
function tokenizar(texto: string): Registro[] {
  const registros: Registro[] = [];
  let celdas: string[] = [];
  let actual = "";
  let enComillas = false;
  let linea = 1;
  let lineaInicio = 1;

  const cerrarCelda = () => {
    celdas.push(actual);
    actual = "";
  };
  const cerrarRegistro = () => {
    cerrarCelda();
    registros.push({ linea: lineaInicio, celdas });
    celdas = [];
  };

  for (let i = 0; i < texto.length; i++) {
    const c = texto[i]!;
    if (enComillas) {
      if (c === '"') {
        if (texto[i + 1] === '"') {
          actual += '"';
          i++;
        } else {
          enComillas = false;
        }
      } else {
        if (c === "\n") linea++;
        actual += c;
      }
      continue;
    }
    if (c === '"' && actual === "") {
      enComillas = true;
    } else if (c === ",") {
      cerrarCelda();
    } else if (c === "\r") {
      // se consume junto con el \n siguiente (o suelto)
      if (texto[i + 1] === "\n") i++;
      cerrarRegistro();
      linea++;
      lineaInicio = linea;
    } else if (c === "\n") {
      cerrarRegistro();
      linea++;
      lineaInicio = linea;
    } else {
      actual += c;
    }
  }
  if (actual !== "" || celdas.length > 0) cerrarRegistro();
  return registros;
}

const vacioONull = (v: string): string | null => (v === "" ? null : v);

export function parsearAutorizacionesCsv(texto: string): ResultadoCsv {
  const limpio = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
  const registros = tokenizar(limpio);

  if (registros.length === 0) {
    return { filas: [], errores: [{ linea: 1, mensaje: "El archivo está vacío" }] };
  }

  const [cabecera, ...datos] = registros as [Registro, ...Registro[]];
  const nombresColumnas = cabecera.celdas.map((c) => c.trim().toLowerCase());
  const faltantes = COLUMNAS_REQUERIDAS.filter((c) => !nombresColumnas.includes(c));
  if (faltantes.length > 0) {
    return {
      filas: [],
      errores: [{ linea: cabecera.linea, mensaje: `Faltan columnas en el header: ${faltantes.join(", ")}` }],
    };
  }

  const idx = Object.fromEntries(COLUMNAS_REQUERIDAS.map((c) => [c, nombresColumnas.indexOf(c)])) as Record<
    (typeof COLUMNAS_REQUERIDAS)[number],
    number
  >;

  const filas: FilaAutorizacion[] = [];
  const errores: ErrorCsv[] = [];
  const emailsVistos = new Set<string>();

  for (const { linea, celdas } of datos) {
    if (celdas.every((c) => c.trim() === "")) continue; // fila vacía

    if (celdas.length !== nombresColumnas.length) {
      errores.push({
        linea,
        mensaje: `Cantidad de columnas incorrecta: esperadas ${nombresColumnas.length}, recibidas ${celdas.length}`,
      });
      continue;
    }

    const valor = (col: (typeof COLUMNAS_REQUERIDAS)[number]) => (celdas[idx[col]] ?? "").trim();

    const nombre = valor("nombre");
    const email = valor("email").toLowerCase();

    if (nombre === "") {
      errores.push({ linea, mensaje: "nombre es obligatorio" });
      continue;
    }
    if (email === "") {
      errores.push({ linea, mensaje: "email es obligatorio (es la clave del upsert)" });
      continue;
    }
    if (!EMAIL_RE.test(email)) {
      errores.push({ linea, mensaje: `email inválido: "${email}"` });
      continue;
    }

    const topes: Record<"tope_por_factura" | "tope_mensual", string | null> = {
      tope_por_factura: null,
      tope_mensual: null,
    };
    let topeInvalido = false;
    for (const col of ["tope_por_factura", "tope_mensual"] as const) {
      const v = valor(col);
      if (v === "") continue;
      if (!NUMERO_RE.test(v)) {
        errores.push({ linea, mensaje: `${col} inválido: "${v}" (número no negativo, hasta 2 decimales, con punto)` });
        topeInvalido = true;
        break;
      }
      topes[col] = v;
    }
    if (topeInvalido) continue;

    if (emailsVistos.has(email)) {
      errores.push({ linea, mensaje: `email duplicado en el archivo: "${email}"` });
      continue;
    }
    emailsVistos.add(email);

    filas.push({
      nombre,
      email,
      whatsapp: vacioONull(valor("whatsapp")),
      rubro: vacioONull(valor("rubro")),
      cc: vacioONull(valor("cc")),
      topePorFactura: topes.tope_por_factura,
      topeMensual: topes.tope_mensual,
    });
  }

  return { filas, errores };
}
