/**
 * Parseo y validación PURA del CSV del maestro de autorizaciones.
 * Sin I/O: recibe el texto y devuelve filas válidas + errores por línea.
 */

import { emailValido, normalizarEmail } from "../emails/normalizar.js";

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

const NUMERO_RE = /^\d+(\.\d{1,2})?$/;

type Registro = { linea: number; celdas: string[]; error?: string };

/**
 * Tokenizador RFC 4180: comillas, comillas escapadas ("") y saltos de línea dentro de campos.
 * Los registros malformados (comilla suelta, texto tras comilla de cierre, comilla sin cerrar)
 * se devuelven con `error` para que el llamador los reporte con su línea.
 */
function tokenizar(texto: string, delim: string): Registro[] {
  const registros: Registro[] = [];
  let celdas: string[] = [];
  let actual = "";
  let enComillas = false;
  let cerrada = false; // la celda actual fue entrecomillada y ya se cerró
  let error: string | undefined;
  let linea = 1;
  let lineaInicio = 1;

  const cerrarCelda = () => {
    celdas.push(actual);
    actual = "";
    cerrada = false;
  };
  const cerrarRegistro = () => {
    cerrarCelda();
    registros.push({ linea: lineaInicio, celdas, ...(error ? { error } : {}) });
    celdas = [];
    error = undefined;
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
          cerrada = true;
        }
      } else {
        if (c === "\n") linea++;
        actual += c;
      }
      continue;
    }
    if (c === delim) {
      cerrarCelda();
    } else if (c === "\r" || c === "\n") {
      if (c === "\r" && texto[i + 1] === "\n") i++;
      cerrarRegistro();
      linea++;
      lineaInicio = linea;
    } else if (c === '"') {
      if (cerrada) {
        error ??= "texto o comilla inesperada después de una comilla de cierre";
      } else if (actual === "") {
        enComillas = true;
      } else {
        error ??= "comilla suelta dentro de un campo sin comillas";
      }
    } else {
      if (cerrada) error ??= "texto después de una comilla de cierre";
      actual += c;
    }
  }
  if (enComillas) {
    error = "comilla sin cerrar";
    cerrarRegistro();
  } else if (actual !== "" || celdas.length > 0 || cerrada) {
    cerrarRegistro();
  }
  return registros;
}

/** Devuelve el string numérico normalizado (punto decimal) o un mensaje de error. */
function normalizarTope(v: string, usaPuntoYComa: boolean): { ok: string } | { error: string } {
  if (NUMERO_RE.test(v)) return { ok: v };
  if (usaPuntoYComa && /^\d+,\d{1,2}$/.test(v)) return { ok: v.replace(",", ".") };
  if (/\d[.,]\d{3}/.test(v) || (v.includes(",") && v.includes("."))) {
    return { error: `formato ambiguo con separador de miles: "${v}"; usá solo el decimal, sin separador de miles` };
  }
  const ayuda = usaPuntoYComa
    ? "número no negativo, hasta 2 decimales, con punto o coma"
    : "número no negativo, hasta 2 decimales, con punto (la coma decimal solo se acepta en archivos separados por ;)";
  return { error: `inválido: "${v}" (${ayuda})` };
}

const vacioONull = (v: string): string | null => (v === "" ? null : v);

export function parsearAutorizacionesCsv(texto: string): ResultadoCsv {
  const limpio = texto.charCodeAt(0) === 0xfeff ? texto.slice(1) : texto;
  const primeraLinea = limpio.split(/\r?\n/, 1)[0] ?? "";
  const usaPuntoYComa = !primeraLinea.includes(",") && primeraLinea.includes(";");
  const registros = tokenizar(limpio, usaPuntoYComa ? ";" : ",");

  if (registros.length === 0) {
    return { filas: [], errores: [{ linea: 1, mensaje: "El archivo está vacío" }] };
  }

  const [cabecera, ...datos] = registros as [Registro, ...Registro[]];
  const nombresColumnas = cabecera.celdas.map((c) => c.trim().toLowerCase());
  const duplicadas = nombresColumnas.filter((c, i) => c !== "" && nombresColumnas.indexOf(c) !== i);
  if (duplicadas.length > 0) {
    return {
      filas: [],
      errores: [
        { linea: cabecera.linea, mensaje: `Columnas duplicadas en el header: ${[...new Set(duplicadas)].join(", ")}` },
      ],
    };
  }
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

  if (cabecera.error) {
    return { filas: [], errores: [{ linea: cabecera.linea, mensaje: `Header inválido: ${cabecera.error}` }] };
  }

  for (const { linea, celdas, error } of datos) {
    if (error) {
      errores.push({ linea, mensaje: `CSV malformado: ${error}` });
      continue;
    }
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
    const email = normalizarEmail(valor("email"));

    if (nombre === "") {
      errores.push({ linea, mensaje: "nombre es obligatorio" });
      continue;
    }
    if (email === "") {
      errores.push({ linea, mensaje: "email es obligatorio (es la clave del upsert)" });
      continue;
    }
    if (!emailValido(email)) {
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
      const n = normalizarTope(v, usaPuntoYComa);
      if ("error" in n) {
        errores.push({ linea, mensaje: `${col} ${n.error}` });
        topeInvalido = true;
        break;
      }
      topes[col] = n.ok;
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
