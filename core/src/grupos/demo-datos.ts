import { filasBloqueo } from "./bloqueo-htrbcd.js";
import { EMPRESA_GRUPOS_ACTIVA, RAZON_SOCIAL_GRUPOS_ACTIVA, type Catalogo } from "./catalogo.js";
import { PEDIDO_DOSSIER_COMPLETO, TEXTO_CANTIDADES_DOSSIER } from "./ejemplos-dossier.js";
import { interpretarCantidades } from "./interpretar-solicitud.js";
import { mapearLineas } from "./mapear-tipos.js";

/** La demo pública solo incluye el hotel activo. El resto de los catálogos no se presenta. */
export function armarDemoGrupos(catalogos: Catalogo[]) {
  const lineas = interpretarCantidades(TEXTO_CANTIDADES_DOSSIER);
  const hoteles = catalogos.filter((c) => c.empresaSlug === EMPRESA_GRUPOS_ACTIVA);
  return {
    alcance: EMPRESA_GRUPOS_ACTIVA,
    razonSocial: RAZON_SOCIAL_GRUPOS_ACTIVA,
    pedido: TEXTO_CANTIDADES_DOSSIER,
    pedidoCompleto: PEDIDO_DOSSIER_COMPLETO,
    notaPasajeros: "Grupo y pasajeros de ejemplo (apellido Ejemplo, documento EJ-00xx). El caso real de Biogreen todavía no está.",
    fechas: {
      entrada: "2026-04-10",
      salida: "2026-04-14",
      sena: "2026-03-01",
      saldo: "2026-04-01",
      rooming: "2026-03-25",
      hoy: "2026-03-20",
    },
    hoteles: hoteles.map((catalogo) => {
      const mapeo = mapearLineas(lineas, catalogo);
      const bloqueo = filasBloqueo(
        { fechaEntrada: "2026-04-10", fechaSalida: "2026-04-14", cliente: "Grupo Ejemplo Austral" },
        lineas,
        mapeo,
        catalogo,
      );
      return {
        slug: catalogo.empresaSlug,
        hotel: catalogo.hotel,
        base: catalogo.base,
        codigoHotel: catalogo.codigoHotel,
        codigoHotelConfirmado: catalogo.codigoHotelConfirmado,
        notaHotel: catalogo.notaHotel,
        tarifaFree: catalogo.tarifaFree,
        notaTarifaFree: catalogo.notaTarifaFree,
        tipos: catalogo.tiposHabitacion,
        categorias: catalogo.categorias,
        tarifas: catalogo.tarifas,
        mapeo: mapeo.map((m) => ({
          tipo: m.tipo,
          estado: m.estado,
          tiphab: m.elegido?.tiphab ?? null,
          descripcion: m.elegido?.descripcion ?? null,
          canpax: m.elegido?.canpax ?? null,
          limpax: m.elegido?.limpax ?? null,
          pregunta: m.estado === "unico" ? null : m.pregunta.pregunta,
          candidatos: m.candidatos.map((t) => ({
            tiphab: t.tiphab,
            descripcion: t.descripcion,
            canpax: t.canpax,
            limpax: t.limpax,
            cama1p: t.cama1p,
            cama2p: t.cama2p,
          })),
        })),
        bloqueo,
      };
    }),
  };
}

export function serializarDemo(demo: ReturnType<typeof armarDemoGrupos>): string {
  return `window.GRUPOS_DEMO = ${JSON.stringify(demo, null, 2)};\n`;
}
