import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AnthropicError, APIConnectionError, APIError } from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import { clasificarError } from "../errores.js";
import {
  ExtraccionInvalidaError,
  construirBloqueArchivo,
  extraerFacturas,
  extraerFacturasDeBytes,
  PROMPT_SISTEMA,
  TEXTO_USUARIO,
  type ClienteExtraccion,
} from "./extraer.js";

type Peticion = {
  model: string;
  max_tokens: number;
  system: string;
  messages: { role: string; content: Record<string, any>[] }[];
  output_config: { format: Record<string, unknown> };
};

/** Cliente escrito a mano: captura el request real y devuelve la respuesta configurada. Sin red. */
function clienteFalso(respuesta: Record<string, unknown> = {}) {
  const peticiones: Peticion[] = [];
  const base = {
    stop_reason: "end_turn",
    stop_details: null,
    parsed_output: { facturas: [{ es_comprobante: false }] },
    model: "modelo-respondido",
    usage: { input_tokens: 123, output_tokens: 45 },
  };
  const client = {
    messages: {
      async parse(params: Peticion) {
        peticiones.push(params);
        return { ...base, ...respuesta };
      },
    },
  } as unknown as ClienteExtraccion;
  return { client, peticiones };
}

const BYTES = Buffer.from([0x25, 0x50, 0x44, 0x46, 0xfb, 0xff, 0xfe, 0x00, 0x80, 0x3e, 0x3f]);

describe("extraerFacturasDeBytes: caracteres de control", () => {
  it("limpia NUL y controles de TODAS las cadenas de la salida parseada", async () => {
    const { client } = clienteFalso({
      parsed_output: { facturas: [{ es_comprobante: true, cae: "12\u000034", emisor: { cuit: "20\u00001", razon_social: "A\u0000" }, observaciones: ["x\u0001"], importes: { total: 5 } }] },
    });
    const r = await extraerFacturasDeBytes(client, "m", { bytes: BYTES, mediaType: "application/pdf" });
    expect(r.lote.facturas[0]).toMatchObject({ cae: "1234", emisor: { cuit: "201", razon_social: "A" }, observaciones: ["x"], importes: { total: 5 } });
  });
});

describe("construirBloqueArchivo", () => {
  it("PDF => bloque document con source base64 application/pdf", () => {
    expect(construirBloqueArchivo({ bytes: BYTES, mediaType: "application/pdf" })).toEqual({
      type: "document",
      source: { type: "base64", media_type: "application/pdf", data: BYTES.toString("base64") },
    });
  });

  it.each(["image/jpeg", "image/png", "image/webp", "image/gif"] as const)("%s => bloque image con ese media_type", (mediaType) => {
    expect(construirBloqueArchivo({ bytes: BYTES, mediaType })).toEqual({
      type: "image",
      source: { type: "base64", media_type: mediaType, data: BYTES.toString("base64") },
    });
  });

  it("base64 estándar exacto (con padding y alfabeto +/), NO base64url", () => {
    const b = Buffer.from([0xfb, 0xff, 0xfe, 0x3e, 0x3f, 0x01]);
    const bloque = construirBloqueArchivo({ bytes: b, mediaType: "image/png" }) as any;
    expect(bloque.source.data).toBe(b.toString("base64"));
    expect(bloque.source.data).toMatch(/[+/]/);
    expect(Buffer.from(bloque.source.data, "base64").equals(b)).toBe(true);
    const uno = construirBloqueArchivo({ bytes: Buffer.from("a"), mediaType: "image/png" }) as any;
    expect(uno.source.data).toBe("YQ==");
  });

  it("media type no soportado => lanza", () => {
    expect(() => construirBloqueArchivo({ bytes: BYTES, mediaType: "application/zip" as never })).toThrow(/no soportado/);
  });
});

describe("extraerFacturasDeBytes", () => {
  it("arma el request: modelo, max_tokens, system, [archivo, texto] y output_config.format", async () => {
    const f = clienteFalso();
    await extraerFacturasDeBytes(f.client, "claude-x", { bytes: BYTES, mediaType: "application/pdf", nombre: "f.pdf" });
    expect(f.peticiones).toHaveLength(1);
    const p = f.peticiones[0]!;
    expect(p.model).toBe("claude-x");
    expect(p.max_tokens).toBe(16000);
    expect(p.system).toBe(PROMPT_SISTEMA);
    expect(p.messages).toHaveLength(1);
    expect(p.messages[0]!.role).toBe("user");
    expect(p.messages[0]!.content).toEqual([
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: BYTES.toString("base64") } },
      { type: "text", text: "Extraé los comprobantes de este archivo." },
    ]);
    expect(TEXTO_USUARIO).toBe("Extraé los comprobantes de este archivo.");
    expect(p.output_config.format).toMatchObject({ type: "json_schema" });
    expect(p.output_config.format.schema).toBeTypeOf("object");
  });

  it("el prompt de sistema conserva sus reglas clave (no inventar, no recalcular, un elemento por comprobante)", () => {
    expect(PROMPT_SISTEMA).toContain("Sos un extractor de datos de comprobantes fiscales argentinos");
    expect(PROMPT_SISTEMA).toContain("Tu única tarea es TRANSCRIBIR");
    expect(PROMPT_SISTEMA).toContain("Nunca inventes ni deduzcas CUIT, CAE, números ni importes.");
    expect(PROMPT_SISTEMA).toContain("NO recalcules importes");
    expect(PROMPT_SISTEMA).toContain("es_comprobante=false");
  });

  it("imagen => bloque image en el request real", async () => {
    const f = clienteFalso();
    await extraerFacturasDeBytes(f.client, "m", { bytes: BYTES, mediaType: "image/webp", nombre: "foto.webp" });
    expect(f.peticiones[0]!.messages[0]!.content[0]).toEqual({
      type: "image",
      source: { type: "base64", media_type: "image/webp", data: BYTES.toString("base64") },
    });
  });

  it("devuelve lote, modelo de la respuesta y tokens de uso", async () => {
    const lote = { facturas: [{ es_comprobante: false }] };
    const f = clienteFalso({ parsed_output: lote });
    const r = await extraerFacturasDeBytes(f.client, "pedido", { bytes: BYTES, mediaType: "application/pdf", nombre: "x.pdf" });
    expect(r).toEqual({ lote, modelo: "modelo-respondido", tokensEntrada: 123, tokensSalida: 45 });
  });

  it("refusal => lanza con la categoría", async () => {
    const f = clienteFalso({ stop_reason: "refusal", stop_details: { category: "cyber" }, parsed_output: null });
    await expect(
      extraerFacturasDeBytes(f.client, "m", { bytes: BYTES, mediaType: "application/pdf", nombre: "x.pdf" }),
    ).rejects.toThrow("La IA rechazó la solicitud (cyber).");
  });

  it("refusal sin categoría => 'sin categoría'", async () => {
    const f = clienteFalso({ stop_reason: "refusal", stop_details: null, parsed_output: null });
    await expect(
      extraerFacturasDeBytes(f.client, "m", { bytes: BYTES, mediaType: "application/pdf", nombre: "x.pdf" }),
    ).rejects.toThrow("sin categoría");
  });

  it("max_tokens => lanza (respuesta truncada)", async () => {
    const f = clienteFalso({ stop_reason: "max_tokens", parsed_output: null });
    await expect(
      extraerFacturasDeBytes(f.client, "m", { bytes: BYTES, mediaType: "application/pdf", nombre: "x.pdf" }),
    ).rejects.toThrow("Respuesta truncada por max_tokens: el archivo trae demasiados comprobantes.");
  });

  it("parsed_output null => lanza (no cumple el schema)", async () => {
    const f = clienteFalso({ parsed_output: null });
    await expect(
      extraerFacturasDeBytes(f.client, "m", { bytes: BYTES, mediaType: "application/pdf", nombre: "x.pdf" }),
    ).rejects.toThrow("La IA devolvió una salida que no cumple el schema.");
  });

  it("propaga el error del cliente tal cual (la clasificación vive en errores.ts)", async () => {
    const boom = new Error("boom");
    const client = { messages: { parse: async () => { throw boom; } } } as unknown as ClienteExtraccion;
    await expect(
      extraerFacturasDeBytes(client, "m", { bytes: BYTES, mediaType: "application/pdf", nombre: "x.pdf" }),
    ).rejects.toBe(boom);
  });
});

describe("fallos de structured output => ExtraccionInvalidaError (permanente, sin PII)", () => {
  const entrada = { bytes: BYTES, mediaType: "application/pdf" as const, nombre: "x.pdf" };
  const conError = (e: unknown) => ({ messages: { parse: async () => { throw e; } } }) as unknown as ClienteExtraccion;

  it.each([
    ["AnthropicError pelado (JSON inválido / zod)", () => new AnthropicError("Failed to parse structured output: ana@secreto.com")],
    ["APIError sin status", () => new APIError(undefined, undefined, "ana@secreto.com", undefined)],
    ["SyntaxError", () => new SyntaxError("Unexpected token ana@secreto.com")],
  ])("%s se envuelve", async (_n, mk) => {
    const e = await extraerFacturasDeBytes(conError(mk()), "m", entrada).catch((x) => x);
    expect(e).toBeInstanceOf(ExtraccionInvalidaError);
    expect(e.message).not.toContain("secreto");
    expect(clasificarError(e)).toBe("permanente");
  });

  it("errores genuinos de la API / conexión NO se envuelven y conservan su clasificación", async () => {
    const reales = [
      APIError.generate(401, { type: "error", error: { type: "authentication_error", message: "x" } }, undefined, new Headers()),
      APIError.generate(529, { type: "error", error: { type: "overloaded_error", message: "x" } }, undefined, new Headers()),
      new APIConnectionError({}),
    ];
    for (const r of reales) {
      await expect(extraerFacturasDeBytes(conError(r), "m", entrada)).rejects.toBe(r);
    }
  });

  it("lote con facturas vacías => ExtraccionInvalidaError", async () => {
    const f = clienteFalso({ parsed_output: { facturas: [] } });
    await expect(extraerFacturasDeBytes(f.client, "m", entrada)).rejects.toBeInstanceOf(ExtraccionInvalidaError);
  });

  it("refusal, max_tokens y salida nula también son ExtraccionInvalidaError", async () => {
    for (const r of [{ stop_reason: "refusal", parsed_output: null }, { stop_reason: "max_tokens", parsed_output: null }, { parsed_output: null }]) {
      await expect(extraerFacturasDeBytes(clienteFalso(r).client, "m", entrada)).rejects.toBeInstanceOf(ExtraccionInvalidaError);
    }
  });
});

describe("extraerFacturas (por ruta)", () => {
  it("lee el archivo y delega: mismos bytes en base64 y tipo por extensión", async () => {
    const dir = await mkdtemp(join(tmpdir(), "extraer-test-"));
    try {
      const png = join(dir, "FOTO.PNG");
      await writeFile(png, BYTES);
      const f = clienteFalso();
      const r = await extraerFacturas(f.client, "m", png);
      expect(f.peticiones[0]!.messages[0]!.content[0]).toEqual({
        type: "image",
        source: { type: "base64", media_type: "image/png", data: BYTES.toString("base64") },
      });
      expect(r.tokensEntrada).toBe(123);
      const pdf = join(dir, "a.pdf");
      await writeFile(pdf, BYTES);
      await extraerFacturas(f.client, "m", pdf);
      expect((f.peticiones[1]!.messages[0]!.content[0] as any).type).toBe("document");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("extensión no soportada => lanza y no llama al cliente", async () => {
    const dir = await mkdtemp(join(tmpdir(), "extraer-test-"));
    try {
      const txt = join(dir, "a.txt");
      await writeFile(txt, "hola");
      const f = clienteFalso();
      await expect(extraerFacturas(f.client, "m", txt)).rejects.toThrow("Extensión no soportada: .txt");
      expect(f.peticiones).toHaveLength(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
