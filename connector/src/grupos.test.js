import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { manejarGrupos } from "./grupos.js";

const TOKEN = "token-de-lectura-de-prueba-24";

function respuesta() {
  const headers = {};
  let status = 0;
  let cuerpo = "";
  return {
    headersSent: false,
    writeHead(code, h) {
      status = code;
      Object.assign(headers, h);
      this.headersSent = true;
    },
    end(body) {
      cuerpo = body;
    },
    json() {
      return { status, headers, body: JSON.parse(cuerpo) };
    },
  };
}

function pedido(url, { method = "GET", authorization } = {}) {
  return { method, url, headers: { authorization } };
}

async function llamar(url, opts) {
  const res = respuesta();
  const path = url.split("?")[0];
  const atendio = await manejarGrupos(pedido(url, opts), res, path);
  return { atendio, ...res.json() };
}

describe("rutas de grupos", () => {
  const previo = process.env.GRUPOS_LECTURA_TOKEN;
  afterEach(() => {
    if (previo === undefined) delete process.env.GRUPOS_LECTURA_TOKEN;
    else process.env.GRUPOS_LECTURA_TOKEN = previo;
  });

  it("sin token largo quedan deshabilitadas", async () => {
    delete process.env.GRUPOS_LECTURA_TOKEN;
    const r = await llamar("/grupos/lista?desde=2026-10-01&hasta=2026-10-31");
    assert.equal(r.status, 503);
    assert.equal(r.body.error, "deshabilitado");
  });

  it("un bearer incorrecto no entra", async () => {
    process.env.GRUPOS_LECTURA_TOKEN = TOKEN;
    const r = await llamar("/grupos/lista?desde=2026-10-01&hasta=2026-10-31", { authorization: "Bearer otro-token-distinto-24" });
    assert.equal(r.status, 401);
    assert.equal(r.body.error, "no_autorizado");
    assert.equal(r.headers["cache-control"], "no-store");
  });

  it("rechaza otro método y fechas inválidas sin tocar la base", async () => {
    process.env.GRUPOS_LECTURA_TOKEN = TOKEN;
    const post = await llamar("/grupos/lista", { method: "POST", authorization: `Bearer ${TOKEN}` });
    assert.equal(post.status, 405);
    const fechas = await llamar("/grupos/lista?desde=24/10/2026&hasta=2026-10-25", { authorization: `Bearer ${TOKEN}` });
    assert.equal(fechas.status, 400);
    assert.equal(fechas.body.error, "fechas");
    const rango = await llamar("/grupos/lista?desde=2026-01-01&hasta=2027-06-01", { authorization: `Bearer ${TOKEN}` });
    assert.equal(rango.status, 400);
    assert.equal(rango.body.error, "rango");
  });

  it("un número que no es de reserva no existe como ruta", async () => {
    process.env.GRUPOS_LECTURA_TOKEN = TOKEN;
    const r = await llamar("/grupos/reserva/abc", { authorization: `Bearer ${TOKEN}` });
    assert.equal(r.status, 404);
    assert.equal(r.atendio, true);
  });
});
