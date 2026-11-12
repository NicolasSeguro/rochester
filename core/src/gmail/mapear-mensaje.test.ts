import { describe, expect, it } from "vitest";
import { mapearMensaje, type MensajeApi } from "./mapear-mensaje.js";

const HEADERS_BASE = [
  { name: "Delivered-To", value: "recepcion@rochester.example" },
  { name: "Authentication-Results", value: "mx.google.com; dkim=pass; spf=pass; dmarc=pass (p=NONE) header.from=prov.com" },
  { name: "From", value: "Proveedor SA <facturas@prov.com>" },
  { name: "Subject", value: "Factura 0001-00001234" },
  { name: "Message-ID", value: "<abc@prov.com>" },
  { name: "Received", value: "from a" },
  { name: "Received", value: "from b" },
];

const multipartConPdf: MensajeApi = {
  id: "18c0ffee",
  threadId: "18c0ff00",
  internalDate: "1700000000000",
  payload: {
    mimeType: "multipart/mixed",
    filename: "",
    headers: HEADERS_BASE,
    body: { size: 0 },
    parts: [
      {
        partId: "0",
        mimeType: "multipart/alternative",
        filename: "",
        body: { size: 0 },
        parts: [
          { partId: "0.0", mimeType: "text/plain", filename: "", body: { size: 12, data: "SG9sYQ" } },
          { partId: "0.1", mimeType: "text/html", filename: "", body: { size: 30, data: "PGI-SG9sYTwvYj4" } },
        ],
      },
      {
        partId: "1",
        mimeType: "application/pdf",
        filename: "factura.pdf",
        body: { attachmentId: "ANGjdJ_att1", size: 45123 },
      },
    ],
  },
};

describe("mapearMensaje", () => {
  it("mapea ids, fecha (internalDate string en ms), asunto, from y adjunto PDF", () => {
    const m = mapearMensaje(multipartConPdf);
    expect(m.id).toBe("18c0ffee");
    expect(m.threadId).toBe("18c0ff00");
    expect(m.fechaInterna).toEqual(new Date(1_700_000_000_000));
    expect(m.asunto).toBe("Factura 0001-00001234");
    expect(m.from).toBe("Proveedor SA <facturas@prov.com>");
    expect(m.adjuntos).toEqual([
      {
        nombre: "factura.pdf",
        mimeType: "application/pdf",
        attachmentId: "ANGjdJ_att1",
        data: null,
        contentId: null,
        inline: false,
        tamano: 45123,
      },
    ]);
  });

  it("conserva TODOS los headers, incluidos los repetidos, en orden", () => {
    const m = mapearMensaje(multipartConPdf);
    expect(m.headers).toEqual(HEADERS_BASE);
    expect(m.headers.filter((h) => h.name === "Received")).toHaveLength(2);
  });

  it("recorre multipart anidado y junta adjuntos de cualquier nivel, ignorando partes de cuerpo", () => {
    const m = mapearMensaje({
      id: "m2",
      threadId: "t2",
      internalDate: "1700000001000",
      payload: {
        mimeType: "multipart/mixed",
        headers: HEADERS_BASE,
        parts: [
          {
            mimeType: "multipart/related",
            parts: [
              { mimeType: "text/html", filename: "", body: { size: 5, data: "x" } },
              { mimeType: "image/png", filename: "logo.png", body: { attachmentId: "att-logo", size: 10 } },
            ],
          },
          { mimeType: "application/pdf", filename: "a.pdf", body: { attachmentId: "att-a", size: 1 } },
          { mimeType: "application/xml", filename: "b.xml", body: { attachmentId: "att-b", size: 2 } },
        ],
      },
    });
    expect(m.adjuntos.map((a) => a.attachmentId)).toEqual(["att-logo", "att-a", "att-b"]);
  });

  it("adjunto chico con filename y body.data (sin attachmentId) se conserva con su data", () => {
    const m = mapearMensaje({
      id: "m3",
      threadId: "t3",
      internalDate: "1",
      payload: {
        mimeType: "multipart/mixed",
        headers: HEADERS_BASE,
        parts: [{ mimeType: "text/plain", filename: "nota.txt", body: { size: 3, data: "YWJj" } }],
      },
    });
    expect(m.adjuntos).toEqual([
      { nombre: "nota.txt", mimeType: "text/plain", attachmentId: null, data: "YWJj", contentId: null, inline: false, tamano: 3 },
    ]);
  });

  it("PDF con attachmentId pero filename vacío se conserva (nombre desde Content-Type name=)", () => {
    const m = mapearMensaje({
      id: "m9",
      threadId: "t9",
      internalDate: "1",
      payload: {
        mimeType: "multipart/mixed",
        headers: HEADERS_BASE,
        parts: [
          {
            mimeType: "application/pdf",
            filename: "",
            headers: [{ name: "Content-Type", value: "application/pdf; name=\"Factura A.pdf\"" }],
            body: { attachmentId: "att-pdf", size: 500 },
          },
          {
            mimeType: "application/pdf",
            filename: "",
            headers: [{ name: "Content-Disposition", value: "attachment; filename=otra.pdf" }],
            body: { attachmentId: "att-pdf2", size: 1 },
          },
          { mimeType: "application/pdf", filename: "", body: { attachmentId: "att-pdf3", size: 1 } },
        ],
      },
    });
    expect(m.adjuntos.map((a) => [a.attachmentId, a.nombre])).toEqual([
      ["att-pdf", "Factura A.pdf"],
      ["att-pdf2", "otra.pdf"],
      ["att-pdf3", "sin-nombre"],
    ]);
    expect(m.omitidas).toBe(0);
  });

  it("logo de firma con Content-ID: se conserva pero marcado inline con su contentId", () => {
    const m = mapearMensaje({
      id: "m10",
      threadId: "t10",
      internalDate: "1",
      payload: {
        mimeType: "multipart/related",
        headers: HEADERS_BASE,
        parts: [
          {
            mimeType: "image/png",
            filename: "logo.png",
            headers: [
              { name: "Content-Disposition", value: "inline; filename=\"logo.png\"" },
              { name: "content-id", value: "<logo123@firma>" },
            ],
            body: { attachmentId: "att-logo", size: 2000 },
          },
        ],
      },
    });
    expect(m.adjuntos).toEqual([
      {
        nombre: "logo.png",
        mimeType: "image/png",
        attachmentId: "att-logo",
        data: null,
        contentId: "<logo123@firma>",
        inline: true,
        tamano: 2000,
      },
    ]);
  });

  it("imagen sin filename ni Content-ID (foto de factura) se conserva, no inline", () => {
    const m = mapearMensaje({
      id: "m11",
      threadId: "t11",
      internalDate: "1",
      payload: { parts: [{ mimeType: "image/jpeg", filename: "", body: { attachmentId: "att-img", size: 9 } }] },
    });
    expect(m.adjuntos).toHaveLength(1);
    expect(m.adjuntos[0]).toMatchObject({ nombre: "sin-nombre", mimeType: "image/jpeg", inline: false });
  });

  it("parte message/rfc822 con filename se conserva y se recorre su contenido", () => {
    const m = mapearMensaje({
      id: "m12",
      threadId: "t12",
      internalDate: "1",
      payload: {
        mimeType: "multipart/mixed",
        headers: HEADERS_BASE,
        parts: [
          {
            mimeType: "message/rfc822",
            filename: "reenviado.eml",
            body: { attachmentId: "att-eml", size: 70000 },
            parts: [{ mimeType: "application/pdf", filename: "adentro.pdf", body: { attachmentId: "att-in", size: 5 } }],
          },
        ],
      },
    });
    expect(m.adjuntos.map((a) => [a.nombre, a.mimeType])).toEqual([
      ["reenviado.eml", "message/rfc822"],
      ["adentro.pdf", "application/pdf"],
    ]);
  });

  it("cuerpos de texto y partes multipart no son adjuntos; un binario sin nombre con attachmentId se cuenta en omitidas", () => {
    const m = mapearMensaje({
      id: "m13",
      threadId: "t13",
      internalDate: "1",
      payload: {
        mimeType: "multipart/mixed",
        headers: HEADERS_BASE,
        parts: [
          { mimeType: "text/plain", filename: "", body: { size: 3, data: "YWJj" } },
          { mimeType: "text/html", filename: "", body: { size: 3, data: "YWJj" } },
          { mimeType: "application/zip", filename: "", body: { attachmentId: "att-zip", size: 7 } },
        ],
      },
    });
    expect(m.adjuntos).toEqual([]);
    expect(m.omitidas).toBe(1);
  });

  it("mensaje simple sin partes ni adjuntos", () => {
    const m = mapearMensaje({
      id: "m4",
      threadId: "t4",
      internalDate: "1700000002000",
      payload: { mimeType: "text/plain", headers: HEADERS_BASE, body: { size: 3, data: "YWJj" } },
    });
    expect(m.adjuntos).toEqual([]);
  });

  it("mensaje de una sola parte que ES el adjunto", () => {
    const m = mapearMensaje({
      id: "m5",
      threadId: "t5",
      internalDate: "1",
      payload: {
        mimeType: "application/pdf",
        filename: "solo.pdf",
        headers: HEADERS_BASE,
        body: { attachmentId: "att-solo", size: 99 },
      },
    });
    expect(m.adjuntos).toEqual([
      {
        nombre: "solo.pdf",
        mimeType: "application/pdf",
        attachmentId: "att-solo",
        data: null,
        contentId: null,
        inline: false,
        tamano: 99,
      },
    ]);
  });

  it("headers From/Subject se buscan sin importar mayúsculas", () => {
    const m = mapearMensaje({
      id: "m6",
      threadId: "t6",
      internalDate: "1",
      payload: {
        headers: [
          { name: "FROM", value: "a@b.com" },
          { name: "subject", value: "hola" },
        ],
      },
    });
    expect(m.from).toBe("a@b.com");
    expect(m.asunto).toBe("hola");
  });

  it("sin From ni Subject ni headers -> null y lista vacía", () => {
    const sinHeaders = mapearMensaje({ id: "m7", threadId: "t7", internalDate: "1", payload: {} });
    expect(sinHeaders.from).toBeNull();
    expect(sinHeaders.asunto).toBeNull();
    expect(sinHeaders.headers).toEqual([]);
    expect(sinHeaders.adjuntos).toEqual([]);
  });

  it("campos faltantes en un adjunto toman defaults seguros", () => {
    const m = mapearMensaje({
      id: "m8",
      threadId: "t8",
      internalDate: "1",
      payload: { parts: [{ filename: "x.bin", body: { attachmentId: "att-x" } }] },
    });
    expect(m.adjuntos).toEqual([
      {
        nombre: "x.bin",
        mimeType: "application/octet-stream",
        attachmentId: "att-x",
        data: null,
        contentId: null,
        inline: false,
        tamano: 0,
      },
    ]);
  });

  it("parsea RFC 2231 filename*=UTF-8''... con percent-decoding (y tiene prioridad sobre filename=)", () => {
    const m = mapearMensaje({
      id: "m14",
      threadId: "t14",
      internalDate: "1",
      payload: {
        parts: [
          {
            mimeType: "application/pdf",
            filename: "",
            headers: [
              { name: "Content-Disposition", value: "attachment; filename=\"basura.pdf\"; filename*=UTF-8''Factura%20N%C2%BA%205.pdf" },
            ],
            body: { attachmentId: "att-2231", size: 1 },
          },
          {
            mimeType: "application/pdf",
            filename: "",
            headers: [{ name: "Content-Type", value: "application/pdf; name*=iso-8859-1'es'Informaci%F3n.pdf" }],
            body: { attachmentId: "att-2231b", size: 1 },
          },
        ],
      },
    });
    expect(m.adjuntos.map((a) => a.nombre)).toEqual(["Factura Nº 5.pdf", "Información.pdf"]);
  });

  it("percent-encoding inválido en filename* no rompe: cae a filename= o sin-nombre", () => {
    const m = mapearMensaje({
      id: "m15",
      threadId: "t15",
      internalDate: "1",
      payload: {
        parts: [
          {
            mimeType: "application/pdf",
            headers: [{ name: "Content-Disposition", value: "attachment; filename*=UTF-8''%FF%FE.pdf" }],
            body: { attachmentId: "att-bad", size: 1 },
          },
        ],
      },
    });
    expect(m.adjuntos[0]?.nombre).toBe("sin-nombre");
  });

  it("parte binaria sin nombre con body.data inline (sin attachmentId) cuenta en omitidas; text/plain y text/html no", () => {
    const m = mapearMensaje({
      id: "m16",
      threadId: "t16",
      internalDate: "1",
      payload: {
        mimeType: "multipart/mixed",
        parts: [
          { mimeType: "text/plain", body: { data: "YQ", size: 1 } },
          { mimeType: "text/html", body: { data: "YQ", size: 1 } },
          { mimeType: "application/octet-stream", body: { data: "YQ", size: 1 } },
          { mimeType: "application/zip", body: { attachmentId: "z", size: 1 } },
        ],
      },
    });
    expect(m.adjuntos).toEqual([]);
    expect(m.omitidas).toBe(2);
  });

  it("falla con claridad si faltan id/threadId o internalDate es inválida", () => {
    expect(() => mapearMensaje({ threadId: "t", internalDate: "1", payload: {} })).toThrow(/id/);
    expect(() => mapearMensaje({ id: "i", internalDate: "1", payload: {} })).toThrow(/threadId/);
    expect(() => mapearMensaje({ id: "i", threadId: "t", internalDate: "abc", payload: {} })).toThrow(/internalDate/);
    expect(() => mapearMensaje({ id: "i", threadId: "t", payload: {} })).toThrow(/internalDate/);
  });
});
