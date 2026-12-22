import ExcelJS from "exceljs";

/** Lee la hoja Consolidado (o la primera) y devuelve headers + filas crudas. */
export async function leerHojaProveedores(ruta: string): Promise<{ headers: unknown[]; filas: unknown[][] }> {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(ruta);
  const hoja = wb.getWorksheet("Consolidado") ?? wb.worksheets[0];
  if (!hoja) throw new Error(`El archivo ${ruta} no tiene hojas`);

  const rows: unknown[][] = [];
  hoja.eachRow({ includeEmpty: false }, (row) => {
    const valores: unknown[] = [];
    row.eachCell({ includeEmpty: true }, (cell, col) => {
      valores[col - 1] = cell.value instanceof Date ? cell.value.toISOString() : (cell.text || cell.value);
    });
    rows.push(valores);
  });
  if (rows.length === 0) throw new Error("La hoja de proveedores está vacía");
  const [headers, ...filas] = rows;
  return { headers: headers ?? [], filas };
}
