import { describe, expect, it } from "vitest";
import { cargarPadronConceptDesdeJson } from "./padron-concept.js";
import { marcaAutorizada, parsearPlanillaProveedores } from "./planilla.js";

const HEADERS = [
  "Empresa",
  "Hotel",
  "Código",
  "Tipo",
  "Razón Social",
  "Dirección",
  "Email del proveedor",
  "Responsable",
  "Teléfono",
  "Condición Fiscal",
  "CUIT",
  "compras@rochester-hotel.com",
  "tesorería@rochester-hotel.com",
  "danieldagostino@hotmail.com",
];

function fila(over: Record<string, unknown> = {}) {
  const base: unknown[] = [
    "E. BALONGA SACIFI",
    "Rochester Concept",
    7,
    "SER",
    "AGUA SA",
    null,
    over.emailProveedor ?? null,
    null,
    null,
    "RI",
    over.cuit === undefined ? "30-70956507-5" : over.cuit,
    over.compras ?? "SI",
    over.tesoreria ?? "SI",
    over.daniel ?? "SI",
  ];
  return base;
}

describe("marcaAutorizada", () => {
  it("acepta SI, si y x", () => {
    expect(marcaAutorizada("SI")).toBe(true);
    expect(marcaAutorizada("si")).toBe(true);
    expect(marcaAutorizada("x")).toBe(true);
    expect(marcaAutorizada(null)).toBe(false);
  });
});

describe("parsearPlanillaProveedores", () => {
  it("carga Concept con proveedor sin CUIT y email directo", () => {
    const r = parsearPlanillaProveedores({
      empresaSlug: "concept",
      headers: HEADERS,
      filas: [
        fila(),
        [
          "E. BALONGA SACIFI",
          "Rochester Concept",
          375,
          null,
          "PATAGONIA CANDLES SRL",
          null,
          null,
          null,
          null,
          null,
          null,
          "SI",
          "si",
          "SI",
        ],
        [
          "E. BALONGA SACIFI",
          "Rochester Concept",
          360,
          "OPE",
          "LONGHITANO, HUGO FRANC",
          null,
          "ventas@frunch.com.ar",
          null,
          null,
          null,
          "20-10330513-7",
          "SI",
          "SI",
          "SI",
        ],
        ["RIVOTEL SA", "Rochester Classic", 1, null, "OTRO", null, null, null, null, null, "30-11111111-1", "SI", "SI", "SI"],
      ],
    });
    expect(r.errores).toEqual([]);
    expect(r.ok).not.toBeNull();
    expect(r.ok!.proveedores).toHaveLength(3);
    expect(r.ok!.emailsInternos).toContain("tesoreria@rochester-hotel.com");
    expect(r.ok!.emailsInternos).not.toContain("tesorería@rochester-hotel.com");
    const candles = r.ok!.proveedores.find((p) => p.codigo === 375)!;
    expect(candles.cuit).toBeNull();
    expect(candles.emailsAutorizados).toContain("tesoreria@rochester-hotel.com");
    const longhi = r.ok!.proveedores.find((p) => p.codigo === 360)!;
    expect(longhi.emailProveedor).toBe("ventas@frunch.com.ar");
    expect(longhi.emailsAutorizados).toContain("ventas@frunch.com.ar");
    expect(r.ok!.avisos.some((a) => a.includes("PATAGONIA CANDLES SRL"))).toBe(true);
  });
});

describe("padrón Concept empaquetado", () => {
  it("trae 115 proveedores, 10 cuentas internas, tesoreria sin tilde y PATAGONIA CANDLES sin CUIT", () => {
    const p = cargarPadronConceptDesdeJson();
    expect(p.proveedores).toHaveLength(115);
    expect(p.emailsInternos).toEqual([
      "compras@rochester-hotel.com",
      "coordinacioncomercial@rochester-hotel.com",
      "danieldagostino@hotmail.com",
      "gerenciacomercial@rochester-hotel.com",
      "gestiondeprocesos@rochester-hotel.com",
      "msanguinetti@rochester-hotel.com",
      "pagoaproveedores@rochester-hotel.com",
      "rrhh@rochester-hotel.com",
      "tesoreria@rochester-hotel.com",
      "wriccomini@rochester-hotel.com",
    ]);
    expect(p.emailsProveedor).toEqual(["azfacturas@azcom.com.ar", "luciana@bens.com.ar", "ventas@frunch.com.ar"]);
    const candles = p.proveedores.find((x) => x.codigo === 375 && x.nombre === "PATAGONIA CANDLES SRL");
    expect(candles).toBeDefined();
    expect(candles!.cuit).toBeNull();
    expect(p.proveedores.filter((x) => x.cuit === null)).toHaveLength(1);
  });
});
