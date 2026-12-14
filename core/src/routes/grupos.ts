import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { cargarConfigGrupos } from "../grupos/config.js";
import { cargarCatalogo, cargarCatalogoConcept, empresaGruposActiva } from "../grupos/catalogo.js";
import { convertirGrupo } from "../grupos/convertir.js";
import { evaluarExportacion, exportarExcel, filasDesdePropuesta } from "../grupos/exportar-excel.js";
import { cargarPlantillaEjemplo } from "../grupos/plantilla-excel.js";
import type { RepoGrupos } from "../grupos/repo-memoria.js";

const fecha = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

const esquemaEntrada = z.object({
  tenantId: z.string().trim().min(1).max(80),
  empresaSlug: z.string().trim().min(1).max(40).nullable().optional(),
  cliente: z.string().trim().min(1).max(160).nullable().optional(),
  referencia: z.string().trim().min(1).max(80).nullable().optional(),
  tarifaPaga: z.string().trim().min(1).max(20).nullable().optional(),
  tarifaFree: z.string().trim().min(1).max(20).nullable().optional(),
  texto: z.string().max(20_000).optional().default(""),
  roomingCsv: z.string().max(500_000).nullable().optional(),
  fechaEntrada: fecha.nullable().optional(),
  fechaSalida: fecha.nullable().optional(),
  plazos: z.object({
    sena: fecha.nullable().optional(),
    saldo: fecha.nullable().optional(),
    rooming: fecha.nullable().optional(),
  }).optional(),
});

const esquemaConfirmar = z.object({
  revisor: z.string().trim().min(1).max(80),
});

export type OpcionesRutasGrupos = {
  token: string;
  repo: RepoGrupos;
  ahora: () => Date;
};

/**
 * Rutas de pasajeros. El hook exige el token en todas: no hay modo anónimo.
 * No se escribe en CQR. El Excel sale solo si el checklist cerró y una persona confirmó.
 */
export async function gruposRoutes(app: FastifyInstance, opts: OpcionesRutasGrupos) {
  app.addHook("onRequest", async (req, reply) => {
    if (!tokenValido(req.headers.authorization, opts.token)) {
      return reply.code(401).send({ error: "no_autorizado" });
    }
  });

  app.post("/grupos/convertir", async (req, reply) => {
    const parsed = esquemaEntrada.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({
        error: "pedido_invalido",
        campos: parsed.error.issues.map((i) => i.path.join(".") || "body"),
      });
    }
    const body = parsed.data;
    if (!body.texto.trim() && !body.roomingCsv?.trim()) {
      return reply.code(400).send({ error: "pedido_invalido", campos: ["texto"] });
    }
    const catalogo = catalogoPedido(body.empresaSlug ?? null);
    if (!catalogo) return reply.code(400).send({ error: "pedido_invalido", campos: ["empresaSlug"] });
    const resultado = await convertirGrupo({
      tenantId: body.tenantId,
      texto: body.texto,
      roomingCsv: body.roomingCsv ?? null,
      cliente: body.cliente ?? null,
      empresaSlug: body.empresaSlug ?? catalogo.empresaSlug,
      tarifaPaga: body.tarifaPaga ?? null,
      tarifaFree: body.tarifaFree ?? null,
      catalogo,
      referencia: body.referencia ?? null,
      fechaEntrada: body.fechaEntrada ?? null,
      fechaSalida: body.fechaSalida ?? null,
      plazos: {
        sena: body.plazos?.sena ?? null,
        saldo: body.plazos?.saldo ?? null,
        rooming: body.plazos?.rooming ?? null,
      },
      ahora: opts.ahora(),
    });
    const grupo = opts.repo.crear(resultado);
    return reply.code(200).send({ id: grupo.id, ...resultado });
  });

  app.post("/grupos/:id/confirmar", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const parsed = esquemaConfirmar.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(400).send({ error: "revisor_requerido" });
    const r = opts.repo.confirmar(id, parsed.data.revisor, opts.ahora());
    if (!r.ok && r.motivo === "no_encontrado") return reply.code(404).send({ error: "no_encontrado" });
    if (!r.ok) {
      return reply.code(409).send({
        error: "no_confirmable",
        motivo: "El checklist no cierra o quedan preguntas. No se registra la aprobación.",
        controles: r.grupo.resultado.controles,
        preguntas: r.grupo.resultado.preguntas,
      });
    }
    return reply.code(200).send({
      id: r.grupo.id,
      estado: r.grupo.resultado.ficha.estado,
      puedeExportar: r.grupo.resultado.puedeExportar,
    });
  });

  app.get("/grupos/:id/excel", async (req, reply) => {
    const id = (req.params as { id: string }).id;
    const grupo = opts.repo.obtener(id);
    if (!grupo) return reply.code(404).send({ error: "no_encontrado" });
    const evaluacion = evaluarExportacion(grupo.resultado);
    if (!evaluacion.puedeExportar) {
      return reply.code(409).send({ error: "sin_aprobacion", motivo: evaluacion.motivo });
    }
    const slug = grupo.resultado.ficha.empresaSlug;
    const catalogo = slug ? cargarCatalogo(slug) : cargarCatalogoConcept();
    const plantilla = cargarPlantillaEjemplo();
    const filas = filasDesdePropuesta(grupo.resultado.ficha, grupo.resultado.propuesta, catalogo);
    const buf = await exportarExcel(filas, plantilla);
    const nombre = plantilla.provisorio ? "rooming-EJEMPLO.xlsx" : "rooming.xlsx";
    return reply
      .code(200)
      .type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
      .header("content-disposition", `attachment; filename="${nombre}"`)
      .send(buf);
  });
}

export async function montarGrupos(
  app: FastifyInstance,
  env: Record<string, string | undefined>,
  deps: { repo: RepoGrupos; ahora: () => Date },
): Promise<{ habilitado: boolean }> {
  const cfg = cargarConfigGrupos(env);
  if (!cfg.habilitado) return { habilitado: false };
  await app.register(gruposRoutes, { token: cfg.token, repo: deps.repo, ahora: deps.ahora });
  return { habilitado: true };
}

function catalogoPedido(slug: string | null) {
  if (!empresaGruposActiva(slug)) return null;
  if (!slug) return cargarCatalogoConcept();
  try {
    return cargarCatalogo(slug);
  } catch {
    return null;
  }
}

function tokenValido(header: string | undefined, token: string): boolean {
  if (!header?.startsWith("Bearer ")) return false;
  const dado = header.slice("Bearer ".length).trim();
  if (!dado) return false;
  const a = createHash("sha256").update(dado).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b);
}
