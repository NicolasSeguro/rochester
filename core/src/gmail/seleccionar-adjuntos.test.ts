import { describe, expect, it } from "vitest";
import {
  detectarTipoPorContenido,
  seleccionarAdjuntosExtraibles,
  tipoMedioDe,
  UMBRAL_IMAGEN_CHICA_BYTES,
} from "./seleccionar-adjuntos.js";
import type { AdjuntoGmail } from "./port.js";

const adj = (over: Partial<AdjuntoGmail> = {}): AdjuntoGmail => ({
  nombre: "factura.pdf",
  mimeType: "application/pdf",
  attachmentId: "a",
  data: null,
  contentId: null,
  inline: false,
  tamano: 50_000,
  ...over,
});
const img = (over: Partial<AdjuntoGmail> = {}) => adj({ mimeType: "image/jpeg", nombre: "foto.jpg", ...over });
const inlineImg = (over: Partial<AdjuntoGmail> = {}) => img({ inline: true, contentId: "<x@y>", nombre: "inline.jpg", ...over });
const LIM = { maxAdjuntos: 10, maxBytes: 1_000_000 };
const adjuntosDe = (r: ReturnType<typeof seleccionarAdjuntosExtraibles>) => r.elegidos.map((e) => e.adjunto);

describe("tipoMedioDe", () => {
  it.each([
    ["application/pdf", "x.pdf", "application/pdf"],
    ["image/jpeg", "x.jpg", "image/jpeg"],
    ["image/png", "x.png", "image/png"],
    ["image/webp", "x.webp", "image/webp"],
    ["image/gif", "x.gif", "image/gif"],
    ["IMAGE/PNG", "x", "image/png"],
    ["application/pdf; name=x.pdf", "x", "application/pdf"],
    // alias
    ["image/jpg", "x", "image/jpeg"],
    ["image/pjpeg", "x", "image/jpeg"],
    ["application/x-pdf", "x", "application/pdf"],
    ["application/acrobat", "x", "application/pdf"],
    ["applications/pdf", "x", "application/pdf"],
    ["Application/X-PDF; charset=x", "x", "application/pdf"],
    // genéricos + extensión
    ["application/octet-stream", "Factura.PDF", "application/pdf"],
    ["binary/octet-stream", "f.pdf", "application/pdf"],
    ["application/force-download", "f.png", "image/png"],
    ["application/download", "f.jpeg", "image/jpeg"],
    ["application/x-download", "f.webp", "image/webp"],
    ["", "f.gif", "image/gif"],
    ["application/octet-stream; name=x", "foto.JPG", "image/jpeg"],
  ])("%s + %s => %s", (mimeType, nombre, esperado) => {
    expect(tipoMedioDe(adj({ mimeType, nombre }))).toBe(esperado);
  });

  it.each([
    ["application/octet-stream", "datos.zip"],
    ["application/octet-stream", "sin-extension"],
    ["application/octet-stream", "termina-en-punto."],
    ["", "foto.heic"],
    ["application/zip", "a.pdf"],
    ["text/plain", "a.txt"],
    ["image/svg+xml", "logo.svg"],
    ["image/heic", "foto.heic"],
    ["text/html", "a.html"],
    ["text/xml", "a.xml"],
  ])("%s + %s => null (la extensión solo rescata tipos genéricos)", (mimeType, nombre) => {
    expect(tipoMedioDe(adj({ mimeType, nombre }))).toBeNull();
  });
});

describe("detectarTipoPorContenido", () => {
  const b = (...n: number[]) => Buffer.from(n);
  it("PDF: %PDF- en el offset 0", () => {
    expect(detectarTipoPorContenido(Buffer.from("%PDF-1.7\n..."))).toBe("application/pdf");
  });
  it("PDF: header tolerado hasta el byte 1024 (basura antes)", () => {
    const basura = Buffer.alloc(1019, 0x20);
    expect(detectarTipoPorContenido(Buffer.concat([basura, Buffer.from("%PDF-1.4")]))).toBe("application/pdf");
    const demasiado = Buffer.alloc(1100, 0x20);
    expect(detectarTipoPorContenido(Buffer.concat([demasiado, Buffer.from("%PDF-1.4")]))).toBeNull();
  });
  it("JPEG, PNG, WEBP, GIF87a, GIF89a", () => {
    expect(detectarTipoPorContenido(b(0xff, 0xd8, 0xff, 0xe0, 0))).toBe("image/jpeg");
    expect(detectarTipoPorContenido(b(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0))).toBe("image/png");
    expect(detectarTipoPorContenido(Buffer.concat([Buffer.from("RIFF"), b(1, 2, 3, 4), Buffer.from("WEBPVP8 ")]))).toBe("image/webp");
    expect(detectarTipoPorContenido(Buffer.from("GIF87a...."))).toBe("image/gif");
    expect(detectarTipoPorContenido(Buffer.from("GIF89a...."))).toBe("image/gif");
  });
  it("RIFF que no es WEBP (ej. WAVE), HEIC, ZIP, HTML, vacío y cortos => null", () => {
    expect(detectarTipoPorContenido(Buffer.concat([Buffer.from("RIFF"), b(1, 2, 3, 4), Buffer.from("WAVEfmt ")]))).toBeNull();
    expect(detectarTipoPorContenido(Buffer.from("PK\x03\x04zip"))).toBeNull();
    expect(detectarTipoPorContenido(Buffer.from("<html></html>"))).toBeNull();
    expect(detectarTipoPorContenido(Buffer.alloc(0))).toBeNull();
    expect(detectarTipoPorContenido(b(0xff, 0xd8))).toBeNull();
    expect(detectarTipoPorContenido(Buffer.from("GIF90a"))).toBeNull();
  });
});

describe("seleccionarAdjuntosExtraibles: tipos y tamaños", () => {
  it("mantiene PDF e imágenes soportadas con su tipoMedio (PDFs primero, orden estable)", () => {
    const a = adj({ nombre: "1.pdf" });
    const b = img({ nombre: "2.jpg" });
    const c = img({ mimeType: "image/png", nombre: "3.png" });
    const r = seleccionarAdjuntosExtraibles([c, a, b], LIM);
    expect(r.elegidos).toEqual([
      { adjunto: a, tipoMedio: "application/pdf", requiereSniff: false },
      { adjunto: c, tipoMedio: "image/png", requiereSniff: false },
      { adjunto: b, tipoMedio: "image/jpeg", requiereSniff: false },
    ]);
    expect(r.omitidos).toEqual([]);
  });

  it("alias y octet-stream con extensión se conservan con el tipo normalizado", () => {
    const a = adj({ mimeType: "application/x-pdf", nombre: "x" });
    const o = adj({ mimeType: "application/octet-stream", nombre: "fac.pdf" });
    const r = seleccionarAdjuntosExtraibles([a, o], LIM);
    expect(r.elegidos.map((e) => e.tipoMedio)).toEqual(["application/pdf", "application/pdf"]);
  });

  it.each(["foto.heic", "x.zip", "a.xml", "a.html"])("genérico con extensión no soportada (%s) => tipo_no_soportado visible", (nombre) => {
    const z = adj({ mimeType: "application/octet-stream", nombre });
    const r = seleccionarAdjuntosExtraibles([z], LIM);
    expect(r.elegidos).toEqual([]);
    expect(r.omitidos).toEqual([{ adjunto: z, razon: "tipo_no_soportado" }]);
  });

  it("tipo no soportado explícito => tipo_no_soportado", () => {
    const z = adj({ nombre: "a.zip", mimeType: "application/zip" });
    expect(seleccionarAdjuntosExtraibles([z], LIM).omitidos).toEqual([{ adjunto: z, razon: "tipo_no_soportado" }]);
  });

  it("genérico SIN extensión (PDF llamado 'factura', o vacío) se conserva marcado requiereSniff", () => {
    const a = adj({ mimeType: "application/octet-stream", nombre: "factura" });
    const b = adj({ mimeType: "", nombre: "sin-nombre" });
    const r = seleccionarAdjuntosExtraibles([a, b], LIM);
    expect(r.elegidos).toEqual([
      { adjunto: a, tipoMedio: null, requiereSniff: true },
      { adjunto: b, tipoMedio: null, requiereSniff: true },
    ]);
    expect(r.omitidos).toEqual([]);
  });

  it("un candidato a sniff demasiado grande se omite igual", () => {
    const a = adj({ mimeType: "application/octet-stream", nombre: "factura", tamano: 2_000_000 });
    expect(seleccionarAdjuntosExtraibles([a], LIM).omitidos).toEqual([{ adjunto: a, razon: "demasiado_grande" }]);
  });

  it("un PDF con contentId o inline SÍ se conserva", () => {
    const a = adj({ contentId: "<x@y>", inline: true });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([a], LIM))).toEqual([a]);
  });

  it("imagen chica: exactamente 10 KB se conserva; 10 KB - 1 se omite", () => {
    expect(UMBRAL_IMAGEN_CHICA_BYTES).toBe(10_240);
    const justo = img({ tamano: 10_240 });
    const chica = img({ nombre: "b.jpg", tamano: 10_239 });
    const r = seleccionarAdjuntosExtraibles([justo, chica], LIM);
    expect(adjuntosDe(r)).toEqual([justo]);
    expect(r.omitidos).toEqual([{ adjunto: chica, razon: "imagen_muy_chica" }]);
  });

  it("PDF chico se conserva; imagen con tamaño desconocido (0) no se descarta por chica", () => {
    const p = adj({ tamano: 500 });
    const i = img({ tamano: 0 });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([p, i], LIM))).toEqual([p, i]);
  });

  it("tamaño conocido > maxBytes => demasiado_grande; exactamente maxBytes se conserva", () => {
    const justo = adj({ tamano: 1_000_000 });
    const grande = adj({ nombre: "g.pdf", tamano: 1_000_001 });
    const r = seleccionarAdjuntosExtraibles([justo, grande], LIM);
    expect(adjuntosDe(r)).toEqual([justo]);
    expect(r.omitidos).toEqual([{ adjunto: grande, razon: "demasiado_grande" }]);
  });

  it("imagen: exactamente 5 MB se conserva; 5 MB + 1 => imagen_demasiado_grande (aunque maxBytes lo permita)", () => {
    const lim = { maxAdjuntos: 10, maxBytes: 20_000_000 };
    const justo = img({ tamano: 5_242_880 });
    const grande = img({ nombre: "b.jpg", tamano: 5_242_881 });
    const r = seleccionarAdjuntosExtraibles([justo, grande], lim);
    expect(adjuntosDe(r)).toEqual([justo]);
    expect(r.omitidos).toEqual([{ adjunto: grande, razon: "imagen_demasiado_grande" }]);
  });

  it("un PDF de más de 5 MB usa solo maxBytes", () => {
    const pdf = adj({ tamano: 9_000_000 });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([pdf], { maxAdjuntos: 10, maxBytes: 20_000_000 }))).toEqual([pdf]);
  });
});

describe("seleccionarAdjuntosExtraibles: imágenes inline", () => {
  it("inline CHICA (< 51200) se omite aunque sea lo único del mail", () => {
    const l = inlineImg({ tamano: 51_199 });
    const r = seleccionarAdjuntosExtraibles([l], LIM);
    expect(r.elegidos).toEqual([]);
    expect(r.omitidos).toEqual([{ adjunto: l, razon: "imagen_inline" }]);
  });

  it("inline de exactamente 51200 y sin otro candidato => se conserva (foto de factura pegada en el cuerpo)", () => {
    const f = inlineImg({ tamano: 51_200 });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([f], LIM))).toEqual([f]);
  });

  it("inline grande con tamaño desconocido y sin otro candidato => se conserva", () => {
    const f = inlineImg({ tamano: 0 });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([f], LIM))).toEqual([f]);
  });

  it("inline grande pero hay un PDF => se omite", () => {
    const f = inlineImg({ tamano: 300_000 });
    const p = adj();
    const r = seleccionarAdjuntosExtraibles([f, p], LIM);
    expect(adjuntosDe(r)).toEqual([p]);
    expect(r.omitidos).toEqual([{ adjunto: f, razon: "imagen_inline" }]);
  });

  it("inline grande pero hay una imagen NO inline => se omite", () => {
    const f = inlineImg({ tamano: 300_000 });
    const i = img({ tamano: 80_000 });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([f, i], LIM))).toEqual([i]);
  });

  it("inline grande pero hay una parte a sniffear => se omite", () => {
    const f = inlineImg({ tamano: 300_000 });
    const s = adj({ mimeType: "application/octet-stream", nombre: "factura" });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([f, s], LIM))).toEqual([s]);
  });

  it("dos inline grandes y nada más => se conservan ambas", () => {
    const a = inlineImg({ tamano: 300_000, nombre: "a.jpg" });
    const b = inlineImg({ tamano: 400_000, nombre: "b.jpg" });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([a, b], LIM))).toEqual([a, b]);
  });

  it("otro candidato que fue omitido (ej. PDF demasiado grande) NO cuenta como 'otro extraíble'", () => {
    const f = inlineImg({ tamano: 300_000 });
    const grande = adj({ tamano: 5_000_000 });
    const r = seleccionarAdjuntosExtraibles([f, grande], LIM);
    expect(adjuntosDe(r)).toEqual([f]);
    expect(r.omitidos).toEqual([{ adjunto: grande, razon: "demasiado_grande" }]);
  });

  it("contentId solo (inline=false) también cuenta como inline", () => {
    const f = img({ contentId: "<firma@x>", inline: false, tamano: 20_000 });
    expect(seleccionarAdjuntosExtraibles([f], LIM).omitidos).toEqual([{ adjunto: f, razon: "imagen_inline" }]);
  });
});

describe("seleccionarAdjuntosExtraibles: orden y tope", () => {
  it("orden antes del tope: PDFs, luego imágenes no inline, luego inline; estable dentro de cada grupo", () => {
    const i1 = img({ nombre: "i1.jpg" });
    const p1 = adj({ nombre: "p1.pdf" });
    const l = inlineImg({ tamano: 300_000 });
    const p2 = adj({ nombre: "p2.pdf" });
    const i2 = img({ nombre: "i2.jpg" });
    // la inline se omite por haber otros candidatos: se prueba el orden de los demás
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([i1, p1, l, p2, i2], LIM))).toEqual([p1, p2, i1, i2]);
  });

  it("orden de inline retenidas (sin otro candidato): estable", () => {
    const a = inlineImg({ tamano: 300_000, nombre: "a.jpg" });
    const b = inlineImg({ tamano: 300_000, nombre: "b.jpg" });
    expect(adjuntosDe(seleccionarAdjuntosExtraibles([a, b], LIM))).toEqual([a, b]);
  });

  it("un PDF de términos NO desplaza a la factura: el tope corta por grupo, no por posición", () => {
    const foto = img({ nombre: "foto-factura.jpg" });
    const terminos1 = adj({ nombre: "terminos1.pdf" });
    const terminos2 = adj({ nombre: "terminos2.pdf" });
    const r = seleccionarAdjuntosExtraibles([foto, terminos1, terminos2], { maxAdjuntos: 2, maxBytes: 1e6 });
    expect(adjuntosDe(r)).toEqual([terminos1, terminos2]);
    expect(r.omitidos).toEqual([{ adjunto: foto, razon: "tope_adjuntos" }]);
  });

  it("tope: exactamente maxAdjuntos entra completo; uno más se omite con tope_adjuntos", () => {
    const todos = Array.from({ length: 4 }, (_, i) => adj({ nombre: `${i}.pdf` }));
    const exacto = seleccionarAdjuntosExtraibles(todos.slice(0, 3), { maxAdjuntos: 3, maxBytes: 1e6 });
    expect(exacto.elegidos).toHaveLength(3);
    expect(exacto.omitidos).toEqual([]);
    const r = seleccionarAdjuntosExtraibles(todos, { maxAdjuntos: 3, maxBytes: 1e6 });
    expect(adjuntosDe(r)).toEqual(todos.slice(0, 3));
    expect(r.omitidos).toEqual([{ adjunto: todos[3], razon: "tope_adjuntos" }]);
  });

  it("el tope se aplica sobre los candidatos válidos (los descartados antes no consumen cupo)", () => {
    const logo = inlineImg({ tamano: 20_000, nombre: "l.jpg" });
    const [a, b, c] = ["a", "b", "c"].map((n) => adj({ nombre: `${n}.pdf` }));
    const r = seleccionarAdjuntosExtraibles([logo, a!, b!, c!], { maxAdjuntos: 2, maxBytes: 1e6 });
    expect(adjuntosDe(r)).toEqual([a, b]);
    expect(r.omitidos).toEqual([
      { adjunto: logo, razon: "imagen_inline" },
      { adjunto: c, razon: "tope_adjuntos" },
    ]);
  });
});

describe("seleccionarAdjuntosExtraibles: resumen y omitidos", () => {
  it("nada se pierde en silencio, razones snake_case, omitidos en orden original + tope al final", () => {
    const entrada = [
      adj({ nombre: "a.pdf" }),
      adj({ nombre: "z.zip", mimeType: "application/zip" }),
      inlineImg({ tamano: 20_000 }),
      img({ nombre: "px.jpg", tamano: 100 }),
      adj({ nombre: "big.pdf", tamano: 9e9 }),
      img({ nombre: "enorme.jpg", tamano: 6_000_000 }),
      adj({ nombre: "b.pdf" }),
    ];
    const r = seleccionarAdjuntosExtraibles(entrada, { maxAdjuntos: 1, maxBytes: 1e8 });
    expect(r.elegidos.length + r.omitidos.length).toBe(entrada.length);
    for (const o of r.omitidos) expect(o.razon).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(r.omitidos.map((o) => o.razon)).toEqual([
      "tipo_no_soportado",
      "imagen_inline",
      "imagen_muy_chica",
      "demasiado_grande",
      "imagen_demasiado_grande",
      "tope_adjuntos",
    ]);
  });

  it("resumen: total, elegidos y conteo por razón (sin nombres de archivo)", () => {
    const entrada = [adj(), adj({ nombre: "b.pdf" }), adj({ nombre: "c.pdf" }), adj({ nombre: "z.zip", mimeType: "application/zip" }), adj({ nombre: "y.zip", mimeType: "application/zip" })];
    const r = seleccionarAdjuntosExtraibles(entrada, { maxAdjuntos: 2, maxBytes: 1e6 });
    expect(r.resumen).toEqual({ total: 5, elegidos: 2, omitidosPorRazon: { tipo_no_soportado: 2, tope_adjuntos: 1 } });
    expect(JSON.stringify(r.resumen)).not.toMatch(/\.pdf|\.zip/);
  });

  it("lista vacía => todo vacío", () => {
    expect(seleccionarAdjuntosExtraibles([], LIM)).toEqual({
      elegidos: [],
      omitidos: [],
      resumen: { total: 0, elegidos: 0, omitidosPorRazon: {} },
    });
  });
});
