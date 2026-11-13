import { describe, expect, it } from "vitest";
import { seleccionarAdjuntosExtraibles, tipoMedioDe, UMBRAL_IMAGEN_CHICA_BYTES } from "./seleccionar-adjuntos.js";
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
const LIM = { maxAdjuntos: 10, maxBytes: 1_000_000 };

describe("tipoMedioDe", () => {
  it.each([
    ["application/pdf", "x.pdf", "application/pdf"],
    ["image/jpeg", "x.jpg", "image/jpeg"],
    ["image/png", "x.png", "image/png"],
    ["image/webp", "x.webp", "image/webp"],
    ["image/gif", "x.gif", "image/gif"],
    ["IMAGE/PNG", "x", "image/png"],
    ["application/pdf; name=x.pdf", "x", "application/pdf"],
    ["application/octet-stream", "Factura.PDF", "application/pdf"],
    ["application/octet-stream", "foto.jpg", "image/jpeg"],
    ["application/octet-stream", "foto.JPEG", "image/jpeg"],
    ["application/octet-stream", "a.png", "image/png"],
    ["application/octet-stream", "a.webp", "image/webp"],
    ["application/octet-stream", "a.gif", "image/gif"],
  ])("%s + %s => %s", (mimeType, nombre, esperado) => {
    expect(tipoMedioDe(adj({ mimeType, nombre }))).toBe(esperado);
  });

  it.each([
    ["application/octet-stream", "datos.zip"],
    ["application/octet-stream", "sin-extension"],
    ["application/zip", "a.pdf"],
    ["text/plain", "a.txt"],
    ["image/svg+xml", "logo.svg"],
    ["image/tiff", "scan.tiff"],
  ])("%s + %s => null (no soportado; la extensión solo rescata octet-stream)", (mimeType, nombre) => {
    expect(tipoMedioDe(adj({ mimeType, nombre }))).toBeNull();
  });
});

describe("seleccionarAdjuntosExtraibles", () => {
  it("mantiene PDF e imágenes soportadas en el orden original", () => {
    const a = adj({ nombre: "1.pdf" });
    const b = adj({ nombre: "2.jpg", mimeType: "image/jpeg" });
    const c = adj({ nombre: "3.png", mimeType: "image/png" });
    const r = seleccionarAdjuntosExtraibles([c, a, b], LIM);
    expect(r.elegidos).toEqual([c, a, b]);
    expect(r.omitidos).toEqual([]);
  });

  it("tipo no soportado => omitido con razon tipo_no_soportado", () => {
    const z = adj({ nombre: "a.zip", mimeType: "application/zip" });
    const r = seleccionarAdjuntosExtraibles([z], LIM);
    expect(r.elegidos).toEqual([]);
    expect(r.omitidos).toEqual([{ adjunto: z, razon: "tipo_no_soportado" }]);
  });

  it("octet-stream con extensión .pdf se conserva", () => {
    const o = adj({ mimeType: "application/octet-stream", nombre: "fac.pdf" });
    expect(seleccionarAdjuntosExtraibles([o], LIM).elegidos).toEqual([o]);
  });

  it("imagen inline (inline=true) => omitida como imagen_inline", () => {
    const i = adj({ mimeType: "image/png", nombre: "logo.png", inline: true, tamano: 50_000 });
    expect(seleccionarAdjuntosExtraibles([i], LIM).omitidos).toEqual([{ adjunto: i, razon: "imagen_inline" }]);
  });

  it("imagen con contentId (aunque inline=false) => omitida como imagen_inline", () => {
    const i = adj({ mimeType: "image/jpeg", nombre: "firma.jpg", contentId: "<logo@firma>", inline: false });
    expect(seleccionarAdjuntosExtraibles([i], LIM).omitidos).toEqual([{ adjunto: i, razon: "imagen_inline" }]);
  });

  it("un PDF con contentId o inline SÍ se conserva", () => {
    const a = adj({ contentId: "<x@y>", inline: true });
    expect(seleccionarAdjuntosExtraibles([a], LIM).elegidos).toEqual([a]);
  });

  it("imagen chica: exactamente 10 KB se conserva; 10 KB - 1 se omite", () => {
    expect(UMBRAL_IMAGEN_CHICA_BYTES).toBe(10_240);
    const justo = adj({ mimeType: "image/png", nombre: "a.png", tamano: 10_240 });
    const chica = adj({ mimeType: "image/png", nombre: "b.png", tamano: 10_239 });
    const r = seleccionarAdjuntosExtraibles([justo, chica], LIM);
    expect(r.elegidos).toEqual([justo]);
    expect(r.omitidos).toEqual([{ adjunto: chica, razon: "imagen_muy_chica" }]);
  });

  it("PDF chico se conserva (el piso solo aplica a imágenes)", () => {
    const p = adj({ tamano: 500 });
    expect(seleccionarAdjuntosExtraibles([p], LIM).elegidos).toEqual([p]);
  });

  it("imagen con tamaño desconocido (0) NO se descarta por chica", () => {
    const i = adj({ mimeType: "image/jpeg", nombre: "foto.jpg", tamano: 0 });
    expect(seleccionarAdjuntosExtraibles([i], LIM).elegidos).toEqual([i]);
  });

  it("tamaño conocido > maxBytes => demasiado_grande; exactamente maxBytes se conserva", () => {
    const justo = adj({ tamano: 1_000_000 });
    const grande = adj({ nombre: "g.pdf", tamano: 1_000_001 });
    const r = seleccionarAdjuntosExtraibles([justo, grande], LIM);
    expect(r.elegidos).toEqual([justo]);
    expect(r.omitidos).toEqual([{ adjunto: grande, razon: "demasiado_grande" }]);
  });

  it("imagen: exactamente 5 MB se conserva; 5 MB + 1 => imagen_demasiado_grande (aunque maxBytes lo permita)", () => {
    const lim = { maxAdjuntos: 10, maxBytes: 20_000_000 };
    const justo = adj({ mimeType: "image/jpeg", nombre: "a.jpg", tamano: 5_242_880 });
    const grande = adj({ mimeType: "image/jpeg", nombre: "b.jpg", tamano: 5_242_881 });
    const r = seleccionarAdjuntosExtraibles([justo, grande], lim);
    expect(r.elegidos).toEqual([justo]);
    expect(r.omitidos).toEqual([{ adjunto: grande, razon: "imagen_demasiado_grande" }]);
  });

  it("un PDF de más de 5 MB usa solo maxBytes", () => {
    const pdf = adj({ tamano: 9_000_000 });
    expect(seleccionarAdjuntosExtraibles([pdf], { maxAdjuntos: 10, maxBytes: 20_000_000 }).elegidos).toEqual([pdf]);
  });

  it("tope: exactamente maxAdjuntos entra completo; uno más se omite con tope_adjuntos (los primeros N, en orden)", () => {
    const todos = Array.from({ length: 4 }, (_, i) => adj({ nombre: `${i}.pdf` }));
    const exacto = seleccionarAdjuntosExtraibles(todos.slice(0, 3), { maxAdjuntos: 3, maxBytes: 1e6 });
    expect(exacto.elegidos).toHaveLength(3);
    expect(exacto.omitidos).toEqual([]);

    const r = seleccionarAdjuntosExtraibles(todos, { maxAdjuntos: 3, maxBytes: 1e6 });
    expect(r.elegidos).toEqual(todos.slice(0, 3));
    expect(r.omitidos).toEqual([{ adjunto: todos[3], razon: "tope_adjuntos" }]);
  });

  it("el tope se aplica sobre los candidatos válidos (los descartados antes no consumen cupo)", () => {
    const logo = adj({ mimeType: "image/png", nombre: "l.png", inline: true });
    const a = adj({ nombre: "a.pdf" });
    const b = adj({ nombre: "b.pdf" });
    const c = adj({ nombre: "c.pdf" });
    const r = seleccionarAdjuntosExtraibles([logo, a, b, c], { maxAdjuntos: 2, maxBytes: 1e6 });
    expect(r.elegidos).toEqual([a, b]);
    expect(r.omitidos).toEqual([
      { adjunto: logo, razon: "imagen_inline" },
      { adjunto: c, razon: "tope_adjuntos" },
    ]);
  });

  it("nada se pierde en silencio: elegidos + omitidos cubre toda la entrada, y las razones son snake_case", () => {
    const entrada = [
      adj({ nombre: "a.pdf" }),
      adj({ nombre: "z.zip", mimeType: "application/zip" }),
      adj({ mimeType: "image/png", nombre: "l.png", inline: true }),
      adj({ mimeType: "image/png", nombre: "px.png", tamano: 100 }),
      adj({ nombre: "big.pdf", tamano: 9e9 }),
      adj({ nombre: "b.pdf" }),
    ];
    const r = seleccionarAdjuntosExtraibles(entrada, { maxAdjuntos: 1, maxBytes: 1e6 });
    expect(r.elegidos.length + r.omitidos.length).toBe(entrada.length);
    for (const o of r.omitidos) expect(o.razon).toMatch(/^[a-z]+(_[a-z]+)*$/);
    expect(r.omitidos.map((o) => o.razon)).toEqual([
      "tipo_no_soportado",
      "imagen_inline",
      "imagen_muy_chica",
      "demasiado_grande",
      "tope_adjuntos",
    ]);
  });

  it("lista vacía => todo vacío", () => {
    expect(seleccionarAdjuntosExtraibles([], LIM)).toEqual({ elegidos: [], omitidos: [] });
  });
});
