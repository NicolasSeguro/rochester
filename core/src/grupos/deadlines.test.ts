import { describe, expect, it } from "vitest";
import { aplicarAlertas, estadoDePlazo, fechaCalendario } from "./deadlines.js";
import type { FichaBloqueo } from "./tipos.js";

const lineas = [{ tipo: "twin" as const, cantidad: 20, free: 1 }];

function ficha(fechas: { sena: string | null; saldo: string | null; rooming: string | null }): FichaBloqueo {
  return {
    tenantId: "rochester",
    empresaSlug: "concept",
    cliente: "Grupo Ejemplo Austral",
    referencia: "EJEMPLO-DOSSIER",
    fechaEntrada: "2026-04-10",
    fechaSalida: "2026-04-14",
    plazos: {
      sena: { fecha: fechas.sena, estado: "pendiente" },
      saldo: { fecha: fechas.saldo, estado: "pendiente" },
      rooming: { fecha: fechas.rooming, estado: "pendiente" },
    },
    estado: "en_revision",
    lineas,
  };
}

describe("plazos", () => {
  it("usa el calendario de Buenos Aires", () => {
    expect(fechaCalendario(new Date("2026-03-02T02:30:00.000Z"))).toBe("2026-03-01");
  });

  it("vencido, próximo, pendiente y sin fecha", () => {
    const hoy = "2026-03-20";
    expect(estadoDePlazo("2026-03-19", hoy, 7)).toBe("vencido");
    expect(estadoDePlazo("2026-03-20", hoy, 7)).toBe("proximo");
    expect(estadoDePlazo("2026-03-27", hoy, 7)).toBe("proximo");
    expect(estadoDePlazo("2026-03-28", hoy, 7)).toBe("pendiente");
    expect(estadoDePlazo(null, hoy, 7)).toBe("sin_fecha");
  });

  it("un plazo vencido solo cambia el aviso, no el grupo", () => {
    const original = ficha({ sena: "2026-03-01", saldo: "2026-04-01", rooming: "2026-03-25" });
    const antes = structuredClone(original);
    const despues = aplicarAlertas(original, new Date("2026-03-20T15:00:00.000Z"));
    expect(original).toEqual(antes);
    expect(despues.estado).toBe("en_revision");
    expect(despues.lineas).toEqual(lineas);
    expect(despues.cliente).toBe(original.cliente);
    expect(despues.plazos.sena.estado).toBe("vencido");
    expect(despues.plazos.saldo.estado).toBe("pendiente");
    expect(despues.plazos.rooming.estado).toBe("proximo");
    expect(JSON.stringify(despues)).not.toMatch(/cancelad/i);
  });
});
