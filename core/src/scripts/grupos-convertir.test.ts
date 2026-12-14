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
  it("sin --aprobar no escribe el Excel", async () => {
    const captura = io();
    const codigo = await ejecutarGruposCli(["--ejemplo", "dossier"], captura.cli);
    expect(codigo).toBe(0);
    expect(captura.archivos).toHaveLength(0);
    expect(captura.out.join("\n")).toMatch(/aprobación humana/);
    expect(captura.out.join("\n")).toMatch(/EJEMPLO/);
  });

  it("con revisor escribe un xlsx de ejemplo", async () => {
    const captura = io();
    const codigo = await ejecutarGruposCli(
      ["--ejemplo", "dossier", "--aprobar", "--revisor", "Revisor Ejemplo", "--salida", "rooming-EJEMPLO.xlsx"],
      captura.cli,
    );
    expect(codigo).toBe(0);
    expect(captura.archivos).toHaveLength(1);
    expect(captura.archivos[0]!.datos.subarray(0, 2).toString()).toBe("PK");
  });
});
