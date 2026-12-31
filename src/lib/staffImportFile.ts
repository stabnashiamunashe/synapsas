// Server side of the staff list import: turns an uploaded .xlsx or .csv into rows, and writes the blank template.
import ExcelJS from "exceljs";
import { badRequest } from "./api";
import { ROLE_LABELS } from "./roles";
import { IMPORT_ROLES, readStaffSheet, type SheetReading } from "./staffImport";

export const MAX_IMPORT_FILE = 2 * 1024 * 1024;
const MAX_ROWS = 6000;
const MAX_COLS = 40;

function csvMatrix(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", quoted = false;
  const sep = (text.split(/\r?\n/, 1)[0].match(/;/g) || []).length > (text.split(/\r?\n/, 1)[0].match(/,/g) || []).length ? ";" : ",";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; } else cell += c; continue; }
    if (c === '"') quoted = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); rows.push(row); row = []; cell = ""; if (rows.length > MAX_ROWS) break; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** The staff list in an uploaded file: the first sheet that has the template's heading row. */
export async function readStaffFile(buf: Buffer, filename: string): Promise<SheetReading & { sheet: string }> {
  if (buf.length > MAX_IMPORT_FILE) throw badRequest("The file is larger than 2 MB. A staff list is much smaller: remove pictures or extra sheets.");
  const isZip = buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b;
  if (!isZip) {
    if (buf.length > 8 && buf[0] === 0xd0 && buf[1] === 0xcf) throw badRequest("This is an old Excel file (.xls). Open it and save it as Excel Workbook (.xlsx), then try again.");
    if (!/\.(csv|txt)$/i.test(filename)) throw badRequest("Upload an Excel workbook (.xlsx) or a CSV file.");
    const reading = readStaffSheet(csvMatrix(buf.toString("utf8").replace(/^\ufeff/, "")));
    if (!reading) throw badRequest("No heading row was found. The file needs columns such as First name, Surname and Email address.");
    return { ...reading, sheet: filename };
  }
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as unknown as ArrayBuffer); } catch { throw badRequest("The file could not be read as an Excel workbook."); }
  for (const ws of wb.worksheets) {
    const matrix: string[][] = [];
    const last = Math.min(ws.rowCount, MAX_ROWS);
    for (let r = 1; r <= last; r++) {
      const row = ws.getRow(r);
      const cells: string[] = [];
      const width = Math.min(row.cellCount, MAX_COLS);
      for (let c = 1; c <= width; c++) { let t = ""; try { t = row.getCell(c).text ?? ""; } catch { t = ""; } cells.push(String(t)); }
      matrix.push(cells);
    }
    const reading = readStaffSheet(matrix);
    if (reading) return { ...reading, sheet: ws.name };
  }
  throw badRequest("No staff list was found in this workbook. It needs a heading row with columns such as First name, Surname and Email address.");
}

/** A blank list with the columns the import reads and a drop-down of the roles a file may give. */
export async function staffTemplate(orgName: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("Staff List");
  const roles = IMPORT_ROLES.map((r) => ROLE_LABELS[r]);
  ws.addRow([`${orgName}: staff list`]).font = { bold: true, size: 14 };
  ws.addRow(["One person per row, starting at row 5. The email address is the person's sign-in, so every person needs their own."]);
  ws.addRow([`Role: ${roles.join(", ")}. Manager / Supervisor: the name of the person who first approves their leave, as written in this list.`]);
  const head = ws.addRow(["No.", "First name", "Surname", "Email address", "Role", "Title / Designation", "Department", "Manager / Supervisor", "District", "Province"]);
  head.font = { bold: true, color: { argb: "FFFFFFFF" } };
  head.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1414D2" } }; });
  [6, 18, 18, 32, 22, 26, 26, 26, 18, 20].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  for (let r = 5; r <= 304; r++) {
    ws.getCell(r, 1).value = r - 4;
    ws.getCell(r, 5).dataValidation = { type: "list", allowBlank: true, formulae: [`"${roles.join(",")}"`], showErrorMessage: true, errorTitle: "Role", error: `Choose one of: ${roles.join(", ")}` };
  }
  ws.views = [{ state: "frozen", ySplit: 4 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}
