import { describe, expect, it } from "vitest";
import { convertirGrupo } from "./convertir.js";
import { TEXTO_CANTIDADES_DOSSIER } from "./ejemplos-dossier.js";
import {
  LecturaIaInvalidaError,
  PROMPT_SISTEMA_GRUPOS,
  proponerSolicitudConIa,
  type ClienteLecturaIa,
} from "./interpretar-ia.js";

type Peticion = {
  model: string;
  max_tokens: number;
  system: string;
  messages: { role: string; content: string }[];
  output_config: { format: unknown };
};

function clienteFalso(respuesta: Record<string, unknown> = {}) {
  const peticiones: Peticion[] = [];
  const client = {
    messages: {
      async parse(params: Peticion) {
        peticiones.push(params);
        return {
          stop_reason: "end_turn",
          parsed_output: {
            cliente: null,
            empresa_slug: null,
            referencia: null,
            fecha_entrada: null,
            fecha_salida: null,
            fecha_sena: null,
            fecha_saldo: null,
            fecha_rooming: null,
            lineas: [],
          },
          ...respuesta,
        };
      },
    },
  } as unknown as ClienteLecturaIa;
  return { client, peticiones };
}

const TEXTO = `Cliente: Grupo Ejemplo Austral\n${TEXTO_CANTIDADES_DOSSIER}`;

describe("lectura automática del pedido", () => {
  it("manda solo el texto del pedido, con el prompt que prohíbe inventar", async () => {
    const falso = clienteFalso();
    await proponerSolicitudConIa(falso.client, "claude-x", TEXTO);
    expect(falso.peticiones).toHaveLength(1);
    const p = falso.peticiones[0]!;
    expect(p.model).toBe("claude-x");
    expect(p.system).toBe(PROMPT_SISTEMA_GRUPOS);
    expect(p.system).toMatch(/Nunca inventes/);
    expect(p.messages).toEqual([{ role: "user", content: TEXTO }]);
    expect(p.output_config.format).toBeTruthy();
  });

  it("una fecha o un cliente que no están en el texto se descartan y las cantidades del texto ganan", async () => {
    const falso = clienteFalso({
      parsed_output: {
        cliente: "Persona Inventada",
        empresa_slug: "classic",
        referencia: null,
        fecha_entrada: "1999-01-01",
        fecha_salida: null,
        fecha_sena: null,
        fecha_saldo: null,
        fecha_rooming: null,
        lineas: [{ tipo: "sim", cantidad: 99, free: 0 }],
      },
    });
    const r = await convertirGrupo({
      tenantId: "rochester",
      texto: TEXTO,
      roomingCsv: "habitacion,tipo_habitacion,apellido,nombre,tipo_documento,numero_documento,free\nS01,sim,Ejemplo,Uno,DNI,EJ-9999,no",
      ahora: new Date("2026-03-20T15:00:00.000Z"),
      clienteIa: falso.client,
      modeloIa: "claude-x",
    });
    expect(JSON.stringify(falso.peticiones)).not.toContain("EJ-9999");
    expect(r.solicitud.fechaEntrada).toBeNull();
    expect(r.solicitud.cliente).toBe("Grupo Ejemplo Austral");
    expect(r.solicitud.empresaSlug).toBeNull();
    expect(r.solicitud.lineas.find((l) => l.tipo === "sim")).toMatchObject({ cantidad: 2, free: 0 });
    expect(r.solicitud.lineas.find((l) => l.tipo === "sim")?.cantidad).not.toBe(99);
    expect(JSON.stringify(r.solicitud)).not.toContain("1999-01-01");
    expect(JSON.stringify(r.solicitud)).not.toContain("Persona Inventada");
    expect(r.preguntas.some((p) => p.campo === "cantidades")).toBe(true);
    expect(r.preguntas.some((p) => p.campo === "fecha_entrada")).toBe(true);
  });

  it("si la IA no devuelve un schema usable, se sigue con el texto y se pregunta", async () => {
    const falso = clienteFalso({ parsed_output: null });
    await expect(proponerSolicitudConIa(falso.client, "m", TEXTO)).rejects.toBeInstanceOf(LecturaIaInvalidaError);
    const r = await convertirGrupo({
      tenantId: "rochester",
      texto: TEXTO,
      ahora: new Date("2026-03-20T15:00:00.000Z"),
      clienteIa: falso.client,
    });
    expect(r.solicitud.lineas.find((l) => l.tipo === "twin")).toMatchObject({ cantidad: 20, free: 1 });
    expect(r.preguntas.some((p) => p.campo === "lectura_ia")).toBe(true);
  });
});
