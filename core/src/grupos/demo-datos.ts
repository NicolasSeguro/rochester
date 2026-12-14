import { filasBloqueo } from "./bloqueo-htrbcd.js";
import { EMPRESA_GRUPOS_ACTIVA, RAZON_SOCIAL_GRUPOS_ACTIVA, type Catalogo } from "./catalogo.js";
import { BLOQUEO_4309734, REPARTO_RESERVA_4309860, RESERVA_4309860, leerFixture } from "./fixtures/biogreen/caso.js";
import { PEDIDO_DOSSIER_COMPLETO, TEXTO_CANTIDADES_DOSSIER } from "./ejemplos-dossier.js";
import { convertirAImportarPax, csvImportarPaxAFilas, leerRoomingCliente } from "./importar-pax.js";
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
    biogreen: armarBiogreen(),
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

function armarBiogreen() {
  const leido = leerRoomingCliente(leerFixture("rooming_cliente_anon.csv"));
  const convertido = convertirAImportarPax({
    huespedes: leido.huespedes,
    reparto: REPARTO_RESERVA_4309860,
    anio: 2026,
  });
  const esperado = csvImportarPaxAFilas(leerFixture("rooming_sistema_anon_hoja1.csv"));
  const diferencias = convertido.filas.flatMap((fila, i) => {
    const otra = esperado[i];
    if (!otra) return [`fila ${i + 1}: falta en la hoja 1`];
    const cols = Object.keys(fila) as (keyof typeof fila)[];
    return cols.filter((c) => fila[c] !== otra[c]).map((c) => `fila ${i + 1} ${c}`);
  });
  return {
    etiqueta: "Caso real anonimizado. Los pasajeros son Pasajero NNN, no las personas del rooming original. No es un alta en CQR.",
    bloqueo: BLOQUEO_4309734,
    reserva: RESERVA_4309860,
    cambio: "El bloqueo tenía 12 matrimoniales. En la reserva una pasó a triple (03): quedan 11×01, 15×02, 1×03 y 7×04.",
    plazos: [
      { nombre: "Vencimiento de reserva", fecha: "2026-09-10", estado: "vencido", nota: "Figura en la ficha. Solo aviso: no se cancela nada desde acá." },
      { nombre: "Seña", fecha: null, estado: "sin_fecha", nota: "El monto de la seña es USD 2.057. La fecha límite no está en el material." },
      { nombre: "Saldo", fecha: null, estado: "sin_fecha", nota: "No figura una fecha de saldo." },
      { nombre: "Rooming", fecha: null, estado: "sin_fecha", nota: "No figura una fecha límite de rooming." },
    ],
    revision: convertido.revision,
    alertas: convertido.alertas,
    preguntas: convertido.preguntas.length,
    coincide: diferencias.length === 0 && convertido.filas.length === esperado.length,
    diferencias: diferencias.slice(0, 12),
    muestra: convertido.filas.filter((f) => f.TipoHab).slice(0, 4),
    totales: {
      pasajeros: convertido.filas.filter((f) => f.TipoHab).length,
      separadores: convertido.filas.filter((f) => !f.TipoHab).length,
    },
  };
}

export function serializarDemo(demo: ReturnType<typeof armarDemoGrupos>): string {
  return `window.GRUPOS_DEMO = ${JSON.stringify(demo, null, 2)};\n`;
}
