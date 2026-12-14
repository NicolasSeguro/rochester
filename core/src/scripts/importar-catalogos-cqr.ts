import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { pathToFileURL } from "node:url";
import { armarDemoGrupos, serializarDemo } from "../grupos/demo-datos.js";
import { construirCatalogos } from "../grupos/importar-catalogo.js";

const aqui = dirname(fileURLToPath(import.meta.url));
const raizCore = resolve(aqui, "../..");

export function escribirCatalogos(raizCsv = join(raizCore, "catalogos-cqr"), dirSalida = join(raizCore, "src/grupos/datos/catalogos"), demoJs = resolve(raizCore, "../grupos-demo-datos.js")): void {
  const catalogos = construirCatalogos(raizCsv);
  mkdirSync(dirSalida, { recursive: true });
  for (const catalogo of catalogos) {
    writeFileSync(join(dirSalida, `${catalogo.empresaSlug}.json`), `${JSON.stringify(catalogo, null, 2)}\n`);
  }
  writeFileSync(demoJs, serializarDemo(armarDemoGrupos(catalogos)));
}

const invocado = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invocado) {
  escribirCatalogos();
  console.log("Catálogos de CQR escritos en src/grupos/datos/catalogos y grupos-demo-datos.js");
}
