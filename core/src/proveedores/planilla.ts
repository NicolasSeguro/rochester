import { emailValido, normalizarEmail } from "../emails/normalizar.js";
import { empresaPorSlug, type EmpresaConfig } from "../config/empresas.js";
import { normalizarCuit } from "../extraccion/verificar.js";

/**
 * Parseo PURO de la planilla CQR de proveedores (hoja Consolidado).
 * Las columnas cuyo header es un email son cuentas internas: una celda marcada
 * (SI / si / x) habilita esa cuenta para ESE proveedor.
 */

export type ProveedorPlanilla = {
  codigo: number;
  nombre: string;
  cuit: string | null;
  emailProveedor: string | null;
  emailsInternos: string[];
  emailsAutorizados: string[];
};

export type ResultadoPlanilla = {
  empresa: EmpresaConfig;
  proveedores: ProveedorPlanilla[];
  emailsInternos: string[];
  emailsProveedor: string[];
  avisos: string[];
};

export type ErrorPlanilla = { fila: number; mensaje: string };

const MARCAS = new Set(["si", "x", "yes", "true", "1"]);

export function marcaAutorizada(valor: unknown): boolean {
  if (valor === null || valor === undefined) return false;
  const t = normalizarEmail(String(valor));
  return MARCAS.has(t);
}

export function encabezadoEmail(header: unknown): string | null {
  if (header === null || header === undefined) return null;
  const e = normalizarEmail(String(header));
  return e.includes("@") ? e : null;
}

function celdaTexto(v: unknown): string | null {
  if (v === null || v === undefined) return null;
  const t = String(v).trim();
  return t === "" ? null : t;
}

function codigoDe(v: unknown): number | null {
  if (typeof v === "number" && Number.isInteger(v) && v > 0) return v;
  if (typeof v === "string" && /^\d+$/.test(v.trim())) {
    const n = Number(v.trim());
    return n > 0 ? n : null;
  }
  return null;
}

export function parsearPlanillaProveedores(input: {
  empresaSlug: string;
  headers: unknown[];
  filas: unknown[][];
}): { ok: ResultadoPlanilla; errores: ErrorPlanilla[] } | { ok: null; errores: ErrorPlanilla[] } {
  const empresa = empresaPorSlug(input.empresaSlug);
  const errores: ErrorPlanilla[] = [];
  if (!empresa) {
    return { ok: null, errores: [{ fila: 0, mensaje: `Empresa desconocida: "${input.empresaSlug}"` }] };
  }
  if (!empresa.razonSocialPlanilla) {
    return {
      ok: null,
      errores: [{ fila: 0, mensaje: `La empresa "${empresa.slug}" no tiene razón social de planilla mapeada.` }],
    };
  }

  const headers = input.headers.map((h) => (h === null || h === undefined ? "" : String(h).trim()));
  const idx = (nombre: string) => headers.findIndex((h) => normalizarEmail(h) === normalizarEmail(nombre));
  const iEmpresa = idx("Empresa");
  const iHotel = idx("Hotel");
  const iCodigo = idx("Código") >= 0 ? idx("Código") : idx("Codigo");
  const iNombre = idx("Razón Social") >= 0 ? idx("Razón Social") : idx("Razon Social");
  const iEmailProv = idx("Email del proveedor");
  const iCuit = idx("CUIT");
  if ([iEmpresa, iCodigo, iNombre, iCuit].some((i) => i < 0)) {
    return {
      ok: null,
      errores: [{ fila: 1, mensaje: "Faltan columnas obligatorias: Empresa, Código, Razón Social, CUIT." }],
    };
  }

  const columnasEmail = headers
    .map((h, i) => ({ i, email: encabezadoEmail(h) }))
    .filter((c): c is { i: number; email: string } => c.email !== null);

  const proveedores: ProveedorPlanilla[] = [];
  const vistos = new Set<string>();
  const internos = new Set<string>();
  const emailsProveedor = new Set<string>();
  const avisos: string[] = [];

  input.filas.forEach((fila, n) => {
    const filaN = n + 2; // header = fila 1
    const razon = celdaTexto(fila[iEmpresa]);
    if (razon === null) return;
    if (normalizarEmail(razon) !== normalizarEmail(empresa.razonSocialPlanilla!)) return;
    if (iHotel >= 0 && empresa.hotelPlanilla) {
      const hotel = celdaTexto(fila[iHotel]);
      if (hotel !== null && normalizarEmail(hotel) !== normalizarEmail(empresa.hotelPlanilla)) return;
    }

    const codigo = codigoDe(fila[iCodigo]);
    const nombre = celdaTexto(fila[iNombre]);
    if (codigo === null) {
      errores.push({ fila: filaN, mensaje: "Código de proveedor inválido" });
      return;
    }
    if (nombre === null) {
      errores.push({ fila: filaN, mensaje: "Razón social vacía" });
      return;
    }

    const cuitCrudo = celdaTexto(fila[iCuit]);
    const cuit = cuitCrudo === null ? null : normalizarCuit(cuitCrudo);
    if (cuitCrudo !== null && (cuit === null || cuit.length !== 11)) {
      errores.push({ fila: filaN, mensaje: `CUIT ilegible para ${nombre}: "${cuitCrudo}"` });
      return;
    }
    if (cuit === null) {
      avisos.push(`Proveedor sin CUIT: ${nombre} (código ${codigo}). Queda cargado y el match por CUIT no va a poder resolverlo.`);
    }

    let emailProveedor: string | null = null;
    if (iEmailProv >= 0) {
      const crudo = celdaTexto(fila[iEmailProv]);
      if (crudo !== null) {
        const e = normalizarEmail(crudo);
        if (!emailValido(e)) {
          errores.push({ fila: filaN, mensaje: `Email del proveedor inválido: "${crudo}"` });
          return;
        }
        emailProveedor = e;
        emailsProveedor.add(e);
      }
    }

    const emailsInternos: string[] = [];
    for (const col of columnasEmail) {
      if (!marcaAutorizada(fila[col.i])) continue;
      if (!emailValido(col.email)) {
        errores.push({ fila: filaN, mensaje: `Header de email interno inválido: "${headers[col.i]}"` });
        return;
      }
      emailsInternos.push(col.email);
      internos.add(col.email);
    }

    const clave = `${codigo}|${nombre.toLowerCase()}`;
    if (vistos.has(clave)) {
      errores.push({ fila: filaN, mensaje: `Proveedor duplicado: código ${codigo} / ${nombre}` });
      return;
    }
    vistos.add(clave);

    const emailsAutorizados = [...new Set([...emailsInternos, ...(emailProveedor ? [emailProveedor] : [])])].sort();
    proveedores.push({ codigo, nombre, cuit, emailProveedor, emailsInternos: [...new Set(emailsInternos)].sort(), emailsAutorizados });
  });

  if (errores.length > 0) return { ok: null, errores };
  if (proveedores.length === 0) {
    return { ok: null, errores: [{ fila: 0, mensaje: `No hay filas de ${empresa.razonSocialPlanilla} en la planilla.` }] };
  }

  return {
    ok: {
      empresa,
      proveedores,
      emailsInternos: [...internos].sort(),
      emailsProveedor: [...emailsProveedor].sort(),
      avisos,
    },
    errores: [],
  };
}
