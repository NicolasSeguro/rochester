import { describe, expect, it } from "vitest";
import {
  NOMBRES_CONTROL,
  aDecimal2,
  aEnteroPositivo,
  aFechaIso,
  construirFilaFactura,
  controlesDeFactura,
  decidirEstado,
  mapearControl,
  normalizarCae,
  type CtxControles,
} from "./decidir-factura.js";
import type { FacturaExtraida } from "./schema.js";
import { claveDedup, verificarFactura } from "./verificar.js";

function factura(over: Partial<FacturaExtraida> = {}): FacturaExtraida {
  return {
    es_comprobante: true,
    tipo: "factura",
    letra: "A",
    punto_venta: "00004",
    numero: "00012345",
    fecha_emision: "2026-10-01",
    fecha_vencimiento_pago: null,
    emisor: { cuit: "30-71234567-1", razon_social: "Proveedor SA" },
    receptor: { cuit: "30-50001091-2", razon_social: "Rochester SA" },
    cae: "12345678901234",
    cae_vencimiento: "2026-10-11",
    moneda: "ARS",
    importes: { neto_gravado: 100, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: 121 },
    alicuotas: [],
    observaciones: [],
    ...over,
  };
}

const EMPRESA_A = { id: "e-a", cuit: "30-50001091-2" };
const EMPRESA_B = { id: "e-b", cuit: "30-71234567-1" };
const PROVEEDOR_A = {
  id: "p-a",
  empresaId: "e-a",
  cuit: "30-71234567-1",
  nombre: "Proveedor SA",
  codigo: 10,
  emails: ["ana@prov.com", "tesoreria@rochester-hotel.com"],
};
const AHORA = new Date("2026-10-05T12:00:00.000Z");
const ctx = (over: Partial<CtxControles> = {}): CtxControles => ({
  empresas: [EMPRESA_A, EMPRESA_B],
  proveedores: [PROVEEDOR_A],
  remitente: "ana@prov.com",
  caeRepetido: false,
  ahora: AHORA,
  ...over,
});
const meta = { tenantId: "t1", mensajeId: "m1", remitente: "ana@prov.com", canal: "email" as const };
const controlesDe = (f: FacturaExtraida, c: CtxControles = ctx()) => controlesDeFactura(f, verificarFactura(f), c);
const porNombre = (f: FacturaExtraida, c?: CtxControles) =>
  Object.fromEntries(controlesDe(f, c).controles.map((x) => [x.nombre, x]));

describe("aDecimal2", () => {
  it("formatea con exactamente 2 decimales", () => {
    expect(aDecimal2(0)).toBe("0.00");
    expect(aDecimal2(5)).toBe("5.00");
    expect(aDecimal2(10.5)).toBe("10.50");
    expect(aDecimal2(121.1)).toBe("121.10");
    expect(aDecimal2(1234567.89)).toBe("1234567.89");
  });

  it("no arrastra ruido de punto flotante (0.1 + 0.2, 1.005, 8.345)", () => {
    expect(aDecimal2(0.1 + 0.2)).toBe("0.30");
    expect(aDecimal2(1.005)).toBe("1.01");
    expect(aDecimal2(8.345)).toBe("8.35");
    expect(aDecimal2(0.004)).toBe("0.00");
    expect(aDecimal2(0.005)).toBe("0.01");
    expect(aDecimal2(19.999)).toBe("20.00");
  });

  it("límites de numeric(14,2) = 12 enteros + 2 decimales: 999999999999.99 entra, 1000000000000.00 no", () => {
    expect(aDecimal2(999999999999.99)).toBe("999999999999.99");
    expect(aDecimal2(999999999999)).toBe("999999999999.00");
    expect(aDecimal2(1e12)).toBeNull();
    expect(aDecimal2(999999999999.999)).toBeNull(); // redondea a 1000000000000.00
    expect(aDecimal2(-999999999999.99)).toBe("-999999999999.99");
    expect(aDecimal2(-1e12)).toBeNull();
    expect(aDecimal2(1e14)).toBeNull();
    expect(aDecimal2(99999999999999.99)).toBeNull();
    expect(aDecimal2(1e21)).toBeNull();
    expect(aDecimal2(1e300)).toBeNull();
  });

  it("NaN e Infinity son null", () => {
    expect(aDecimal2(Number.NaN)).toBeNull();
    expect(aDecimal2(Infinity)).toBeNull();
    expect(aDecimal2(-Infinity)).toBeNull();
  });

  it("conserva el signo tal cual (notas de crédito) y nunca devuelve -0.00", () => {
    expect(aDecimal2(-121)).toBe("-121.00");
    expect(aDecimal2(-0.1 - 0.2)).toBe("-0.30");
    expect(aDecimal2(-0)).toBe("0.00");
    expect(aDecimal2(-0.001)).toBe("0.00");
  });

  it("notación exponencial chica", () => {
    expect(aDecimal2(1e-7)).toBe("0.00");
    expect(aDecimal2(-1e-7)).toBe("0.00");
    expect(aDecimal2(1.5e-2)).toBe("0.02");
  });
});

describe("aEnteroPositivo", () => {
  it("solo dígitos, sin ceros a la izquierda", () => {
    expect(aEnteroPositivo("00004")).toBe(4);
    expect(aEnteroPositivo("00012345")).toBe(12345);
    expect(aEnteroPositivo("7")).toBe(7);
  });
  it("rechaza vacío, no dígitos, cero y signos", () => {
    for (const s of ["", " ", "abc", "12a", "1-2", "-5", "+5", "1.5", "0", "0000"]) expect(aEnteroPositivo(s), s).toBeNull();
  });
  it("debe caber en int32", () => {
    expect(aEnteroPositivo("2147483647")).toBe(2147483647);
    expect(aEnteroPositivo("2147483648")).toBeNull();
    expect(aEnteroPositivo("99999999999999999999")).toBeNull();
  });
  it("ignora espacios alrededor pero no adentro", () => {
    expect(aEnteroPositivo(" 12 ")).toBe(12);
    expect(aEnteroPositivo("1 2")).toBeNull();
  });
});

describe("aFechaIso", () => {
  it("devuelve la medianoche UTC de una fecha válida", () => {
    expect(aFechaIso("2026-10-01")).toEqual(new Date("2026-10-01T00:00:00.000Z"));
    expect(aFechaIso("2024-02-29")).toEqual(new Date("2024-02-29T00:00:00.000Z"));
  });
  it("null para fechas imposibles o mal formadas", () => {
    for (const s of ["2026-02-30", "2025-02-29", "2026-13-01", "2026-00-10", "2026-10-32", "01/10/2026", "2026-1-1", "", "ayer", "2026-10-01T10:00:00Z", "0000-01-01", "1800-01-01", "9999-12-31"]) {
      expect(aFechaIso(s), s).toBeNull();
    }
  });
});

describe("normalizarCae", () => {
  it("quita espacios y devuelve null si queda vacío", () => {
    expect(normalizarCae(" 1234 5678 9012 34 ")).toBe("12345678901234");
    expect(normalizarCae("")).toBeNull();
    expect(normalizarCae("  ")).toBeNull();
    expect(normalizarCae(null)).toBeNull();
  });
});

describe("mapearControl", () => {
  it("pass => ok; fail y warn se conservan", () => {
    expect(mapearControl({ resultado: "pass", detalle: "x" })).toEqual({ resultado: "ok", detalle: "x" });
    expect(mapearControl({ resultado: "fail", detalle: "y" })).toEqual({ resultado: "fail", detalle: "y" });
    expect(mapearControl({ resultado: "warn", detalle: "z" })).toEqual({ resultado: "warn", detalle: "z" });
  });
  it("trunca el detalle a 300 caracteres", () => {
    const r = mapearControl({ resultado: "fail", detalle: "a".repeat(1000) });
    expect(r.detalle.length).toBeLessThanOrEqual(300);
  });
});

describe("controlesDeFactura: nombres y forma", () => {
  it("emite todos los controles con nombres estables y sin repetidos", () => {
    const { controles } = controlesDe(factura());
    expect(controles.map((c) => c.nombre)).toEqual([
      "sumas",
      "cuit_emisor",
      "cuit_receptor",
      "cae",
      "importes_validos",
      "datos_comprobante",
      "empresa_por_cuit",
      "cae_repetido",
      "proveedor_padron",
      "remitente_del_proveedor",
    ]);
    expect(new Set(controles.map((c) => c.nombre)).size).toBe(controles.length);
    expect([...NOMBRES_CONTROL]).toEqual(controles.map((c) => c.nombre));
    expect(controles.every((c) => c.detalle.length <= 300)).toBe(true);
  });

  it("factura sana: todo ok", () => {
    const r = controlesDe(factura());
    expect(r.controles.map((c) => c.resultado)).toEqual(Array(10).fill("ok"));
    expect(r.empresaId).toBe("e-a");
    expect(r.proveedorId).toBe("p-a");
  });

  it("los controles de verificar se mapean con su resultado", () => {
    const c = porNombre(factura({ importes: { neto_gravado: 100, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: 999 } }));
    expect(c.sumas!.resultado).toBe("fail");
    const d = porNombre(factura({ emisor: { cuit: null, razon_social: null }, receptor: { cuit: "30-50001091-3", razon_social: null }, cae: "123" }));
    expect(d.cuit_emisor!.resultado).toBe("fail");
    expect(d.cuit_receptor!.resultado).toBe("fail");
    expect(d.cae!.resultado).toBe("fail");
  });
});

describe("importes_validos", () => {
  const con = (i: Partial<FacturaExtraida["importes"]>, tipo: FacturaExtraida["tipo"] = "factura") =>
    factura({ tipo, importes: { neto_gravado: 100, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: 121, ...i } });

  it("ok con nulls en los componentes y con montos válidos", () => {
    expect(porNombre(con({ neto_gravado: null, iva_total: null })).importes_validos!.resultado).toBe("ok");
  });
  it("total ausente o no positivo: fail para factura y nota de débito", () => {
    for (const tipo of ["factura", "nota_debito"] as const) {
      for (const total of [null, 0, -5]) {
        const c = porNombre(con({ total }, tipo)).importes_validos!;
        expect(c.resultado, `${tipo} ${total}`).toBe("fail");
        expect(c.detalle).toContain("total");
      }
    }
  });
  it("nota de crédito: total null => fail; total 0 => warn; total distinto de cero => ok (con cualquier signo)", () => {
    expect(porNombre(con({ total: null }, "nota_credito")).importes_validos!.resultado).toBe("fail");
    expect(porNombre(con({ total: 0, neto_gravado: 0, iva_total: 0 }, "nota_credito")).importes_validos!.resultado).toBe("warn");
    expect(porNombre(con({ total: -121 }, "nota_credito")).importes_validos!.resultado).toBe("ok");
    expect(porNombre(con({ total: 121 }, "nota_credito")).importes_validos!.resultado).toBe("ok");
  });
  it("recibo y otro: sin exigencia sobre el total", () => {
    for (const tipo of ["recibo", "otro"] as const) {
      expect(porNombre(con({ total: null }, tipo)).importes_validos!.resultado).toBe("ok");
      expect(porNombre(con({ total: 0 }, tipo)).importes_validos!.resultado).toBe("ok");
    }
  });
  it("un importe inválido gana sobre el warn de total cero", () => {
    expect(porNombre(con({ total: 0, iva_total: Number.NaN }, "nota_credito")).importes_validos!.resultado).toBe("fail");
  });
  it("fail con NaN, Infinity y fuera de rango, nombrando el campo", () => {
    for (const total of [Number.NaN, Infinity, 1e12, 1e15]) {
      const c = porNombre(con({ total })).importes_validos!;
      expect(c.resultado).toBe("fail");
      expect(c.detalle).toContain("total");
    }
    for (const campo of ["neto_gravado", "iva_total", "total"] as const) {
      expect(porNombre(con({ [campo]: 1e12 })).importes_validos!.resultado, campo).toBe("fail");
    }
  });
  it("un importe de 1e12 se guarda como NULL y la factura queda rechazada por importes_validos", () => {
    const f = con({ neto_gravado: 1e12 });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.neto).toBeNull();
    expect(fila.estado).toBe("rechazada");
    expect(fila.causal).toContain("importes_validos");
  });
  it("fail con negativos en una factura, pero no en una nota de crédito", () => {
    const f = porNombre(con({ neto_gravado: -100, iva_total: -21, total: -121 }, "factura")).importes_validos!;
    expect(f.resultado).toBe("fail");
    expect(f.detalle).toContain("neto_gravado");
    const nc = porNombre(con({ neto_gravado: -100, iva_total: -21, total: -121 }, "nota_credito")).importes_validos!;
    expect(nc.resultado).toBe("ok");
  });
  it("nota de crédito con importes positivos también es ok (se respeta el signo dado)", () => {
    expect(porNombre(con({}, "nota_credito")).importes_validos!.resultado).toBe("ok");
  });
});

describe("datos_comprobante", () => {
  it("ok con todo presente y bien formado", () => {
    expect(porNombre(factura()).datos_comprobante!.resultado).toBe("ok");
  });
  it("warn si faltan o son ilegibles punto de venta, número, fecha o moneda", () => {
    for (const over of [
      { punto_venta: null },
      { numero: null },
      { punto_venta: "A-1" },
      { numero: "99999999999999" },
      { fecha_emision: null },
      { fecha_emision: "2026-02-30" },
      { fecha_vencimiento_pago: "mañana" },
      { moneda: "pesos argentinos" },
    ] as Partial<FacturaExtraida>[]) {
      expect(porNombre(factura(over)).datos_comprobante!.resultado, JSON.stringify(over)).toBe("warn");
    }
  });
  it("sin fecha de vencimiento de pago o sin moneda NO es problema: la moneda ausente es warn, el vencimiento ausente ok", () => {
    expect(porNombre(factura({ fecha_vencimiento_pago: null })).datos_comprobante!.resultado).toBe("ok");
    expect(porNombre(factura({ moneda: null })).datos_comprobante!.resultado).toBe("warn");
  });
});

describe("datos_comprobante: plausibilidad de la fecha de emisión (reloj fijo 2026-10-05)", () => {
  const fecha = (s: string) => porNombre(factura({ fecha_emision: s })).datos_comprobante!;

  it("ok dentro de la ventana, incluidos los bordes (+7 días, -3 años)", () => {
    expect(fecha("2026-10-05").resultado).toBe("ok");
    expect(fecha("2026-10-12").resultado).toBe("ok");
    expect(fecha("2023-10-05").resultado).toBe("ok");
  });
  it("warn si está más de 7 días en el futuro", () => {
    const c = fecha("2026-10-13");
    expect(c.resultado).toBe("warn");
    expect(c.detalle).toContain("futuro");
    expect(c.detalle).toContain("2026-10-13");
  });
  it("warn si es de hace más de 3 años", () => {
    const c = fecha("2023-10-04");
    expect(c.resultado).toBe("warn");
    expect(c.detalle).toContain("antigua");
  });
  it("nunca falla ni rechaza por la fecha", () => {
    const f = factura({ fecha_emision: "2099-01-01" });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.estado).toBe("en_espera");
  });
  it("la fecha usa el reloj inyectado, no el real", () => {
    const c = porNombre(factura({ fecha_emision: "2026-10-01" }), ctx({ ahora: new Date("2031-01-01T00:00:00Z") })).datos_comprobante!;
    expect(c.resultado).toBe("warn");
  });
});

describe("empresa_por_cuit", () => {
  it("ok y resuelve empresaId cuando el CUIT receptor coincide", () => {
    const r = controlesDe(factura());
    expect(r.controles.find((c) => c.nombre === "empresa_por_cuit")!.resultado).toBe("ok");
    expect(r.empresaId).toBe("e-a");
  });

  it("compara normalizado: puntos, guiones y espacios no importan, de ambos lados", () => {
    const f = factura({ receptor: { cuit: "30.50001091.2", razon_social: null } });
    expect(controlesDe(f, ctx({ empresas: [{ id: "x", cuit: "30 50001091 2" }] })).empresaId).toBe("x");
    const g = factura({ receptor: { cuit: "30500010912", razon_social: null } });
    expect(controlesDe(g, ctx({ empresas: [{ id: "y", cuit: "30-50001091-2" }] })).empresaId).toBe("y");
  });

  it("warn (no fail) si no hay match y alguna empresa tiene CUIT pendiente", () => {
    const f = factura({ receptor: { cuit: "20-11111111-2", razon_social: null } });
    const r = controlesDe(f, ctx({ empresas: [EMPRESA_B, { id: "e-c", cuit: null }] }));
    const c = r.controles.find((x) => x.nombre === "empresa_por_cuit")!;
    expect(c.resultado).toBe("warn");
    expect(c.detalle).toContain("pendiente de carga");
    expect(r.empresaId).toBeNull();
  });

  it("todas las empresas con CUIT null => warn y empresaId null", () => {
    const r = controlesDe(factura(), ctx({ empresas: [{ id: "a", cuit: null }, { id: "b", cuit: null }] }));
    expect(r.controles.find((c) => c.nombre === "empresa_por_cuit")!.resultado).toBe("warn");
    expect(r.empresaId).toBeNull();
  });

  it("un CUIT de empresa vacío o sin dígitos cuenta como pendiente", () => {
    const r = controlesDe(factura({ receptor: { cuit: "20-11111111-2", razon_social: null } }), ctx({ empresas: [EMPRESA_B, { id: "z", cuit: "  " }] }));
    expect(r.controles.find((c) => c.nombre === "empresa_por_cuit")!.resultado).toBe("warn");
  });

  it("fail solo si TODAS las empresas tienen CUIT y ninguna coincide", () => {
    const f = factura({ receptor: { cuit: "20-11111111-2", razon_social: null } });
    const r = controlesDe(f, ctx());
    expect(r.controles.find((c) => c.nombre === "empresa_por_cuit")!.resultado).toBe("fail");
    expect(r.empresaId).toBeNull();
  });

  it("sin lista de empresas => warn (datos faltantes), nunca fail", () => {
    expect(porNombre(factura(), ctx({ empresas: [] })).empresa_por_cuit!.resultado).toBe("warn");
  });

  it("receptor sin CUIT => warn (el fallo ya lo reporta cuit_receptor)", () => {
    const f = factura({ receptor: { cuit: null, razon_social: null } });
    const c = porNombre(f);
    expect(c.empresa_por_cuit!.resultado).toBe("warn");
    expect(c.cuit_receptor!.resultado).toBe("fail");
  });

  it("CUIT presente en más de una empresa => warn y sin empresaId (ambiguo)", () => {
    const r = controlesDe(factura(), ctx({ empresas: [EMPRESA_A, { id: "dup", cuit: "30500010912" }] }));
    expect(r.controles.find((c) => c.nombre === "empresa_por_cuit")!.resultado).toBe("warn");
    expect(r.empresaId).toBeNull();
  });
});

describe("proveedor_padron y remitente_del_proveedor", () => {
  it("sin padrón: warn y no cambia la causal pendiente_validacion_cqr", () => {
    const r = controlesDe(factura(), ctx({ proveedores: [] }));
    expect(r.controles.find((c) => c.nombre === "proveedor_padron")!.resultado).toBe("warn");
    const fila = construirFilaFactura(factura(), verificarFactura(factura()), ctx({ proveedores: [] }), meta)!;
    expect(fila.estado).toBe("en_espera");
    expect(fila.causal).toBe("pendiente_validacion_cqr");
    expect(fila.proveedorId).toBeNull();
  });

  it("CUIT emisor en el padrón y remitente habilitado: ok y proveedorId", () => {
    const r = controlesDe(factura());
    expect(r.proveedorId).toBe("p-a");
    expect(r.controles.find((c) => c.nombre === "proveedor_padron")!.resultado).toBe("ok");
    expect(r.controles.find((c) => c.nombre === "remitente_del_proveedor")!.resultado).toBe("ok");
  });

  it("normaliza tesorería con tilde al cruzar el remitente", () => {
    const r = controlesDe(factura(), ctx({ remitente: "Tesorería@Rochester-Hotel.com" }));
    expect(r.controles.find((c) => c.nombre === "remitente_del_proveedor")!.resultado).toBe("ok");
  });

  it("remitente del Gate 0 pero no habilitado para ESE proveedor: fail", () => {
    const fila = construirFilaFactura(factura(), verificarFactura(factura()), ctx({ remitente: "compras@rochester-hotel.com" }), {
      ...meta,
      remitente: "compras@rochester-hotel.com",
    })!;
    expect(fila.estado).toBe("rechazada");
    expect(fila.causal).toContain("remitente_del_proveedor");
  });

  it("CUIT emisor fuera del padrón: en_espera con causal proveedor_padron (alta manual)", () => {
    const f = factura({ emisor: { cuit: "20-11111111-2", razon_social: "Nuevo" } });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.estado).toBe("en_espera");
    expect(fila.causal).toBe("proveedor_padron,remitente_del_proveedor");
    expect(fila.proveedorId).toBeNull();
    expect(fila.controles.find((c) => c.nombre === "proveedor_padron")!.detalle).toContain("alta manual");
  });

  it("factura sin CUIT emisor: no rompe y deja causal clara", () => {
    const f = factura({ emisor: { cuit: null, razon_social: "PATAGONIA CANDLES SRL" } });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.estado).toBe("rechazada");
    expect(fila.causal).toContain("cuit_emisor");
    expect(fila.controles.find((c) => c.nombre === "proveedor_padron")!.detalle).toContain("CUIT emisor ausente");
  });

  it("padrón con proveedor sin CUIT: el match avisa y no inventa el cruce", () => {
    const f = factura({ emisor: { cuit: "30-71234567-1", razon_social: "Otro" } });
    const padron = [
      PROVEEDOR_A,
      { id: "p-pc", empresaId: "e-a", cuit: null, nombre: "PATAGONIA CANDLES SRL", codigo: 375, emails: ["compras@rochester-hotel.com"] },
    ];
    const r = controlesDe(f, ctx({ proveedores: padron }));
    expect(r.proveedorId).toBe("p-a");
    const sinMatch = controlesDe(
      factura({ emisor: { cuit: "20-11111111-2", razon_social: "PATAGONIA CANDLES SRL" } }),
      ctx({ proveedores: padron }),
    );
    expect(sinMatch.controles.find((c) => c.nombre === "proveedor_padron")!.detalle).toContain("PATAGONIA CANDLES SRL");
  });

  it("empresas.cuit pendiente no bloquea el cruce del proveedor", () => {
    const fila = construirFilaFactura(
      factura(),
      verificarFactura(factura()),
      ctx({ empresas: [{ id: "e-a", cuit: null }] }),
      meta,
    )!;
    expect(fila.empresaId).toBeNull();
    expect(fila.proveedorId).toBe("p-a");
    expect(fila.estado).toBe("en_espera");
    expect(fila.controles.find((c) => c.nombre === "empresa_por_cuit")!.resultado).toBe("warn");
  });
});

describe("cae_repetido", () => {
  it("warn si el CAE ya existe en otra factura del tenant, ok si no", () => {
    expect(porNombre(factura(), ctx({ caeRepetido: true })).cae_repetido!.resultado).toBe("warn");
    expect(porNombre(factura(), ctx({ caeRepetido: false })).cae_repetido!.resultado).toBe("ok");
  });
});

describe("decidirEstado", () => {
  const c = (nombre: string, resultado: "ok" | "fail" | "warn") => ({ nombre, resultado, detalle: "" });

  it("todo ok => en_espera con causal pendiente_validacion_cqr", () => {
    expect(decidirEstado([c("sumas", "ok")])).toEqual({ estado: "en_espera", causal: "pendiente_validacion_cqr" });
  });
  it("lista vacía => en_espera (no hay nada que rechace)", () => {
    expect(decidirEstado([])).toEqual({ estado: "en_espera", causal: "pendiente_validacion_cqr" });
  });
  it("warn nunca rechaza", () => {
    expect(decidirEstado([c("sumas", "warn"), c("cae_repetido", "warn")]).estado).toBe("en_espera");
  });
  it("cualquier fail => rechazada con los nombres separados por coma en orden estable", () => {
    expect(decidirEstado([c("cae", "fail"), c("sumas", "fail"), c("cuit_emisor", "ok")])).toEqual({
      estado: "rechazada",
      causal: "sumas,cae",
    });
    // el orden de entrada no cambia la causal
    expect(decidirEstado([c("sumas", "fail"), c("cae", "fail")]).causal).toBe("sumas,cae");
  });
  it("nombres desconocidos van al final, ordenados, y sin duplicados", () => {
    expect(decidirEstado([c("zeta", "fail"), c("alfa", "fail"), c("sumas", "fail"), c("sumas", "fail")]).causal).toBe("sumas,alfa,zeta");
  });

  it("NUNCA devuelve autorizada, para combinaciones aleatorias", () => {
    let semilla = 12345;
    const rnd = () => {
      semilla = (semilla * 1103515245 + 12345) & 0x7fffffff;
      return semilla / 0x7fffffff;
    };
    const rs = ["ok", "fail", "warn"] as const;
    for (let i = 0; i < 1000; i++) {
      const n = Math.floor(rnd() * 10);
      const cs = Array.from({ length: n }, (_, k) => c(`c${k}`, rs[Math.floor(rnd() * 3)]!));
      const r = decidirEstado(cs);
      expect(["en_espera", "rechazada"]).toContain(r.estado);
      expect(r.estado === "rechazada").toBe(cs.some((x) => x.resultado === "fail"));
    }
  });
});

describe("construirFilaFactura", () => {
  it("null cuando no es comprobante", () => {
    const f = factura({ es_comprobante: false });
    expect(construirFilaFactura(f, verificarFactura(f), ctx(), meta)).toBeNull();
  });

  it("factura sana: fila completa, en_espera, empresa resuelta, strings decimales", () => {
    const f = factura();
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila).toMatchObject({
      tenantId: "t1",
      mensajeId: "m1",
      canal: "email",
      remitente: "ana@prov.com",
      empresaId: "e-a",
      claveDedup: claveDedup(f),
      tipo: "factura A",
      puntoVenta: 4,
      numero: 12345,
      cae: "12345678901234",
      fechaEmision: new Date("2026-10-01T00:00:00.000Z"),
      fechaVencimiento: null,
      neto: "100.00",
      iva: "21.00",
      total: "121.00",
      moneda: "ARS",
      estado: "en_espera",
      causal: "pendiente_validacion_cqr",
    });
    expect(JSON.parse(fila.rawJson)).toEqual(f);
    expect(fila.proveedorId).toBe("p-a");
    expect(fila.controles).toHaveLength(10);
    expect(new Set(fila.controles.map((x) => x.nombre)).size).toBe(10);
  });

  it("controles fallidos => rechazada con la causal", () => {
    const f = factura({ cae: null, importes: { neto_gravado: 100, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: 5 } });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.estado).toBe("rechazada");
    expect(fila.causal).toBe("sumas,cae");
    expect(fila.cae).toBeNull();
  });

  it("claveDedup null si la clave está incompleta, y la factura igual se arma", () => {
    const f = factura({ numero: null });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.claveDedup).toBeNull();
    expect(fila.numero).toBeNull();
    expect(fila.estado).toBe("en_espera");
    expect(fila.controles.find((x) => x.nombre === "datos_comprobante")!.resultado).toBe("warn");
  });

  it("un importe inválido queda null y rechaza por importes_validos", () => {
    const f = factura({ importes: { neto_gravado: 100, no_gravado: null, exento: null, iva_total: 21, otros_tributos: null, total: Number.NaN } });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.total).toBeNull();
    expect(fila.neto).toBe("100.00");
    expect(fila.estado).toBe("rechazada");
    expect(fila.causal).toContain("importes_validos");
  });

  it("nota de crédito: conserva el signo recibido", () => {
    const f = factura({ tipo: "nota_credito", importes: { neto_gravado: -100, no_gravado: null, exento: null, iva_total: -21, otros_tributos: null, total: -121 } });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect([fila.neto, fila.iva, fila.total]).toEqual(["-100.00", "-21.00", "-121.00"]);
    expect(fila.estado).toBe("en_espera");
    expect(fila.tipo).toBe("nota_credito A");
  });

  it("CUIT de empresas pendientes: en_espera con warn, no rechaza", () => {
    const f = factura();
    const fila = construirFilaFactura(f, verificarFactura(f), ctx({ empresas: [{ id: "a", cuit: null }] }), meta)!;
    expect(fila.estado).toBe("en_espera");
    expect(fila.empresaId).toBeNull();
  });

  it("receptor desconocido con todas las empresas cargadas: rechazada por empresa_por_cuit", () => {
    const f = factura({ receptor: { cuit: "20-11111111-2", razon_social: null } });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.estado).toBe("rechazada");
    expect(fila.causal).toContain("empresa_por_cuit");
  });

  it("CAE repetido => warn y sigue en_espera", () => {
    const f = factura();
    const fila = construirFilaFactura(f, verificarFactura(f), ctx({ caeRepetido: true }), meta)!;
    expect(fila.estado).toBe("en_espera");
    expect(fila.controles.find((x) => x.nombre === "cae_repetido")!.resultado).toBe("warn");
  });

  it("mensajeId puede ser null y la moneda inválida queda null", () => {
    const f = factura({ moneda: "???" });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), { ...meta, mensajeId: null })!;
    expect(fila.mensajeId).toBeNull();
    expect(fila.moneda).toBeNull();
  });

  it("moneda en minúscula se normaliza a mayúscula", () => {
    const f = factura({ moneda: " usd " });
    expect(construirFilaFactura(f, verificarFactura(f), ctx(), meta)!.moneda).toBe("USD");
  });

  it("sin letra: el tipo va solo", () => {
    const f = factura({ letra: null });
    expect(construirFilaFactura(f, verificarFactura(f), ctx(), meta)!.tipo).toBe("factura");
  });

  it("no lanza con una salida rarísima de la IA", () => {
    const f = factura({
      punto_venta: "",
      numero: "x",
      fecha_emision: "basura",
      moneda: "",
      cae: "   ",
      emisor: { cuit: "", razon_social: null },
      receptor: { cuit: "abc", razon_social: null },
      importes: { neto_gravado: Infinity, no_gravado: -Infinity, exento: Number.NaN, iva_total: 1e40, otros_tributos: null, total: null },
    });
    const fila = construirFilaFactura(f, verificarFactura(f), ctx(), meta)!;
    expect(fila.estado).toBe("rechazada");
    expect(fila.claveDedup).toBeNull();
    expect([fila.neto, fila.iva, fila.total]).toEqual([null, null, null]);
    expect(fila.cae).toBeNull();
    expect(fila.controles.every((c) => c.detalle.length <= 300)).toBe(true);
  });
});
