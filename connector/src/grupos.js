// Rutas de solo lectura de Grupos sobre la réplica MySQL de CQR (solo RH Concept, base rochecon).
// Reglas: solo SELECT fijos y parametrizados, sesión READ ONLY, timeouts y límite de filas.
// Nunca loguear filas ni datos de pasajeros. Nunca escribir en CQR.
import { createHash, timingSafeEqual } from "node:crypto";

const BASE = "rochecon";
const QUERY_TIMEOUT_MS = 10000;
const MAX_LISTA = 200;
const MAX_HAB = 500;
const MAX_PAX = 1500;
const MAX_RANGO_DIAS = 400;

let poolPromise = null;
async function getPool() {
  if (!poolPromise) {
    poolPromise = import("mysql2/promise").then((mysql) =>
      mysql.createPool({
        host: process.env.CQR_DB_HOST,
        port: Number(process.env.CQR_DB_PORT || 3306),
        user: process.env.CQR_DB_USER,
        password: process.env.CQR_DB_PASSWORD,
        database: BASE,
        connectionLimit: 3,
        connectTimeout: 10000,
        dateStrings: true,
        multipleStatements: false,
      }),
    ).catch((e) => { poolPromise = null; throw e; });
  }
  return poolPromise;
}

async function conLectura(fn) {
  const pool = await getPool();
  const conn = await pool.getConnection();
  try {
    await conn.query({ sql: "SET SESSION TRANSACTION READ ONLY", timeout: QUERY_TIMEOUT_MS });
    const sel = async (sql, params) => {
      if (!/^\s*SELECT\s/i.test(sql)) throw new Error("solo_select");
      const [rows] = await conn.query({ sql, timeout: QUERY_TIMEOUT_MS }, params);
      return rows;
    };
    return await fn(sel);
  } finally {
    conn.release();
  }
}

const H = "/*+ MAX_EXECUTION_TIME(10000) */";
const RE_FECHA = /^\d{4}-\d{2}-\d{2}$/;

function tokenOk(header) {
  const esperado = process.env.GRUPOS_LECTURA_TOKEN || "";
  if (esperado.length < 24) return null; // deshabilitado
  const m = /^Bearer\s+(.+)$/i.exec(header || "");
  if (!m) return false;
  const a = createHash("sha256").update(m[1].trim()).digest();
  const b = createHash("sha256").update(esperado).digest();
  return timingSafeEqual(a, b);
}

function json(res, status, body) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-robots-tag": "noindex",
  });
  res.end(JSON.stringify(body));
}

function diasEntre(a, b) {
  return (Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000;
}

async function lista(sel, desde, hasta) {
  const filas = await sel(
    "SELECT " + H + " r.NUMERO numero, r.TIPRES tipres, r.CODGRP codgrp, r.APELLI nombre, r.FCHING entrada, r.FCHSAL salida, " +
      "r.ESTADO estado, r.CODTAR tarifa, r.IDEMPR idEmpresa, " +
      "(SELECT c.NOMBRE FROM VTMCLH c WHERE c.CODCLI = r.IDEMPR ORDER BY c.SUCCLI LIMIT 1) empresa, " +
      "(SELECT COUNT(DISTINCT i.NROGEN) FROM HTRREI i WHERE i.NUMERO = r.NUMERO) habitaciones, " +
      "(SELECT COUNT(*) FROM HTRREP p WHERE p.NUMERO = r.NUMERO) pasajeros " +
      "FROM HTRREH r " +
      "WHERE r.FCHING BETWEEN ? AND ? AND (r.TIPRES = 'BLOQ' OR (r.CODGRP IS NOT NULL AND r.CODGRP <> '')) " +
      "ORDER BY r.FCHING, r.NUMERO LIMIT " + (MAX_LISTA + 1),
    [desde, hasta],
  );
  return { truncado: filas.length > MAX_LISTA, grupos: filas.slice(0, MAX_LISTA) };
}

async function cabecera(sel, numero) {
  const [r] = await sel(
    "SELECT " + H + " r.NUMERO numero, r.TIPRES tipres, r.PADRE padre, r.CODGRP codgrp, r.APELLI nombre, r.FCHING entrada, r.FCHSAL salida, " +
      "r.FECVTO vencimiento, r.DEADLI deadline, r.ESTADO estado, r.CODTAR tarifa, r.PRECIO precio, r.IDEMPR idEmpresa, r.CODCLI codCliente, " +
      "r.FORRES formaReserva, r.CODREG regimen, r.FCHALT alta, " +
      "(SELECT c.NOMBRE FROM VTMCLH c WHERE c.CODCLI = r.IDEMPR ORDER BY c.SUCCLI LIMIT 1) empresa, " +
      "(SELECT c.RSOCIAL FROM VTMCLH c WHERE c.CODCLI = r.IDEMPR ORDER BY c.SUCCLI LIMIT 1) empresaRazonSocial, " +
      "(SELECT t.DESCRP FROM HTMTAR t WHERE t.CODTAR = r.CODTAR LIMIT 1) tarifaDescripcion, " +
      "(SELECT t.CODMON FROM HTMTAR t WHERE t.CODTAR = r.CODTAR LIMIT 1) moneda " +
      "FROM HTRREH r WHERE r.NUMERO = ? LIMIT 1",
    [numero],
  );
  return r || null;
}

async function habitaciones(sel, numero) {
  const filas = await sel(
    "SELECT " + H + " i.TIPHAB tiphab, (SELECT h.DESCRP FROM HTTTHA h WHERE h.TIPHAB = i.TIPHAB LIMIT 1) descripcion, " +
      "i.ESTADO estado, COUNT(DISTINCT i.NROGEN) cantidad, MIN(i.PRECIO) precioMin, MAX(i.PRECIO) precioMax, " +
      "MIN(i.FCHING) entrada, MAX(i.FCHSAL) salida " +
      "FROM HTRREI i WHERE i.NUMERO = ? GROUP BY i.TIPHAB, i.ESTADO ORDER BY i.TIPHAB, i.ESTADO LIMIT " + MAX_HAB,
    [numero],
  );
  return filas.map((f) => ({ ...f, cantidad: Number(f.cantidad) }));
}

async function pasajeros(sel, numero) {
  const filas = await sel(
    "SELECT " + H + " p.NROPAX nroPax, p.NROGEN habitacion, p.TIPHAB tiphab, p.NROHAB nroHab, p.ESTADO estado, " +
      "p.APELLIDO apellido, p.NOMBRE nombre, p.TIPDOC tipdoc, p.NRODOC documento, p.SEXO sexo, p.FCHING entrada, p.FCHSAL salida, " +
      "(SELECT m.FCHNAC FROM HTMPAX m WHERE m.TIPDOC = p.TIPDOC AND m.NRODOC = p.NRODOC LIMIT 1) nacimiento, " +
      "(SELECT m.ECIVIL FROM HTMPAX m WHERE m.TIPDOC = p.TIPDOC AND m.NRODOC = p.NRODOC LIMIT 1) estadoCivil, " +
      "(SELECT m.SEXO FROM HTMPAX m WHERE m.TIPDOC = p.TIPDOC AND m.NRODOC = p.NRODOC LIMIT 1) sexoMaestro " +
      "FROM HTRREP p WHERE p.NUMERO = ? ORDER BY p.TIPHAB, p.NROGEN, p.NROPAX LIMIT " + (MAX_PAX + 1),
    [numero],
  );
  return { truncado: filas.length > MAX_PAX, pasajeros: filas.slice(0, MAX_PAX) };
}

async function vinculadas(sel, numeroBloqueo) {
  return sel(
    "SELECT " + H + " r.NUMERO numero, r.TIPRES tipres, r.ESTADO estado, r.FCHING entrada, r.FCHSAL salida " +
      "FROM HTRREH r WHERE r.CODGRP = ? ORDER BY r.NUMERO LIMIT 50",
    [String(numeroBloqueo)],
  );
}

async function detalle(sel, numero) {
  const cab = await cabecera(sel, numero);
  if (!cab) return null;
  const out = { base: BASE, reserva: cab, habitaciones: await habitaciones(sel, numero) };
  out.totalHabitaciones = out.habitaciones.reduce((s, h) => s + h.cantidad, 0);
  const pax = await pasajeros(sel, numero);
  out.pasajeros = pax.pasajeros;
  out.pasajerosTruncado = pax.truncado;
  out.totalPasajeros = pax.pasajeros.length;
  if (cab.tipres === "BLOQ") {
    out.reservasDelGrupo = await vinculadas(sel, numero);
  } else if (cab.codgrp && /^\d{1,9}$/.test(cab.codgrp)) {
    const b = await cabecera(sel, Number(cab.codgrp));
    if (b) {
      const hb = await habitaciones(sel, b.numero);
      out.bloqueo = { reserva: b, habitaciones: hb, totalHabitaciones: hb.reduce((s, h) => s + h.cantidad, 0) };
    }
  }
  return out;
}

/** Devuelve true si atendió la ruta. */
export async function manejarGrupos(req, res, path) {
  if (!path.startsWith("/grupos")) return false;
  if (req.method !== "GET") { json(res, 405, { ok: false, error: "metodo" }); return true; }
  const auth = tokenOk(req.headers.authorization);
  if (auth === null) { json(res, 503, { ok: false, error: "deshabilitado" }); return true; }
  if (!auth) { json(res, 401, { ok: false, error: "no_autorizado" }); return true; }

  const url = new URL(req.url, "http://x");
  try {
    if (path === "/grupos/lista") {
      const desde = url.searchParams.get("desde") || "";
      const hasta = url.searchParams.get("hasta") || "";
      if (!RE_FECHA.test(desde) || !RE_FECHA.test(hasta)) { json(res, 400, { ok: false, error: "fechas" }); return true; }
      const d = diasEntre(desde, hasta);
      if (!(d >= 0 && d <= MAX_RANGO_DIAS)) { json(res, 400, { ok: false, error: "rango" }); return true; }
      const data = await conLectura((sel) => lista(sel, desde, hasta));
      json(res, 200, { ok: true, base: BASE, desde, hasta, ...data });
      return true;
    }
    const m = /^\/grupos\/reserva\/(\d{1,9})$/.exec(path);
    if (m) {
      const data = await conLectura((sel) => detalle(sel, Number(m[1])));
      if (!data) { json(res, 404, { ok: false, error: "no_encontrada" }); return true; }
      json(res, 200, { ok: true, ...data });
      return true;
    }
    json(res, 404, { ok: false });
    return true;
  } catch (error) {
    console.error("grupos_error", error && (error.code || error.message));
    json(res, 502, { ok: false, error: "cqr_no_disponible" });
    return true;
  }
}
