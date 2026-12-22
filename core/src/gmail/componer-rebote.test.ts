import { describe, expect, it } from "vitest";
import { DestinatarioNoRespondibleError, componerRebote, decodificarVistaPrevia, vistaPreviaRebote } from "./componer-rebote.js";

type Parseado = { headers: { name: string; value: string }[]; bodyRaw: string; body: string; rawMsg: string };

/** Decodifica `raw` y separa headers (desplegados) del cuerpo (decodificado de base64). */
function parsear(raw: string): Parseado {
  expect(raw).toMatch(/^[A-Za-z0-9_-]+$/); // alfabeto base64url, sin padding ni saltos
  const rawMsg = Buffer.from(raw, "base64url").toString("utf8");
  const i = rawMsg.indexOf("\r\n\r\n");
  expect(i).toBeGreaterThan(0);
  const bloque = rawMsg.slice(0, i);
  const bodyRaw = rawMsg.slice(i + 4);
  const headers: { name: string; value: string }[] = [];
  for (const linea of bloque.split("\r\n")) {
    if (/^[ \t]/.test(linea)) {
      headers[headers.length - 1]!.value += linea; // folding: conserva el espacio inicial
    } else {
      const j = linea.indexOf(":");
      headers.push({ name: linea.slice(0, j), value: linea.slice(j + 1).trim() });
    }
  }
  const body = Buffer.from(bodyRaw.replace(/\r\n/g, ""), "base64").toString("utf8");
  return { headers, bodyRaw, body, rawMsg };
}

const h = (p: Parseado, name: string) => p.headers.filter((x) => x.name.toLowerCase() === name.toLowerCase());

function decodificarAsunto(valor: string): string {
  // une encoded-words separadas por folding y decodifica
  return valor
    .replace(/\?=\s+=\?/g, "?==?")
    .replace(/=\?UTF-8\?B\?([A-Za-z0-9+/=]+)\?=/g, (_m, b64: string) => Buffer.from(b64, "base64").toString("utf8"));
}

const base = {
  causal: "remitente_no_autorizado" as const,
  from: "Juan Pérez <Juan@Proveedor.com>",
  asunto: "Factura 0001-00001234",
  messageIdOriginal: "<abc123@proveedor.com>",
  referencesOriginal: null as string | null,
  casillaPropia: "recepcion@rochester.example",
  threadId: "thread-1",
};

describe("componerRebote - estructura y headers", () => {
  it("devuelve threadId y raw decodificable con CRLF", () => {
    const r = componerRebote(base);
    expect(r.threadId).toBe("thread-1");
    const p = parsear(r.raw);
    expect(p.rawMsg).not.toMatch(/[^\r]\n/); // ningún LF suelto
  });

  it("From = casilla propia, To = email extraído (normalizado), nunca Reply-To", () => {
    const p = parsear(componerRebote(base).raw);
    expect(h(p, "From")[0]?.value).toBe("recepcion@rochester.example");
    expect(h(p, "To")[0]?.value).toBe("juan@proveedor.com");
    expect(h(p, "Reply-To")).toHaveLength(0);
    expect(h(p, "Cc")).toHaveLength(0);
    expect(h(p, "Bcc")).toHaveLength(0);
  });

  it("headers anti-loop y MIME", () => {
    const p = parsear(componerRebote(base).raw);
    expect(h(p, "Auto-Submitted")[0]?.value).toBe("auto-replied");
    expect(h(p, "X-Auto-Response-Suppress")[0]?.value).toBe("All");
    expect(h(p, "Precedence")[0]?.value).toBe("bulk");
    expect(h(p, "MIME-Version")[0]?.value).toBe("1.0");
    expect(h(p, "Content-Type")[0]?.value).toBe("text/plain; charset=UTF-8");
    expect(h(p, "Content-Transfer-Encoding")[0]?.value).toBe("base64");
    expect(h(p, "Message-ID")).toHaveLength(0);
  });

  it("Subject: Re: + original; no duplica Re:", () => {
    expect(h(parsear(componerRebote(base).raw), "Subject")[0]?.value).toBe("Re: Factura 0001-00001234");
    const p = parsear(componerRebote({ ...base, asunto: "RE: Factura" }).raw);
    expect(h(p, "Subject")[0]?.value).toBe("RE: Factura");
  });

  it("asunto null o vacío -> asunto por defecto", () => {
    expect(h(parsear(componerRebote({ ...base, asunto: null }).raw), "Subject")[0]?.value).toBe("Re: (sin asunto)");
    expect(h(parsear(componerRebote({ ...base, asunto: " \r\n " }).raw), "Subject")[0]?.value).toBe("Re: (sin asunto)");
  });

  it("In-Reply-To y References desde el Message-ID original", () => {
    const p = parsear(componerRebote(base).raw);
    expect(h(p, "In-Reply-To")[0]?.value).toBe("<abc123@proveedor.com>");
    expect(h(p, "References")[0]?.value).toBe("<abc123@proveedor.com>");
  });

  it("References conserva la cadena original y agrega el id al final", () => {
    const p = parsear(
      componerRebote({ ...base, referencesOriginal: "<a@x.com>\r\n <b@x.com>" }).raw,
    );
    expect(h(p, "References")[0]?.value).toBe("<a@x.com> <b@x.com> <abc123@proveedor.com>");
  });

  it("References descarta tokens inválidos o inyectados", () => {
    const p = parsear(
      componerRebote({ ...base, referencesOriginal: "<ok@x.com> basura <a b@x.com> <z@x.com>" }).raw,
    );
    expect(h(p, "References")[0]?.value).toBe("<ok@x.com> <z@x.com> <abc123@proveedor.com>");
    expect(p.rawMsg).not.toContain("basura");
  });

  it("sin Message-ID -> omite In-Reply-To y References sin fallar", () => {
    for (const mid of [null, "", "   "]) {
      const p = parsear(componerRebote({ ...base, messageIdOriginal: mid, referencesOriginal: "<a@x.com>" }).raw);
      expect(h(p, "In-Reply-To")).toHaveLength(0);
      expect(h(p, "References")).toHaveLength(0);
    }
  });

  it("Message-ID malformado o con CR/LF -> se omite (no se inyecta)", () => {
    const malos = ["<a@x.com>\r\nBcc: x@y.com", "a@x.com", "<a@x.com", "<<a@x.com>>", "<a b@x.com>", "<a@x.com> <b@x.com>"];
    for (const mid of malos) {
      const p = parsear(componerRebote({ ...base, messageIdOriginal: mid }).raw);
      expect(h(p, "In-Reply-To")).toHaveLength(0);
      expect(h(p, "References")).toHaveLength(0);
      expect(h(p, "Bcc")).toHaveLength(0);
    }
  });
});

describe("componerRebote - causales", () => {
  it("rechaza remitente_no_verificado en runtime (backscatter)", () => {
    expect(() =>
      // @ts-expect-error el tipo ya prohíbe esta causal en compilación
      componerRebote({ ...base, causal: "remitente_no_verificado" }),
    ).toThrow(/remitente_no_verificado/);
  });

  it("rechaza causales desconocidas", () => {
    // @ts-expect-error causal inexistente
    expect(() => componerRebote({ ...base, causal: "otra" })).toThrow();
  });

  it("textos distintos por causal, ambos aclaran que NO se procesó", () => {
    const a = parsear(componerRebote({ ...base, causal: "remitente_no_autorizado" }).raw).body;
    const b = parsear(componerRebote({ ...base, causal: "remitente_inactivo" }).raw).body;
    expect(a).not.toBe(b);
    for (const t of [a, b]) {
      expect(t).toMatch(/NO fue procesada/);
      expect(t).toContain("\r\n");
    }
  });

  it("no revela reglas internas ni cita el original", () => {
    const body = parsear(
      componerRebote({ ...base, asunto: "SECRETO-ASUNTO-XYZ", from: "Nombre Raro <juan@proveedor.com>" }).raw,
    ).body;
    expect(body).not.toContain("SECRETO-ASUNTO-XYZ");
    expect(body).not.toContain("juan@proveedor.com");
    expect(body).not.toMatch(/maestro|DMARC|lista|tope|CUIT/i);
  });

  it("contactoSoporte: aparece si se pasa, se omite si no", () => {
    const sin = parsear(componerRebote(base).raw).body;
    expect(sin).not.toContain("Contacto:");
    const con = parsear(componerRebote({ ...base, contactoSoporte: "administracion@rochester.example" }).raw).body;
    expect(con).toContain("Contacto: administracion@rochester.example");
  });

  it("contactoSoporte vacío o sólo espacios se omite; CR/LF se colapsan", () => {
    expect(parsear(componerRebote({ ...base, contactoSoporte: "  \r\n " }).raw).body).not.toContain("Contacto:");
    const body = parsear(componerRebote({ ...base, contactoSoporte: "a@x.com\r\nBcc: z" }).raw).body;
    expect(body).toContain("Contacto: a@x.com Bcc: z");
  });

  it("cuerpo en base64 con líneas de a lo sumo 76 caracteres y round-trip UTF-8", () => {
    const p = parsear(componerRebote({ ...base, contactoSoporte: "Administración - Teléfono 11 5555" }).raw);
    for (const linea of p.bodyRaw.split("\r\n")) expect(linea.length).toBeLessThanOrEqual(76);
    expect(p.body).toContain("Administración - Teléfono 11 5555");
    expect(p.body).toContain("Hola");
  });
});

describe("componerRebote - destinatario", () => {
  it("lanza si from no tiene email válido", () => {
    expect(() => componerRebote({ ...base, from: "sin mail" })).toThrow(/destinatario/i);
    expect(() => componerRebote({ ...base, from: "" })).toThrow(/destinatario/i);
  });

  it("lanza si from trae varios remitentes", () => {
    expect(() => componerRebote({ ...base, from: "a@x.com, b@y.com" })).toThrow(/destinatario/i);
  });

  it("display name con email falso entre comillas no gana", () => {
    const p = parsear(componerRebote({ ...base, from: '"boss@evil.com" <real@prov.com>' }).raw);
    expect(h(p, "To")[0]?.value).toBe("real@prov.com");
  });

  it("from con CRLF + Bcc inyectado: es ambiguo (2 mails) y no se responde a nadie", () => {
    expect(() => componerRebote({ ...base, from: "Pepe <pepe@prov.com>\r\nBcc: victima@y.com" })).toThrow(/destinatario/i);
  });

  it("from con CRLF pero un solo mail: To queda limpio, sin header inyectado", () => {
    const p = parsear(componerRebote({ ...base, from: "Pepe <pepe@prov.com>\r\nX-Evil: 1" }).raw);
    expect(h(p, "To")[0]?.value).toBe("pepe@prov.com");
    expect(h(p, "X-Evil")).toHaveLength(0);
  });

  it("display name raro (acentos, símbolos) no afecta el To", () => {
    const p = parsear(componerRebote({ ...base, from: "=?UTF-8?B?w4FsdmFybw==?= <alvaro@prov.com>" }).raw);
    expect(h(p, "To")[0]?.value).toBe("alvaro@prov.com");
  });

  it("casillaPropia inválida o con inyección lanza", () => {
    expect(() => componerRebote({ ...base, casillaPropia: "x@y.com\r\nBcc: a@b.com" })).toThrow(/casilla/i);
    expect(() => componerRebote({ ...base, casillaPropia: "sin-arroba" })).toThrow(/casilla/i);
  });
});

describe("componerRebote - asunto", () => {
  it("inyección de header en el asunto: no crea headers nuevos", () => {
    const p = parsear(componerRebote({ ...base, asunto: "Hola\r\nBcc: x@y.com" }).raw);
    expect(h(p, "Bcc")).toHaveLength(0);
    expect(h(p, "Subject")[0]?.value).toBe("Re: Hola Bcc: x@y.com");
    expect(p.rawMsg).not.toMatch(/\r\nBcc:/);
  });

  it("LF solo y otros caracteres de control también se neutralizan", () => {
    const p = parsear(componerRebote({ ...base, asunto: "A\nBcc: x@y.com\u0000\u0007B" }).raw);
    expect(h(p, "Bcc")).toHaveLength(0);
    expect(h(p, "Subject")[0]?.value).toBe("Re: A Bcc: x@y.com B");
  });

  it("asunto no ASCII se codifica como encoded-word UTF-8 y hace round-trip", () => {
    const asunto = "Factura Nº 123 – Compañía Ñandú ✓";
    const p = parsear(componerRebote({ ...base, asunto }).raw);
    const v = h(p, "Subject")[0]!.value;
    expect(v).toMatch(/^=\?UTF-8\?B\?/);
    expect(v).not.toMatch(/[^\x20-\x7e]/); // header 100% ASCII
    expect(decodificarAsunto(v)).toBe(`Re: ${asunto}`);
  });

  it("asunto no ASCII largo: cada encoded-word <= 75 chars y no corta caracteres multibyte", () => {
    const asunto = "ñ".repeat(60) + "😀".repeat(20);
    const p = parsear(componerRebote({ ...base, asunto }).raw);
    const v = h(p, "Subject")[0]!.value;
    const palabras = v.match(/=\?UTF-8\?B\?[A-Za-z0-9+/=]+\?=/g) ?? [];
    expect(palabras.length).toBeGreaterThan(1);
    for (const w of palabras) expect(w.length).toBeLessThanOrEqual(75);
    const dec = decodificarAsunto(v);
    expect(dec).not.toContain("�");
    expect(dec.startsWith("Re: ñññ")).toBe(true);
  });

  it("asunto ASCII larguísimo se trunca", () => {
    const p = parsear(componerRebote({ ...base, asunto: "A".repeat(5000) }).raw);
    const v = h(p, "Subject")[0]!.value;
    expect(v.length).toBeLessThanOrEqual(200);
    expect(v.startsWith("Re: AAAA")).toBe(true);
  });
});

describe("componerRebote - endurecimiento de destinatario y tokens", () => {
  it("rechaza destinatario con caracteres fuera de ASCII imprimible (NUL, U+0085, no ASCII)", () => {
    for (const from of ["a\u0000b@prov.com", "a\u0085b@prov.com", "ñandú@prov.com", "x@prové.com"]) {
      expect(() => componerRebote({ ...base, from })).toThrow(/destinatario/i);
    }
  });

  it("rechaza responder a la propia casilla (case-insensitive)", () => {
    expect(() => componerRebote({ ...base, from: "Recepcion@Rochester.example" })).toThrow(/propia|loop/i);
  });

  it("rechaza responder a direcciones automáticas", () => {
    for (const from of [
      "mailer-daemon@prov.com",
      "MAILER-DAEMON@googlemail.com",
      "postmaster@prov.com",
      "no-reply@prov.com",
      "noreply@prov.com",
      "do-not-reply@prov.com",
      "no-reply-facturas@prov.com",
    ]) {
      expect(() => componerRebote({ ...base, from })).toThrow(/autom/i);
    }
  });

  it("no rechaza direcciones normales parecidas", () => {
    expect(() => componerRebote({ ...base, from: "reply@prov.com" })).not.toThrow();
    expect(() => componerRebote({ ...base, from: "noelia@prov.com" })).not.toThrow();
  });

  it("Message-ID con caracteres no imprimibles o no ASCII se omite", () => {
    for (const mid of ["<a\u0000b@x.com>", "<a\u0085b@x.com>", "<ñ@x.com>"]) {
      const p = parsear(componerRebote({ ...base, messageIdOriginal: mid }).raw);
      expect(h(p, "In-Reply-To")).toHaveLength(0);
    }
  });

  it("References descarta tokens con NUL, U+0085 o no ASCII", () => {
    const p = parsear(componerRebote({ ...base, referencesOriginal: "<a\u0000@x.com> <b\u0085@x.com> <ñ@x.com> <ok@x.com>" }).raw);
    expect(h(p, "References")[0]?.value).toBe("<ok@x.com> <abc123@proveedor.com>");
  });
});

describe("componerRebote - asunto: folding y encoded-words entrantes", () => {
  it("asunto ASCII con espacios se pliega a <= 78 columnas y se desplega al original", () => {
    const original = Array.from({ length: 14 }, (_, i) => `palabra${i}`).join(" ");
    const p = parsear(componerRebote({ ...base, asunto: original }).raw);
    const lineas = p.rawMsg.split("\r\n\r\n")[0]!.split("\r\n");
    const i = lineas.findIndex((l) => l.startsWith("Subject:"));
    let n = i;
    expect(lineas[n]!.length).toBeLessThanOrEqual(78);
    while (/^[ \t]/.test(lineas[n + 1] ?? "")) {
      n++;
      expect(lineas[n]!.length).toBeLessThanOrEqual(78);
    }
    expect(n).toBeGreaterThan(i);
    expect(h(p, "Subject")[0]?.value.replace(/\s+/g, " ")).toBe(`Re: ${original}`);
  });

  it("decodifica encoded-words B entrantes antes de agregar Re: (sin doble codificación)", () => {
    const enc = "=?UTF-8?B?" + Buffer.from("Factura Nº 5", "utf8").toString("base64") + "?=";
    const p = parsear(componerRebote({ ...base, asunto: enc }).raw);
    expect(decodificarAsunto(h(p, "Subject")[0]!.value)).toBe("Re: Factura Nº 5");
  });

  it("decodifica encoded-words Q y une palabras adyacentes", () => {
    const p = parsear(componerRebote({ ...base, asunto: "=?UTF-8?Q?Factura_N=C2=BA?= =?UTF-8?Q?_7?=" }).raw);
    expect(decodificarAsunto(h(p, "Subject")[0]!.value)).toBe("Re: Factura Nº 7");
  });

  it("encoded-word con CRLF decodificado no inyecta headers", () => {
    const enc = "=?UTF-8?B?" + Buffer.from("x\r\nBcc: a@b.com", "utf8").toString("base64") + "?=";
    const p = parsear(componerRebote({ ...base, asunto: enc }).raw);
    expect(h(p, "Bcc")).toHaveLength(0);
  });

  it("encoded-word inválido queda como texto literal sin romper", () => {
    const p = parsear(componerRebote({ ...base, asunto: "=?UTF-8?X?zzz?=" }).raw);
    expect(h(p, "Subject")[0]?.value).toBe("Re: =?UTF-8?X?zzz?=");
  });
});

describe("componerRebote - detección de automáticos y alias propios", () => {
  it("rechaza variantes con separadores", () => {
    for (const from of [
      "no.reply@prov.com",
      "no_reply@prov.com",
      "do.not.reply@prov.com",
      "mailer_daemon@prov.com",
      "bounce@prov.com",
      "bounces@prov.com",
      "bounce+abc@prov.com",
      "notifications@prov.com",
      "notification-center@prov.com",
      "facturas.noreply@prov.com",
    ]) {
      expect(() => componerRebote({ ...base, from }), from).toThrow(/autom/i);
    }
  });

  it("no rechaza nombres que solo contienen la cadena sin separador", () => {
    for (const from of ["bernoreply@prov.com", "abouncer@prov.com", "ana.postmasterio@prov.com", "bouncer@prov.com"]) {
      expect(() => componerRebote({ ...base, from }), from).not.toThrow();
    }
  });

  it("rechaza la propia casilla como alias +tag", () => {
    expect(() => componerRebote({ ...base, from: "recepcion+x@rochester.example" })).toThrow(/propia/i);
    expect(() => componerRebote({ ...base, casillaPropia: "recepcion+a@rochester.example", from: "recepcion@rochester.example" })).toThrow(/propia/i);
  });

  it("casilla @gmail.com: ignora puntos, +tag y googlemail.com", () => {
    const own = "rochester.facturas@gmail.com";
    for (const from of [
      "rochesterfacturas@gmail.com",
      "rochester.facturas+z@gmail.com",
      "rochesterfacturas@googlemail.com",
      "r.o.chester.facturas@GoogleMail.com",
    ]) {
      expect(() => componerRebote({ ...base, casillaPropia: own, from }), from).toThrow(/propia/i);
    }
  });

  it("fuera de gmail los puntos SÍ distinguen cuentas", () => {
    expect(() => componerRebote({ ...base, from: "re.cepcion@rochester.example" })).not.toThrow();
  });

  it("otro usuario de gmail no se confunde con la propia", () => {
    expect(() => componerRebote({ ...base, casillaPropia: "rochester.facturas@gmail.com", from: "otra.persona@gmail.com" })).not.toThrow();
  });
});

describe("componerRebote - remitentes automáticos numerados y localizados", () => {
  it("rechaza variantes con dígitos y en otros idiomas", () => {
    for (const from of [
      "noreply123@prov.com",
      "no-reply2@prov.com",
      "donotreply123@prov.com",
      "do-not-reply9@prov.com",
      "autoreply@prov.com",
      "auto-reply@prov.com",
      "auto_reply@prov.com",
      "noresponder@prov.com",
      "no-responder@prov.com",
      "no.responder@prov.com",
      "naoresponder@prov.com",
      "nao-responder@prov.com",
    ]) {
      expect(() => componerRebote({ ...base, from }), from).toThrow(/autom/i);
    }
  });

  it("sigue aceptando nombres que solo contienen la cadena sin separador", () => {
    for (const from of ["bernoreply@prov.com", "bouncer@prov.com", "autoreplyer@prov.com", "ana.noresponderos@prov.com"]) {
      expect(() => componerRebote({ ...base, from }), from).not.toThrow();
    }
  });
});

describe("DestinatarioNoRespondibleError (skip, no retry)", () => {
  const tipado = (from: string, casillaPropia = base.casillaPropia) => {
    try {
      componerRebote({ ...base, from, casillaPropia });
    } catch (e) {
      return e;
    }
    return undefined;
  };

  it("direcciones automáticas lanzan el error tipado con razón 'automatico'", () => {
    const e = tipado("noreply@prov.com");
    expect(e).toBeInstanceOf(DestinatarioNoRespondibleError);
    expect((e as DestinatarioNoRespondibleError).razon).toBe("automatico");
  });

  it("la propia casilla lanza el error tipado con razón 'propia_casilla'", () => {
    const e = tipado(base.casillaPropia);
    expect(e).toBeInstanceOf(DestinatarioNoRespondibleError);
    expect((e as DestinatarioNoRespondibleError).razon).toBe("propia_casilla");
  });

  it("un From ilegible lanza el error tipado con razón 'invalido'", () => {
    const e = tipado("sin mail");
    expect(e).toBeInstanceOf(DestinatarioNoRespondibleError);
    expect((e as DestinatarioNoRespondibleError).razon).toBe("invalido");
  });

  it("errores de programación NO son del tipo skip (casilla propia mal configurada, causal no verificada)", () => {
    expect(tipado("ana@prov.com", "sin-arroba")).not.toBeInstanceOf(DestinatarioNoRespondibleError);
    let e: unknown;
    try {
      componerRebote({ ...base, causal: "remitente_no_verificado" as never });
    } catch (x) {
      e = x;
    }
    expect(e).toBeInstanceOf(Error);
    expect(e).not.toBeInstanceOf(DestinatarioNoRespondibleError);
  });
});

describe("vista previa del rebote", () => {
  it("devuelve destinatario, asunto y cuerpo legibles, iguales a lo que se enviaría", () => {
    const vista = vistaPreviaRebote({ causal: base.causal, from: base.from, asunto: base.asunto });
    const decoded = decodificarVistaPrevia(componerRebote(base).raw);
    expect(vista.destinatario).toBe("juan@proveedor.com");
    expect(vista.asunto).toBe("Re: Factura 0001-00001234");
    expect(vista.cuerpo).toContain("La factura NO fue procesada ni cargada.");
    expect(decoded).toEqual(vista);
  });

  it("no arma vista previa para remitente no verificado", () => {
    expect(() => vistaPreviaRebote({ causal: "remitente_no_verificado", from: base.from, asunto: base.asunto })).toThrow(/backscatter/);
  });
});
