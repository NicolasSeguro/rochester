import { describe, expect, it } from "vitest";
import { parsearAutorizacionesCsv } from "./autorizaciones-csv.js";

const HEADER = "nombre,email,whatsapp,rubro,cc,tope_por_factura,tope_mensual";

describe("parsearAutorizacionesCsv", () => {
  it("normaliza tesorería con tilde a tesoreria", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nTesoreria,tesorería@rochester-hotel.com,,,,,`);
    expect(r.errores).toEqual([]);
    expect(r.filas[0]!.email).toBe("tesoreria@rochester-hotel.com");
  });

  it("parsea una fila válida y normaliza el email a minúsculas", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna Pérez,ANA@Example.com,+5491100000000,Limpieza,CC-10,150000.50,900000`);
    expect(r.errores).toEqual([]);
    expect(r.filas).toEqual([
      {
        nombre: "Ana Pérez",
        email: "ana@example.com",
        whatsapp: "+5491100000000",
        rubro: "Limpieza",
        cc: "CC-10",
        topePorFactura: "150000.50",
        topeMensual: "900000",
      },
    ]);
  });

  it("convierte campos opcionales vacíos en null", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,,,,`);
    expect(r.errores).toEqual([]);
    expect(r.filas[0]).toMatchObject({
      whatsapp: null,
      rubro: null,
      cc: null,
      topePorFactura: null,
      topeMensual: null,
    });
  });

  it("ignora un BOM al inicio", () => {
    const r = parsearAutorizacionesCsv(`﻿${HEADER}\nAna,ana@example.com,,,,,`);
    expect(r.errores).toEqual([]);
    expect(r.filas).toHaveLength(1);
  });

  it("soporta CRLF y filas vacías", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\r\n\r\nAna,ana@example.com,,,,,\r\n,,,,,,\r\n\r\n`);
    expect(r.errores).toEqual([]);
    expect(r.filas).toHaveLength(1);
  });

  it("soporta campos entre comillas con comas, comillas escapadas y saltos de línea", () => {
    const r = parsearAutorizacionesCsv(
      `${HEADER}\n"Pérez, Ana ""la jefa""",ana@example.com,,"Limpieza\ny mucama",CC-1,,`,
    );
    expect(r.errores).toEqual([]);
    expect(r.filas[0]?.nombre).toBe('Pérez, Ana "la jefa"');
    expect(r.filas[0]?.rubro).toBe("Limpieza\ny mucama");
  });

  it("acepta columnas en distinto orden mientras el header las nombre", () => {
    const r = parsearAutorizacionesCsv(
      "email,nombre,whatsapp,rubro,cc,tope_mensual,tope_por_factura\nana@example.com,Ana,,,,200,100",
    );
    expect(r.errores).toEqual([]);
    expect(r.filas[0]).toMatchObject({ nombre: "Ana", topePorFactura: "100", topeMensual: "200" });
  });

  it("reporta email inválido con número de línea", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,no-es-un-mail,,,,,`);
    expect(r.filas).toEqual([]);
    expect(r.errores).toHaveLength(1);
    expect(r.errores[0]).toMatchObject({ linea: 2 });
    expect(r.errores[0]?.mensaje).toMatch(/email/i);
  });

  it("reporta email faltante", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,,+5491100000000,,,,`);
    expect(r.filas).toEqual([]);
    expect(r.errores[0]?.mensaje).toMatch(/email/i);
  });

  it("reporta nombre faltante", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\n,ana@example.com,,,,,`);
    expect(r.filas).toEqual([]);
    expect(r.errores[0]?.mensaje).toMatch(/nombre/i);
  });

  it("rechaza topes no numéricos o negativos", () => {
    const r = parsearAutorizacionesCsv(
      `${HEADER}\nAna,ana@example.com,,,,abc,\nBeto,beto@example.com,,,,,-5\nCeci,ceci@example.com,,,,1,2`,
    );
    expect(r.filas.map((f) => f.nombre)).toEqual(["Ceci"]);
    expect(r.errores.map((e) => e.linea)).toEqual([2, 3]);
    expect(r.errores[0]?.mensaje).toMatch(/tope_por_factura/);
    expect(r.errores[1]?.mensaje).toMatch(/tope_mensual/);
  });

  it("acepta decimales con punto y rechaza más de 2 decimales", () => {
    const ok = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,,,10.5,`);
    expect(ok.filas[0]?.topePorFactura).toBe("10.5");
    const mal = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,,,10.555,`);
    expect(mal.filas).toEqual([]);
    expect(mal.errores).toHaveLength(1);
  });

  it("detecta emails duplicados sin importar mayúsculas y conserva la primera aparición", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,,,,\nAna 2,ANA@example.com,,,,,`);
    expect(r.filas).toHaveLength(1);
    expect(r.filas[0]?.nombre).toBe("Ana");
    expect(r.errores).toHaveLength(1);
    expect(r.errores[0]).toMatchObject({ linea: 3 });
    expect(r.errores[0]?.mensaje).toMatch(/duplicado/i);
  });

  it("falla con header incompleto indicando las columnas faltantes", () => {
    const r = parsearAutorizacionesCsv("nombre,email\nAna,ana@example.com");
    expect(r.filas).toEqual([]);
    expect(r.errores).toHaveLength(1);
    expect(r.errores[0]).toMatchObject({ linea: 1 });
    expect(r.errores[0]?.mensaje).toMatch(/whatsapp/);
  });

  it("devuelve error si el archivo está vacío", () => {
    const r = parsearAutorizacionesCsv("");
    expect(r.filas).toEqual([]);
    expect(r.errores).toHaveLength(1);
  });

  it("reporta fila con cantidad de columnas distinta al header", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com`);
    expect(r.filas).toEqual([]);
    expect(r.errores[0]?.mensaje).toMatch(/columnas/i);
  });

  it("recorta espacios alrededor de los valores", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\n  Ana , ana@example.com ,,,,,`);
    expect(r.filas[0]).toMatchObject({ nombre: "Ana", email: "ana@example.com" });
  });
  describe("delimitador punto y coma", () => {
    const HEADER_PC = HEADER.replaceAll(",", ";");

    it("autodetecta ; desde el header y acepta coma decimal", () => {
      const r = parsearAutorizacionesCsv(`${HEADER_PC}\nAna;ana@example.com;;Limpieza;CC-1;150000,50;900000`);
      expect(r.errores).toEqual([]);
      expect(r.filas[0]).toMatchObject({ topePorFactura: "150000.50", topeMensual: "900000" });
    });

    it("con ; los campos entre comillas pueden contener comas", () => {
      const r = parsearAutorizacionesCsv(`${HEADER_PC}\n"Pérez, Ana";ana@example.com;;;;;`);
      expect(r.errores).toEqual([]);
      expect(r.filas[0]?.nombre).toBe("Pérez, Ana");
    });

    it("rechaza la coma decimal cuando el archivo es delimitado por comas", () => {
      const r = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,,,"150000,50",`);
      expect(r.filas).toEqual([]);
      expect(r.errores[0]?.mensaje).toMatch(/tope_por_factura/);
    });

    it("rechaza formas ambiguas con separador de miles", () => {
      const r = parsearAutorizacionesCsv(`${HEADER_PC}\nAna;ana@example.com;;;;1,500.00;`);
      expect(r.filas).toEqual([]);
      expect(r.errores[0]?.mensaje).toMatch(/miles/i);
    });
  });

  it("rechaza nombres de columna duplicados sin importar mayúsculas", () => {
    const r = parsearAutorizacionesCsv(`${HEADER},Email\nAna,ana@example.com,,,,,,x@example.com`);
    expect(r.filas).toEqual([]);
    expect(r.errores[0]).toMatchObject({ linea: 1 });
    expect(r.errores[0]?.mensaje).toMatch(/duplicad/i);
  });

  it("reporta comilla sin cerrar al final del archivo", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,"Limpieza,,,`);
    expect(r.filas).toEqual([]);
    expect(r.errores[0]).toMatchObject({ linea: 2 });
    expect(r.errores[0]?.mensaje).toMatch(/comilla sin cerrar/i);
  });

  it("rechaza texto después de una comilla de cierre", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,"rub"x,,,`);
    expect(r.filas).toEqual([]);
    expect(r.errores[0]?.mensaje).toMatch(/comilla/i);
  });

  it("rechaza una comilla suelta dentro de un campo sin comillas", () => {
    const r = parsearAutorizacionesCsv(`${HEADER}\nAna,ana@example.com,,ru"b,,,`);
    expect(r.filas).toEqual([]);
    expect(r.errores[0]?.mensaje).toMatch(/comilla/i);
  });

  it("un archivo con solo header no tiene filas ni errores (el script lo trata como error)", () => {
    const r = parsearAutorizacionesCsv(HEADER);
    expect(r.filas).toEqual([]);
    expect(r.errores).toEqual([]);
  });
});
