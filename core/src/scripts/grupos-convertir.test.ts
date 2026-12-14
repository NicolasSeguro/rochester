import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ejecutarGruposCli } from "./grupos-convertir.js";

function io() {
  const out: string[] = [];
  const err: string[] = [];
  const archivos: { ruta: string; datos: Buffer }[] = [];
  return {
    out,
    err,
    archivos,
    cli: {
      stdout: (s: string) => out.push(s),
      stderr: (s: string) => err.push(s),
      escribirArchivo: (ruta: string, datos: Buffer) => archivos.push({ ruta, datos }),
    },
  };
}

describe("CLI de grupos", () => {
  it("rechaza otra razón social: el alcance es solo RH Concept", async () => {
    const captura = io();
    const codigo = await ejecutarGruposCli(["--ejemplo", "dossier", "--empresa", "classic"], captura.cli);
    expect(codigo).toBe(1);
    expect(captura.err.join("\n")).toMatch(/solo para RH Concept/);
    expect(captura.archivos).toHaveLength(0);
  });

  it("el ejemplo de Concept avisa COM2 y no escribe el Excel si el sim no mapea", async () => {
    const captura = io();
    const codigo = await ejecutarGruposCli(["--ejemplo", "dossier", "--tarifa-paga", "BB1"], captura.cli);
    expect(codigo).toBe(2);
    expect(captura.archivos).toHaveLength(0);
    const texto = captura.out.join("\n");
    expect(texto).toMatch(/COM2/);
    expect(texto).toMatch(/HTRBCD/);
    expect(texto).toMatch(/TIPHAB 02/);
    expect(texto).toMatch(/sim/);
  });

  it("un twin con tarifa paga y revisor escribe el xlsx", async () => {
    const dir = mkdtempSync(join(tmpdir(), "grupos-"));
    const rooming = join(dir, "rooming.csv");
    writeFileSync(rooming, "habitacion,tipo_habitacion,apellido,nombre,tipo_documento,numero_documento,free\nT01,twin,Ejemplo,Uno,DNI,EJ-1,no\nT01,twin,Ejemplo,Dos,DNI,EJ-2,no\n");
    const captura = io();
    const codigo = await ejecutarGruposCli([
      "--texto", "Cliente: Grupo Ejemplo Austral\nEmpresa: concept\nEntrada: 2026-06-01\nSalida: 2026-06-03\nSeña: 2026-05-01\nSaldo: 2026-05-20\nRooming: 2026-05-25\n1 twin",
      "--rooming", rooming,
      "--empresa", "concept",
      "--tarifa-paga", "BB1",
      "--aprobar",
      "--revisor", "Revisor Ejemplo",
      "--salida", "rooming-EJEMPLO.xlsx",
      "--ahora", "2026-04-01T15:00:00.000Z",
    ], captura.cli);
    expect(codigo).toBe(0);
    expect(captura.archivos).toHaveLength(1);
    expect(captura.archivos[0]!.datos.subarray(0, 2).toString()).toBe("PK");
  });
});
