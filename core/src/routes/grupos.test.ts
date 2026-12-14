import Fastify from "fastify";
import { describe, expect, it } from "vitest";
import { crearRepoGruposMemoria } from "../grupos/repo-memoria.js";
import { montarGrupos } from "./grupos.js";

const TOKEN = "token-de-prueba-grupos";
const AHORA = new Date("2026-04-01T15:00:00.000Z");

const TEXTO = `Cliente: Grupo Ejemplo Austral
Empresa: concept
Entrada: 2026-06-01
Salida: 2026-06-03
Seña: 2026-05-01
Saldo: 2026-05-20
Rooming: 2026-05-25
1 twin`;

const CSV = `habitacion,tipo_habitacion,apellido,nombre,tipo_documento,numero_documento,free
T01,twin,Ejemplo,Uno,DNI,EJ-1,no
T01,twin,Ejemplo,Dos,DNI,EJ-2,no`;

const CSV_SIN_DOC = `habitacion,tipo_habitacion,apellido,nombre,tipo_documento,numero_documento,free
T01,twin,Ejemplo,Uno,DNI,,no
T01,twin,Ejemplo,Dos,DNI,EJ-2,no`;

async function appConGrupos() {
  const app = Fastify();
  await montarGrupos(app, { GRUPOS_API_ENABLED: "true", GRUPOS_API_TOKEN: TOKEN }, {
    repo: crearRepoGruposMemoria(),
    ahora: () => AHORA,
  });
  return app;
}

function auth(token = TOKEN) {
  return { authorization: `Bearer ${token}`, "content-type": "application/json" };
}

describe("endpoints de grupos", () => {
  it("apagados por defecto: la ruta no existe", async () => {
    const app = Fastify();
    const r = await montarGrupos(app, {}, { repo: crearRepoGruposMemoria(), ahora: () => AHORA });
    expect(r.habilitado).toBe(false);
    const res = await app.inject({ method: "POST", url: "/grupos/convertir", payload: { tenantId: "rochester", texto: TEXTO } });
    expect(res.statusCode).toBe(404);
    await app.close();
  });

  it("exige el token y no entrega el Excel antes de la aprobación humana", async () => {
    const app = await appConGrupos();
    const sinToken = await app.inject({ method: "POST", url: "/grupos/convertir", headers: { "content-type": "application/json" }, payload: { tenantId: "rochester", texto: TEXTO, roomingCsv: CSV } });
    expect(sinToken.statusCode).toBe(401);
    expect(sinToken.body).not.toContain("Ejemplo");

    const creado = await app.inject({
      method: "POST",
      url: "/grupos/convertir",
      headers: auth(),
      payload: { tenantId: "rochester", texto: TEXTO, roomingCsv: CSV, referencia: "EJEMPLO-RUTA", empresaSlug: "concept", tarifaPaga: "BB1" },
    });
    expect(creado.statusCode).toBe(200);
    const body = creado.json();
    expect(body.puedeExportar).toBe(false);
    expect(body.ficha.estado).toBe("en_revision");

    const excel = await app.inject({ method: "GET", url: `/grupos/${body.id}/excel`, headers: auth() });
    expect(excel.statusCode).toBe(409);
    expect(excel.json().motivo).toMatch(/aprobación humana/);
    expect(excel.headers["content-type"]).not.toMatch(/spreadsheet/);

    const ok = await app.inject({
      method: "POST",
      url: `/grupos/${body.id}/confirmar`,
      headers: auth(),
      payload: { revisor: "Revisor Ejemplo" },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ estado: "aprobado", puedeExportar: true });

    const archivo = await app.inject({ method: "GET", url: `/grupos/${body.id}/excel`, headers: auth() });
    expect(archivo.statusCode).toBe(200);
    expect(archivo.headers["content-disposition"]).toContain("rooming-EJEMPLO.xlsx");
    expect(archivo.rawPayload.subarray(0, 2).toString()).toBe("PK");
    await app.close();
  });

  it("no confirma ni exporta si falta un documento", async () => {
    const app = await appConGrupos();
    const creado = await app.inject({
      method: "POST",
      url: "/grupos/convertir",
      headers: auth(),
      payload: { tenantId: "rochester", texto: TEXTO, roomingCsv: CSV_SIN_DOC, empresaSlug: "concept", tarifaPaga: "BB1" },
    });
    const body = creado.json();
    expect(body.preguntas.some((p: { campo: string }) => p.campo === "numero_documento")).toBe(true);
    expect(body.pasajeros[0].numeroDocumento).toBeNull();

    const confirm = await app.inject({
      method: "POST",
      url: `/grupos/${body.id}/confirmar`,
      headers: auth(),
      payload: { revisor: "Revisor Ejemplo" },
    });
    expect(confirm.statusCode).toBe(409);

    const excel = await app.inject({ method: "GET", url: `/grupos/${body.id}/excel`, headers: auth() });
    expect(excel.statusCode).toBe(409);
    expect(excel.body).not.toContain("PK");
    await app.close();
  });

  it("no abre otra razón social: el alcance es solo Concept", async () => {
    const app = await appConGrupos();
    const res = await app.inject({
      method: "POST",
      url: "/grupos/convertir",
      headers: auth(),
      payload: { tenantId: "rochester", texto: TEXTO, roomingCsv: CSV, empresaSlug: "classic", tarifaPaga: "BB1" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.body).not.toContain("Ejemplo");
    await app.close();
  });

  it("un token incorrecto no alcanza", async () => {
    const app = await appConGrupos();
    const res = await app.inject({
      method: "GET",
      url: "/grupos/no-existe/excel",
      headers: auth("otro-token-distinto"),
    });
    expect(res.statusCode).toBe(401);
    await app.close();
  });
});
