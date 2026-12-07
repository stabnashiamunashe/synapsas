// Payment voucher for Finance: the batch of advances to be paid for a project or programme, in the layout of the
// Agency's "Advance forms voucher" sheet (payee, amount, programme details, SAP appropriation codes, total and the
// compiled / passed / certified / authorised signature blocks). A report over approved advance requests: nothing is
// stored except the posting codes Finance chooses to keep per project.
import ExcelJS from "exceljs";
import { prisma } from "./prisma";
import { parseJson } from "./json";
import { hasRole } from "./roles";
import type { SessionUser } from "./types";

/** SAP posting codes printed on every line of a voucher; saved per project so Finance types them once. */
export interface VoucherCodes { drGl?: string; drProject?: string; bank?: string; crGl?: string; crProject?: string }
export interface VoucherHeader extends VoucherCodes { title?: string; parking?: string; paymentRun?: string }
export type VoucherStage = "ready" | "paid" | "all";

export interface VoucherRow {
  id: string; referenceNo: string; payee: string; vendorNo: string; amount: number; currency: string; programDetails: string;
  stage: "ready" | "paid"; stageLabel: string; project: { id: string; code: string; name: string } | null; submittedAt: Date | null; completedAt: Date | null;
}

/**
 * Finance staff, and managers and above. Finance is the structure coded FIN (the same code the workflows use for the
 * Finance steps) with every department and unit under it; where no code is used, someone placed directly in a
 * structure named Finance or Accounts. A division that merely has "Finance" in its name does not make ICT or HR Finance.
 */
export async function canSeeVouchers(user: SessionUser): Promise<boolean> {
  if (hasRole(user, "MANAGER")) return true;
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { departmentId: true } });
  if (!me?.departmentId) return false;
  const nodes = await prisma.department.findMany({ where: { orgId: user.orgId }, select: { id: true, name: true, code: true, parentId: true } });
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const own = byId.get(me.departmentId);
  const seen = new Set<string>();
  for (let cur = own; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id);
    if ((cur.code || "").trim().toUpperCase() === "FIN") return true;
  }
  return !!own && /^(finance|accounts)/i.test(own.name.trim());
}

const dm = (d: Date) => `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}`;
const dmy = (d: Date) => `${dm(d)}/${String(d.getFullYear()).slice(-2)}`;

/** "MICS supervision 20/11-20/12/25": the purpose (or destination) with the travel period, as Finance writes it. */
function programDetails(data: Record<string, unknown>, title: string) {
  const period = Array.isArray(data.period) ? (data.period as string[]) : Array.isArray(data.dates) ? (data.dates as string[]) : null;
  const a = period?.[0] ? new Date(period[0]) : null;
  const b = period?.[1] ? new Date(period[1]) : null;
  const when = a && !isNaN(a.getTime()) ? (b && !isNaN(b.getTime()) ? `${dm(a)}-${dmy(b)}` : dmy(a)) : "";
  const what = String(data.purpose || data.destination || title || "").replace(/\s+/g, " ").trim().slice(0, 60);
  return [what, when].filter(Boolean).join(" ");
}

/**
 * Advance requests for a voucher. An advance workflow is one whose settings say `advances: "open"` (the T&S advance).
 *   ready  approved by everyone except the last step, which is Finance's disbursement: these are waiting to be paid
 *   paid   fully approved (disbursed; the advance is open on the officer's account)
 */
export async function voucherRows(orgId: string, f: { projectId?: string | null; stage?: VoucherStage; from?: Date | null; to?: Date | null; ids?: string[] }): Promise<VoucherRow[]> {
  const templates = (await prisma.workflowTemplate.findMany({ where: { orgId }, select: { id: true, settings: true } })).filter((t) => parseJson<{ advances?: string }>(t.settings, {}).advances === "open").map((t) => t.id);
  if (!templates.length) return [];
  const stage = f.stage || "ready";
  const requests = await prisma.request.findMany({
    where: {
      orgId, templateId: { in: templates }, status: stage === "paid" ? "APPROVED" : stage === "ready" ? "PENDING" : { in: ["PENDING", "APPROVED"] },
      ...(f.projectId ? { projectId: f.projectId } : {}),
      ...(f.ids?.length ? { id: { in: f.ids } } : {}),
      ...(f.from || f.to ? { submittedAt: { ...(f.from ? { gte: f.from } : {}), ...(f.to ? { lte: f.to } : {}) } } : {}),
    },
    include: { requester: { select: { id: true, name: true } }, project: { select: { id: true, code: true, name: true } } },
    orderBy: [{ submittedAt: "asc" }, { createdAt: "asc" }], take: 2000,
  });
  const ready = (r: { status: string; currentLevel: number; activeLevels: string }) => {
    const active = parseJson<number[]>(r.activeLevels, []);
    return r.status === "PENDING" && active.length > 0 && r.currentLevel === Math.max(...active);
  };
  const kept = requests.filter((r) => r.status === "APPROVED" || ready(r));
  // vendor numbers are given on claim forms: use the officer's most recent one
  const vendors = new Map<string, string>();
  const officers = Array.from(new Set(kept.map((r) => r.requesterId)));
  if (officers.length) {
    const past = await prisma.request.findMany({ where: { orgId, requesterId: { in: officers }, data: { contains: '"vendorNumber"' } }, select: { requesterId: true, data: true }, orderBy: { createdAt: "desc" }, take: 3000 });
    for (const p of past) { const v = String(parseJson<Record<string, unknown>>(p.data, {}).vendorNumber || "").trim(); if (v && !vendors.has(p.requesterId)) vendors.set(p.requesterId, v); }
  }
  return kept.map((r) => {
    const data = parseJson<Record<string, unknown>>(r.data, {});
    const paid = r.status === "APPROVED";
    return {
      id: r.id, referenceNo: r.referenceNo, payee: r.requester.name, vendorNo: String(data.vendorNumber || vendors.get(r.requesterId) || ""), amount: r.costAmount ? Number(r.costAmount) : 0, currency: "USD",
      programDetails: programDetails(data, r.title), stage: paid ? "paid" : "ready", stageLabel: paid ? "Disbursed" : "Awaiting disbursement", project: r.project, submittedAt: r.submittedAt, completedAt: r.completedAt,
    };
  });
}

/** The posting codes kept on a project (JSON in Project.financeCodes). */
export async function projectCodes(orgId: string, projectId: string): Promise<VoucherCodes> {
  const p = await prisma.project.findFirst({ where: { id: projectId, orgId }, select: { financeCodes: true } });
  return parseJson<VoucherCodes>(p?.financeCodes || "{}", {});
}

const thin = { style: "thin" as const, color: { argb: "FF000000" } };
const box = { top: thin, left: thin, bottom: thin, right: thin };

/** The voucher as an Excel workbook, laid out as on the Agency's sheet (same columns and cells). */
export async function voucherWorkbook(orgName: string, h: VoucherHeader, rows: VoucherRow[]): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = orgName; wb.created = new Date();
  const ws = wb.addWorksheet("Payment voucher", { pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 } });
  [6, 14, 30, 13, 30, 2, 15, 15, 2, 26, 17, 15, 2, 28, 18].forEach((w, i) => { ws.getColumn(i + 1).width = w; });
  const put = (addr: string, value: string | number, bold = false) => { const c = ws.getCell(addr); c.value = value; if (bold) c.font = { bold: true }; return c; };
  ws.mergeCells("A2:E2"); put("A2", "PAYMENT VOUCHER", true).font = { bold: true, size: 14 };
  ws.mergeCells("A3:E3"); put("A3", orgName.toUpperCase(), true);
  ws.mergeCells("A4:E4"); put("A4", (h.title || "").toUpperCase(), true);
  ws.mergeCells("A5:E5");
  put("G3", "SAP PARKING REFERENCES:", true);
  ws.mergeCells("K3:N3");
  ws.mergeCells("K4:N4"); put("K4", `b)Payment Run${h.paymentRun ? `  ${h.paymentRun}` : ""}`);
  ws.mergeCells("K5:N5"); put("K5", `a)Parking${h.parking ? `  ${h.parking}` : ""}`);

  ws.mergeCells("A6:A7"); ws.mergeCells("C6:C7"); ws.mergeCells("E6:E7"); ws.mergeCells("G6:M6");
  put("A6", "No. "); put("B7", "Vendor No"); put("C6", "Payee"); put("D7", "Amount"); put("E6", "Program Details"); put("G6", "Appropriation  Code");
  put("G7", "Dr G/L"); put("H7", "Dr Project"); put("J7", "Name of Bank/Cash Account"); put("K7", "Cr Bank/Cash GL"); put("L7", "Cr Project"); put("N7", "BANK TRANSFER REFERENCE"); put("O7", "Advance ref");
  for (const r of [6, 7]) for (let c = 1; c <= 15; c++) { const cell = ws.getRow(r).getCell(c); cell.font = { bold: true }; cell.alignment = { vertical: "middle", horizontal: c === 4 ? "right" : "left", wrapText: true }; if (![6, 9, 13].includes(c)) cell.border = box; }
  ws.getRow(7).height = 30;

  const first = 8;
  rows.forEach((r, i) => {
    const row = ws.getRow(first + i);
    row.getCell(1).value = i + 1; row.getCell(2).value = r.vendorNo || null; row.getCell(3).value = r.payee; row.getCell(4).value = r.amount; row.getCell(5).value = r.programDetails;
    row.getCell(7).value = h.drGl || null; row.getCell(8).value = h.drProject || null; row.getCell(10).value = h.bank || null; row.getCell(11).value = h.crGl || null; row.getCell(12).value = h.crProject || null; row.getCell(15).value = r.referenceNo;
    row.getCell(4).numFmt = "#,##0.00";
    for (let c = 1; c <= 15; c++) if (![6, 9, 13].includes(c)) row.getCell(c).border = box;
  });
  const last = first + Math.max(rows.length, 1) - 1;
  const total = last + 1;
  ws.mergeCells(`A${total}:C${total}`);
  put(`A${total}`, "TOTAL", true);
  const sum = ws.getCell(`D${total}`);
  sum.value = { formula: `SUM(D${first}:D${last})`, result: rows.reduce((s, r) => s + r.amount, 0) };
  sum.numFmt = "#,##0.00"; sum.font = { bold: true };
  for (const c of [1, 4]) ws.getRow(total).getCell(c).border = box;

  // signature blocks, spaced as on the paper voucher; the two authorisation levels depend on the amount
  const sign = (row: number, label: string, note?: string) => { put(`A${row}`, label); put(`J${row}`, "Date…......................................."); if (note) put(`A${row + 1}`, note); };
  sign(total + 4, "Compiled By……….....…………………...…......");
  sign(total + 8, "Passed for Payment By……………………………............");
  sign(total + 12, "Certified Correct/Authorised By……………………..……..........", "<5000");
  sign(total + 17, "Authorised By………………………….…...……....");
  put(`A${total + 21}`, ">5000");
  ws.views = [{ state: "frozen", ySplit: 7 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}
