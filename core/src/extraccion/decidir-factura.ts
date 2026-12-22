import { normalizarEmail } from "../emails/normalizar.js";
import { limpiarCadenas, limpiarTexto } from "./limpiar-cadenas.js";
import type { FacturaExtraida } from "./schema.js";
import { claveDedup, normalizarCuit, type Control, type Verificacion } from "./verificar.js";

/**
 * Capa determinística de decisión. Recibe lo que la IA PROPUSO (ya verificado por verificar.ts) y arma lo que se
 * persiste: controles con nombres estables, estado y causal. Sin I/O y sin IA.
 *
 * Regla de oro (AGENTS.md §3): este módulo NUNCA produce `autorizada`; autorizar requiere CQR (fases siguientes).
 *
 * SEMÁNTICA DE LO ALMACENADO (leer antes de consumir `facturas`):
 * - Los importes guardados están REDONDEADOS a 2 decimales (strings decimales), mientras que el control `sumas`
 *   (verificar.ts) corre sobre los números CRUDOS extraídos. Solo se guardan neto (neto_gravado), iva (iva_total) y
 *   total: no_gravado, exento y otros_tributos viven únicamente en `raw_json`. Por eso NO se debe recalcular
 *   controles (neto + iva = total) desde las tres columnas: darían falsos rechazos o falsos pasa.
 * - Los importes están en la `moneda` de la factura, sin conversión de ningún tipo.
 * - Las notas de crédito se guardan con el signo TAL CUAL fue extraído (pueden venir positivas o negativas):
 *   quien consuma debe mirar `tipo` para interpretarlas, nunca el signo.
 */

export type ResultadoDb = "ok" | "fail" | "warn";
export type ControlFila = { nombre: string; resultado: ResultadoDb; detalle: string };
export type EstadoDecidido = "en_espera" | "rechazada";
export type EmpresaRef = { id: string; cuit: string | null };
export type ProveedorRef = {
  id: string;
  empresaId: string;
  cuit: string | null;
  nombre: string;
  codigo: number | null;
  emails: string[];
};
/** `ahora` se inyecta (reloj fijo en tests): la plausibilidad de fechas no puede depender de Date.now() dentro de una función pura. */
export type CtxControles = {
  empresas: EmpresaRef[];
  proveedores?: ProveedorRef[];
  remitente?: string;
  caeRepetido: boolean;
  ahora: Date;
};
export type MetaFactura = { tenantId: string; mensajeId: string | null; remitente: string; canal: "email" | "whatsapp" };

export const CAUSAL_PENDIENTE_CQR = "pendiente_validacion_cqr";
const MAX_DETALLE = 300;

/** Nombres de control, en el orden canónico (checklist del panel y orden de las causales). */
export const NOMBRES_CONTROL = [
  "sumas",
  "cuit_emisor",
  "cuit_receptor",
  "cae",
  "importes_validos",
  "datos_comprobante",
  "empresa_por_cuit",
  "cae_repetido",
  "proveedor_padron",
  "remitente_del_proveedor",
] as const;

// ─── Conversores exactos ──────────────────────────────────────────────────────

// numeric(14,2) = 14 dígitos en total, 2 decimales => 12 enteros: máximo 999999999999.99 (verificado contra PG16).
const MAX_CENTAVOS = 99999999999999n;

/**
 * Número -> string decimal con exactamente 2 decimales, sin floats guardados. Redondea half-up sobre la
 * representación decimal más corta del número (la que ve el humano: 1.005 -> "1.01", 0.1+0.2 -> "0.30").
 * null si no es finito o no entra en numeric(14,2). Conserva el signo (notas de crédito); nunca devuelve "-0.00".
 */
export function aDecimal2(n: number): string | null {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  const abs = Math.abs(n);
  let s = String(abs);
  if (/e/i.test(s)) {
    if (abs >= 1) return null; // >= 1e21: fuera de rango
    s = abs.toFixed(20); // < 1e-6
  }
  const [entero = "0", fraccion = ""] = s.split(".");
  const f3 = (fraccion + "000").slice(0, 3);
  let centavos = BigInt(entero + f3.slice(0, 2));
  if (f3[2]! >= "5") centavos += 1n;
  if (centavos > MAX_CENTAVOS) return null;
  const txt = centavos.toString().padStart(3, "0");
  const signo = n < 0 && centavos !== 0n ? "-" : "";
  return `${signo}${txt.slice(0, -2)}.${txt.slice(-2)}`;
}

const INT32_MAX = 2147483647;

/** Solo dígitos (se ignoran espacios de los bordes), sin ceros a la izquierda, 1..int32. null en cualquier otro caso. */
export function aEnteroPositivo(s: string): number | null {
  const t = s.trim();
  if (!/^\d+$/.test(t)) return null;
  const sinCeros = t.replace(/^0+/, "");
  if (sinCeros === "" || sinCeros.length > 10) return null;
  const n = Number(sinCeros);
  return n >= 1 && n <= INT32_MAX ? n : null;
}

/**
 * "YYYY-MM-DD" válido -> Date a medianoche UTC (las columnas son `timestamp` sin zona, que el repo escribe como UTC).
 * null si no existe esa fecha o el año es absurdo (1900..2100).
 */
export function aFechaIso(s: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const [anio, mes, dia] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (anio < 1900 || anio > 2100) return null;
  const d = new Date(Date.UTC(anio, mes - 1, dia));
  return d.getUTCFullYear() === anio && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia ? d : null;
}

/** CAE sin espacios; null si queda vacío. Misma normalización para guardar y para buscar repetidos. */
export function normalizarCae(cae: string | null): string | null {
  if (cae === null) return null;
  const t = limpiarTexto(cae).replace(/\s/g, "");
  return t === "" ? null : t;
}

const aMoneda = (m: string | null): string | null => {
  if (m === null) return null;
  const t = m.trim().toUpperCase();
  return /^[A-Z]{3}$/.test(t) ? t : null;
};

// Defensa en profundidad: el detalle de los controles se arma con texto del modelo (p. ej. el CAE crudo) y va a una columna text.
const recortar = (s0: string) => {
  const s = limpiarTexto(s0);
  return s.length > MAX_DETALLE ? `${s.slice(0, MAX_DETALLE - 1)}…` : s;
};

// ─── Controles ────────────────────────────────────────────────────────────────

/** verificar.ts usa pass|fail|warn; la columna usa ok|fail|warn. */
export function mapearControl(c: Control): { resultado: ResultadoDb; detalle: string } {
  return { resultado: c.resultado === "pass" ? "ok" : c.resultado, detalle: recortar(c.detalle) };
}

const ctl = (nombre: string, resultado: ResultadoDb, detalle: string): ControlFila => ({
  nombre,
  resultado,
  detalle: recortar(detalle),
});

const CAMPOS_IMPORTE = ["neto_gravado", "no_gravado", "exento", "iva_total", "otros_tributos", "total"] as const;

function convertirImportes(f: FacturaExtraida) {
  const valores: Record<string, string | null> = {};
  const invalidos: string[] = [];
  for (const campo of CAMPOS_IMPORTE) {
    const crudo = f.importes[campo];
    if (crudo === null || crudo === undefined) {
      valores[campo] = null;
      continue;
    }
    const d = aDecimal2(crudo);
    // Un negativo solo tiene sentido en una nota de crédito.
    if (d === null || (d.startsWith("-") && f.tipo !== "nota_credito")) {
      valores[campo] = null;
      invalidos.push(campo);
    } else {
      valores[campo] = d;
    }
  }
  return { valores, invalidos };
}

/** Validez de los importes + exigencias sobre el total según el tipo (factura/ND: > 0; NC: no nulo, 0 => warn). */
function controlImportes(f: FacturaExtraida, valores: Record<string, string | null>, invalidos: string[]): ControlFila {
  const problemas = [...invalidos];
  let aviso: string | null = null;
  if (invalidos.indexOf("total") < 0) {
    const total = valores.total ?? null;
    if (f.tipo === "factura" || f.tipo === "nota_debito") {
      if (total === null) problemas.push("total ausente");
      else if (total === "0.00" || total.startsWith("-")) problemas.push("total no positivo");
    } else if (f.tipo === "nota_credito") {
      if (total === null) problemas.push("total ausente");
      else if (total === "0.00") aviso = "Nota de crédito con total cero.";
    }
  }
  if (problemas.length > 0) {
    return ctl("importes_validos", "fail", `Importes inválidos (no numérico, fuera de rango, signo o total): ${problemas.join(", ")}.`);
  }
  return aviso !== null
    ? ctl("importes_validos", "warn", aviso)
    : ctl("importes_validos", "ok", "Importes convertibles a decimal exacto.");
}

const DIAS_FUTURO_MAX = 7;
const ANIOS_PASADO_MAX = 3;

function controlDatos(f: FacturaExtraida, ahora: Date): ControlFila {
  const problemas: string[] = [];
  if (f.punto_venta === null) problemas.push("falta punto de venta");
  else if (aEnteroPositivo(f.punto_venta) === null) problemas.push("punto de venta ilegible");
  if (f.numero === null) problemas.push("falta número");
  else if (aEnteroPositivo(f.numero) === null) problemas.push("número ilegible");
  if (f.fecha_emision === null) problemas.push("falta fecha de emisión");
  else {
    const emision = aFechaIso(f.fecha_emision);
    if (emision === null) problemas.push("fecha de emisión inválida");
    else {
      // Se compara por día calendario UTC (la fecha extraída no trae hora).
      const hoy = new Date(Date.UTC(ahora.getUTCFullYear(), ahora.getUTCMonth(), ahora.getUTCDate()));
      const limiteFuturo = hoy.getTime() + DIAS_FUTURO_MAX * 86_400_000;
      const limitePasado = new Date(hoy);
      limitePasado.setUTCFullYear(limitePasado.getUTCFullYear() - ANIOS_PASADO_MAX);
      const dia = emision.toISOString().slice(0, 10);
      if (emision.getTime() > limiteFuturo) problemas.push(`fecha de emisión en el futuro (${dia})`);
      else if (emision.getTime() < limitePasado.getTime()) problemas.push(`fecha de emisión muy antigua (${dia})`);
    }
  }
  if (f.fecha_vencimiento_pago !== null && aFechaIso(f.fecha_vencimiento_pago) === null) {
    problemas.push("fecha de vencimiento de pago inválida");
  }
  if (aMoneda(f.moneda) === null) problemas.push(f.moneda === null ? "falta moneda" : "moneda ilegible");
  return problemas.length === 0
    ? ctl("datos_comprobante", "ok", "Punto de venta, número, fechas y moneda legibles.")
    : ctl("datos_comprobante", "warn", `Datos del comprobante incompletos: ${problemas.join("; ")}.`);
}

function resolverEmpresa(f: FacturaExtraida, empresas: EmpresaRef[]): { control: ControlFila; empresaId: string | null } {
  const receptor = normalizarCuit(f.receptor.cuit);
  const cuits = empresas.map((e) => ({ id: e.id, cuit: normalizarCuit(e.cuit) }));
  const hayPendientes = cuits.some((e) => e.cuit === null);
  const pendiente = (motivo: string) => ({
    control: ctl("empresa_por_cuit", "warn", `${motivo} (CUIT de empresas pendiente de carga).`),
    empresaId: null,
  });

  if (cuits.length === 0) {
    return { control: ctl("empresa_por_cuit", "warn", "No hay empresas cargadas para este tenant."), empresaId: null };
  }
  if (receptor === null) {
    return { control: ctl("empresa_por_cuit", "warn", "Sin CUIT receptor: no se puede resolver la empresa."), empresaId: null };
  }
  const coincidencias = cuits.filter((e) => e.cuit === receptor);
  if (coincidencias.length === 1) {
    return { control: ctl("empresa_por_cuit", "ok", "CUIT receptor corresponde a una empresa del grupo."), empresaId: coincidencias[0]!.id };
  }
  if (coincidencias.length > 1) {
    return { control: ctl("empresa_por_cuit", "warn", "El CUIT receptor coincide con más de una empresa: revisar el maestro."), empresaId: null };
  }
  if (hayPendientes) return pendiente("El CUIT receptor no coincide con las empresas cargadas");
  return { control: ctl("empresa_por_cuit", "fail", "El CUIT receptor no pertenece a ninguna empresa del grupo."), empresaId: null };
}

function padronSinCuit(proveedores: ProveedorRef[]): ProveedorRef[] {
  return proveedores.filter((p) => normalizarCuit(p.cuit) === null);
}

function resolverProveedor(
  f: FacturaExtraida,
  ctx: CtxControles,
  empresaId: string | null,
): { control: ControlFila; proveedorId: string | null; match: ProveedorRef | null; padronCargado: boolean } {
  const padron = ctx.proveedores ?? [];
  if (padron.length === 0) {
    return {
      control: ctl("proveedor_padron", "warn", "Padrón de proveedores no cargado: no se cruza el CUIT emisor."),
      proveedorId: null,
      match: null,
      padronCargado: false,
    };
  }

  const sinCuit = padronSinCuit(padron);
  const avisoSinCuit =
    sinCuit.length === 0
      ? ""
      : ` El padrón tiene ${sinCuit.length} proveedor(es) sin CUIT (${sinCuit
          .slice(0, 3)
          .map((p) => p.nombre)
          .join(", ")}${sinCuit.length > 3 ? ", …" : ""}): no se pueden matchear por CUIT.`;

  const emisor = normalizarCuit(f.emisor.cuit);
  if (emisor === null) {
    return {
      control: ctl(
        "proveedor_padron",
        "warn",
        `CUIT emisor ausente: no se puede cruzar contra el padrón autorizado.${avisoSinCuit}`,
      ),
      proveedorId: null,
      match: null,
      padronCargado: true,
    };
  }

  const ambito = empresaId === null ? padron : padron.filter((p) => p.empresaId === empresaId);
  const coincidencias = ambito.filter((p) => normalizarCuit(p.cuit) === emisor);
  if (coincidencias.length === 1) {
    const p = coincidencias[0]!;
    return {
      control: ctl("proveedor_padron", "ok", `CUIT emisor coincide con ${p.nombre} (código ${p.codigo ?? "s/d"}).`),
      proveedorId: p.id,
      match: p,
      padronCargado: true,
    };
  }
  if (coincidencias.length > 1) {
    return {
      control: ctl("proveedor_padron", "warn", "El CUIT emisor coincide con más de un proveedor del padrón: revisar."),
      proveedorId: null,
      match: null,
      padronCargado: true,
    };
  }
  return {
    control: ctl(
      "proveedor_padron",
      "warn",
      `CUIT emisor ${emisor} no está en el padrón autorizado: queda en espera para alta manual.${avisoSinCuit}`,
    ),
    proveedorId: null,
    match: null,
    padronCargado: true,
  };
}

function controlRemitenteProveedor(
  match: ProveedorRef | null,
  padronCargado: boolean,
  remitente: string | undefined,
): ControlFila {
  if (!padronCargado) {
    return ctl("remitente_del_proveedor", "warn", "Sin padrón: no se cruza el remitente con el proveedor.");
  }
  if (match === null) {
    return ctl("remitente_del_proveedor", "warn", "Sin proveedor matcheado: no se valida el remitente contra ese padrón.");
  }
  if (!remitente) {
    return ctl("remitente_del_proveedor", "fail", "Remitente ausente: no se puede validar contra las cuentas del proveedor.");
  }
  const email = normalizarEmail(remitente);
  const habilitados = match.emails.map(normalizarEmail);
  return habilitados.includes(email)
    ? ctl("remitente_del_proveedor", "ok", `Remitente ${email} autorizado para ${match.nombre}.`)
    : ctl(
        "remitente_del_proveedor",
        "fail",
        `Remitente ${email} no está autorizado para ${match.nombre}.`,
      );
}

export function controlesDeFactura(
  f0: FacturaExtraida,
  v: Verificacion,
  ctx: CtxControles,
): { controles: ControlFila[]; empresaId: string | null; proveedorId: string | null } {
  const f = limpiarCadenas(f0);
  const { valores, invalidos } = convertirImportes(f);
  const empresa = resolverEmpresa(f, ctx.empresas);
  const proveedor = resolverProveedor(f, ctx, empresa.empresaId);
  const controles: ControlFila[] = [
    { nombre: "sumas", ...mapearControl(v.sumas) },
    { nombre: "cuit_emisor", ...mapearControl(v.cuitEmisor) },
    { nombre: "cuit_receptor", ...mapearControl(v.cuitReceptor) },
    { nombre: "cae", ...mapearControl(v.cae) },
    controlImportes(f, valores, invalidos),
    controlDatos(f, ctx.ahora),
    empresa.control,
    ctx.caeRepetido
      ? ctl("cae_repetido", "warn", "El CAE ya figura en otra factura de este tenant: posible duplicado con la clave mal leída.")
      : ctl("cae_repetido", "ok", "CAE no registrado en otra factura."),
    proveedor.control,
    controlRemitenteProveedor(proveedor.match, proveedor.padronCargado, ctx.remitente),
  ];
  return { controles, empresaId: empresa.empresaId, proveedorId: proveedor.proveedorId };
}

// ─── Decisión ─────────────────────────────────────────────────────────────────

const ORDEN = new Map<string, number>(NOMBRES_CONTROL.map((n, i) => [n, i]));

const AVISOS_PADRON = new Set(["proveedor_padron", "remitente_del_proveedor"]);

function avisoPadronRelevante(c: { nombre: string; resultado: ResultadoDb; detalle?: string }): boolean {
  if (c.resultado !== "warn" || !AVISOS_PADRON.has(c.nombre)) return false;
  const d = c.detalle ?? "";
  return !d.includes("no cargado") && !d.includes("Sin padrón");
}

/** fail => rechazada (causal = nombres fallidos, orden canónico). Si no, en_espera. warn nunca rechaza. */
export function decidirEstado(controles: { nombre: string; resultado: ResultadoDb; detalle?: string }[]): {
  estado: EstadoDecidido;
  causal: string;
} {
  const fallidos = [...new Set(controles.filter((c) => c.resultado === "fail").map((c) => c.nombre))];
  if (fallidos.length === 0) {
    const avisos = [...new Set(controles.filter(avisoPadronRelevante).map((c) => c.nombre))];
    if (avisos.length > 0) {
      avisos.sort((a, b) => {
        const [oa, ob] = [ORDEN.get(a) ?? Infinity, ORDEN.get(b) ?? Infinity];
        return oa !== ob ? (oa < ob ? -1 : 1) : a < b ? -1 : a > b ? 1 : 0;
      });
      return { estado: "en_espera", causal: avisos.join(",") };
    }
    return { estado: "en_espera", causal: CAUSAL_PENDIENTE_CQR };
  }
  fallidos.sort((a, b) => {
    const [oa, ob] = [ORDEN.get(a) ?? Infinity, ORDEN.get(b) ?? Infinity];
    return oa !== ob ? (oa < ob ? -1 : 1) : a < b ? -1 : a > b ? 1 : 0;
  });
  return { estado: "rechazada", causal: fallidos.join(",") };
}

// ─── Fila a persistir ─────────────────────────────────────────────────────────

export type FilaFactura = {
  tenantId: string;
  mensajeId: string | null;
  canal: "email" | "whatsapp";
  remitente: string;
  empresaId: string | null;
  proveedorId: string | null;
  claveDedup: string | null;
  /** `tipo` de la extracción + letra si hay ("factura A"). El detalle completo queda en rawJson. */
  tipo: string;
  puntoVenta: number | null;
  numero: number | null;
  cae: string | null;
  fechaEmision: Date | null;
  fechaVencimiento: Date | null;
  neto: string | null;
  iva: string | null;
  total: string | null;
  moneda: string | null;
  estado: EstadoDecidido;
  causal: string;
  rawJson: string;
};
export type FilaFacturaConControles = FilaFactura & { controles: ControlFila[] };

/** null si el documento no es un comprobante (no se persiste). No lanza ante campos faltantes: quedan null + control. */
export function construirFilaFactura(
  f0: FacturaExtraida,
  v: Verificacion,
  ctx: CtxControles,
  meta: MetaFactura,
): FilaFacturaConControles | null {
  if (!f0.es_comprobante) return null;
  // Defensa en profundidad: aunque quien llame se saltee extraerFacturasDeBytes, nada con NUL llega a la DB.
  const f = limpiarCadenas(f0);
  const ctxConRemitente = { ...ctx, remitente: ctx.remitente ?? meta.remitente };
  const { controles, empresaId, proveedorId } = controlesDeFactura(f, v, ctxConRemitente);
  const { estado, causal } = decidirEstado(controles);
  const { valores } = convertirImportes(f);
  return {
    tenantId: meta.tenantId,
    mensajeId: meta.mensajeId,
    canal: meta.canal,
    remitente: meta.remitente,
    empresaId,
    proveedorId,
    claveDedup: claveDedup(f),
    tipo: f.letra ? `${f.tipo} ${f.letra}` : f.tipo,
    puntoVenta: f.punto_venta === null ? null : aEnteroPositivo(f.punto_venta),
    numero: f.numero === null ? null : aEnteroPositivo(f.numero),
    cae: normalizarCae(f.cae),
    fechaEmision: f.fecha_emision === null ? null : aFechaIso(f.fecha_emision),
    fechaVencimiento: f.fecha_vencimiento_pago === null ? null : aFechaIso(f.fecha_vencimiento_pago),
    neto: valores.neto_gravado ?? null,
    iva: valores.iva_total ?? null,
    total: valores.total ?? null,
    moneda: aMoneda(f.moneda),
    estado,
    causal,
    rawJson: JSON.stringify(f),
    controles,
  };
}
