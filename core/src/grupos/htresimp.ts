/**
 * Vista de documentación. HTRESIMP en rochecon está vacía: no es el archivo que se importa.
 * El archivo de carga es el de 11 columnas (Importar Pax a Reserva).
 */
export const MAPEO_HTRESIMP = [
  { origen: "Huésped", importarPax: "Apellido + Nombre", htresimp: "APELLIDO, NOMBRE", nota: "El corte es manual." },
  { origen: "(lo pone el hotel)", importarPax: "Tipdoc", htresimp: "—", nota: "En el caso es DN. El esqueleto de hoja 2 usa PA." },
  { origen: "DNI", importarPax: "Documento", htresimp: "—", nota: "Vacío en el caso. No se inventa." },
  { origen: "Noches que usa + año del bloqueo", importarPax: "FechaIngreso", htresimp: "FCHING", nota: "24/10 sin año." },
  { origen: "Noches", importarPax: "FechaSalida", htresimp: "FCHSAL", nota: "Ingreso más las noches." },
  { origen: "Tipo hab.", importarPax: "TipoHab", htresimp: "TIPHAB", nota: "Doble no elige 01, 02 ni 04." },
  { origen: "Habitación", importarPax: "fila en blanco", htresimp: "HABASIG", nota: "La importación no trae número de habitación." },
  { origen: "Restricción alimentaria", importarPax: "—", htresimp: "GLOSA?", nota: "No entra en el archivo. Queda como alerta." },
  { origen: "Celular", importarPax: "—", htresimp: "TELEFONO", nota: "Vacío en el caso." },
  { origen: "(reserva)", importarPax: "—", htresimp: "CODTAR", nota: "ZZCS2 en la ficha, no en el rooming." },
] as const;
