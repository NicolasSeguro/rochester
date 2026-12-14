import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { EMPRESA_GRUPOS_ACTIVA, RAZON_SOCIAL_GRUPOS_ACTIVA, cargarCatalogoConcept, empresaGruposActiva } from "../grupos/catalogo.js";
import { convertirGrupo } from "../grupos/convertir.js";
import {
  AHORA_DEMO,
  PEDIDO_DOSSIER_COMPLETO,
  REFERENCIA_EJEMPLO,
  roomingDossierCsv,
} from "../grupos/ejemplos-dossier.js";
import { exportarExcel, filasDesdePropuesta } from "../grupos/exportar-excel.js";
import { REPARTO_RESERVA_4309860, leerFixture } from "../grupos/fixtures/biogreen/caso.js";
import { convertirAImportarPax, filasACsv, leerRoomingCliente } from "../grupos/importar-pax.js";
import { cargarPlantillaEjemplo } from "../grupos/plantilla-excel.js";

export type IoCli = {
  stdout: (s: string) => void;
  stderr: (s: string) => void;
  escribirArchivo: (ruta: string, datos: Buffer) => void;
};

/**
 * CLI de la demo. No llama a la IA ni a CQR.
 * Sin `--aprobar` y `--revisor` no escribe el Excel, aunque el checklist esté en verde.
 */
export async function ejecutarGruposCli(argv: string[], io: IoCli): Promise<number> {
  let args: Args;
  try {
    args = parsearArgs(argv);
  } catch (e) {
    io.stderr(e instanceof Error ? e.message : "Argumentos inválidos");
    return 1;
  }
  if (args.ayuda) {
    io.stdout(USO);
    return 0;
  }
  if (args.ejemplo && args.ejemplo !== "dossier" && args.ejemplo !== "biogreen") {
    io.stderr("Los ejemplos son --ejemplo dossier o --ejemplo biogreen.");
    return 1;
  }
  if (args.ejemplo === "biogreen") return ejecutarBiogreen(io);

  const ejemplo = args.ejemplo === "dossier";
  const texto = args.texto ?? (args.textoArchivo ? readFileSync(args.textoArchivo, "utf8") : ejemplo ? PEDIDO_DOSSIER_COMPLETO : "");
  const roomingCsv = args.rooming ? readFileSync(args.rooming, "utf8") : ejemplo ? roomingDossierCsv() : null;
  if (!texto.trim() && !roomingCsv?.trim()) {
    io.stderr("Falta el pedido (--texto o --ejemplo dossier) o el rooming (--rooming).");
    io.stderr(USO);
    return 1;
  }
  if (args.aprobar && !args.revisor) {
    io.stderr("Para aprobar hace falta --revisor (la persona que revisó la asignación).");
    return 1;
  }
  if (args.aprobar && !args.salida) {
    io.stderr("Para aprobar hace falta --salida con la ruta del xlsx.");
    return 1;
  }

  const ahora = args.ahora ? new Date(args.ahora) : ejemplo ? AHORA_DEMO : new Date();
  if (Number.isNaN(ahora.getTime())) {
    io.stderr("--ahora tiene que ser una fecha ISO.");
    return 1;
  }

  if (args.empresa && !empresaGruposActiva(args.empresa)) {
    io.stderr(`Grupos está habilitado solo para RH Concept (${RAZON_SOCIAL_GRUPOS_ACTIVA}, base rochecon).`);
    return 1;
  }
  const catalogo = cargarCatalogoConcept();
  io.stdout(`RH Concept · ${RAZON_SOCIAL_GRUPOS_ACTIVA} (${catalogo.base}). Grupo y pasajeros de ejemplo. Tarifa free: ${args.tarifaFree ?? catalogo.tarifaFree} ${catalogo.notaTarifaFree}`);

  const resultado = await convertirGrupo({
    tenantId: args.tenant ?? "rochester",
    texto,
    roomingCsv,
    cliente: args.cliente ?? null,
    empresaSlug: EMPRESA_GRUPOS_ACTIVA,
    tarifaPaga: args.tarifaPaga ?? null,
    tarifaFree: args.tarifaFree ?? null,
    catalogo,
    referencia: args.referencia ?? (ejemplo ? REFERENCIA_EJEMPLO : null),
    fechaEntrada: args.entrada ?? null,
    fechaSalida: args.salidaFecha ?? null,
    plazos: { sena: args.sena ?? null, saldo: args.saldo ?? null, rooming: args.plazoRooming ?? null },
    ahora,
    revision: args.aprobar ? { aprobada: true, revisor: args.revisor!, en: ahora.toISOString() } : undefined,
  });

  io.stdout(`Estado: ${resultado.ficha.estado}`);
  io.stdout(`Cliente: ${resultado.ficha.cliente ?? "(falta)"}`);
  io.stdout(`Empresa: ${resultado.ficha.empresaSlug ?? "(falta)"}`);
  io.stdout(
    `Plazos: seña ${fmt(resultado.ficha.plazos.sena)} · saldo ${fmt(resultado.ficha.plazos.saldo)} · rooming ${fmt(resultado.ficha.plazos.rooming)}`,
  );
  if (resultado.bloqueo.length > 0) {
    io.stdout("Vista previa HTRBCD (no se escribe en CQR):");
    for (const fila of resultado.bloqueo) {
      io.stdout(`  TIPHAB ${fila.TIPHAB} × ${fila.CANTHA}  ${fila.FCHDSD || "sin desde"} → ${fila.FCHHST || "sin hasta"}  IDHOTEL ${fila.IDHOTEL || "(sin código)"}`);
    }
  }
  io.stdout("Checklist:");
  for (const c of resultado.controles) io.stdout(`  [${c.resultado}] ${c.nombre}: ${c.detalle}`);
  if (resultado.preguntas.length > 0) {
    io.stdout("Preguntas (no se inventan estos datos):");
    for (const p of resultado.preguntas) io.stdout(`  - ${p.pregunta}`);
  } else {
    io.stdout("Preguntas: ninguna.");
  }

  const falla = resultado.controles.some((c) => c.resultado === "fail") || resultado.preguntas.length > 0;
  if (!resultado.puedeExportar) {
    if (!args.aprobar && !falla) {
      io.stdout("Falta la aprobación humana (--aprobar --revisor). No se generó el Excel.");
      return 0;
    }
    io.stderr("No se generó el Excel.");
    return 2;
  }

  const plantilla = cargarPlantillaEjemplo();
  const buf = await exportarExcel(filasDesdePropuesta(resultado.ficha, resultado.propuesta, catalogo), plantilla);
  io.escribirArchivo(args.salida!, buf);
  io.stdout(`Excel de ejemplo escrito en ${args.salida} (${buf.length} bytes). No importar a CQR: la plantilla es provisoria.`);
  return 0;
}

function fmt(plazo: { fecha: string | null; estado: string }): string {
  return `${plazo.fecha ?? "sin fecha"} (${plazo.estado})`;
}

type Args = {
  ayuda: boolean;
  ejemplo?: string;
  texto?: string;
  textoArchivo?: string;
  rooming?: string;
  empresa?: string;
  tenant?: string;
  cliente?: string;
  referencia?: string;
  ahora?: string;
    revisor?: string;
    salida?: string;
    tarifaPaga?: string;
    tarifaFree?: string;
  entrada?: string;
  salidaFecha?: string;
  sena?: string;
  saldo?: string;
  plazoRooming?: string;
  aprobar: boolean;
};

function parsearArgs(argv: string[]): Args {
  const out: Args = { ayuda: false, aprobar: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    const valor = () => argv[++i];
    if (a === "--ayuda" || a === "-h") out.ayuda = true;
    else if (a === "--aprobar") out.aprobar = true;
    else if (a === "--ejemplo") out.ejemplo = valor();
    else if (a === "--texto") out.texto = valor();
    else if (a === "--texto-archivo") out.textoArchivo = valor();
    else if (a === "--rooming") out.rooming = valor();
    else if (a === "--empresa") out.empresa = valor();
    else if (a === "--tenant") out.tenant = valor();
    else if (a === "--cliente") out.cliente = valor();
    else if (a === "--referencia") out.referencia = valor();
    else if (a === "--ahora") out.ahora = valor();
    else if (a === "--revisor") out.revisor = valor();
    else if (a === "--tarifa-paga") out.tarifaPaga = valor();
    else if (a === "--tarifa-free") out.tarifaFree = valor();
    else if (a === "--salida") out.salida = valor();
    else if (a === "--entrada") out.entrada = valor();
    else if (a === "--salida-fecha") out.salidaFecha = valor();
    else if (a === "--sena") out.sena = valor();
    else if (a === "--saldo") out.saldo = valor();
    else if (a === "--plazo-rooming") out.plazoRooming = valor();
    else throw new Error(`Argumento desconocido: ${a}`);
  }
  return out;
}

async function ejecutarBiogreen(io: IoCli): Promise<number> {
  const leido = leerRoomingCliente(leerFixture("rooming_cliente_anon.csv"));
  const r = convertirAImportarPax({ huespedes: leido.huespedes, reparto: REPARTO_RESERVA_4309860, anio: 2026 });
  const esperado = leerFixture("rooming_sistema_anon_hoja1.csv");
  const obtenido = filasACsv(r.filas);
  io.stdout("Caso Biogreen anonimizado · RH Concept · bloqueo 4309734 → reserva 4309860.");
  io.stdout("Pasajeros Pasajero NNN. No se escribe en CQR.");
  io.stdout(obtenido === esperado
    ? "La salida coincide con la hoja 1 anonimizada (columnas, separadores, TipoHab y fechas)."
    : "La salida NO coincide con la hoja 1.");
  io.stdout("Para revisión humana:");
  for (const item of r.revision) io.stdout(`  - ${item.detalle}`);
  io.stdout(`Alertas de restricción alimentaria: ${r.alertas.length} (no van en el archivo).`);
  io.stdout(`Documentos faltantes: ${r.preguntas.filter((p) => p.campo === "documento").length}. No se inventan.`);
  return obtenido === esperado ? 0 : 2;
}

const USO = `Uso (solo RH Concept, base rochecon):
  npm run grupos:convertir -- --ejemplo biogreen
  npm run grupos:convertir -- --ejemplo dossier
  npm run grupos:convertir -- --ejemplo dossier --tarifa-paga BB1 --aprobar --revisor "Revisor Ejemplo" --salida ./rooming-EJEMPLO.xlsx
  npm run grupos:convertir -- --tarifa-free HU

La tarifa free por defecto es COM2 COMPLIMENTARY. --tarifa-free acepta otra tarifa tipo F del catálogo.
La demo visual está en grupos.html. No escribe en CQR.`;

const invocado = process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (invocado) {
  ejecutarGruposCli(process.argv.slice(2), {
    stdout: (s) => console.log(s),
    stderr: (s) => console.error(s),
    escribirArchivo: (ruta, datos) => writeFileSync(ruta, datos),
  })
    .then((codigo) => process.exit(codigo))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : "Error en grupos:convertir");
      process.exit(1);
    });
}
