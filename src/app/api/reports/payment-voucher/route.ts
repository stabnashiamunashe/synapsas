import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, forbidden, getQuery, notFound, ok, parseBody, withAuth } from "@/lib/api";
import { audit } from "@/lib/notify";
import { fileResponse } from "@/lib/uploads";
import { canSeeVouchers, projectCodes, voucherRows, voucherWorkbook, type VoucherStage } from "@/lib/paymentVoucher";

const text = (v: string | null, max = 120) => (v || "").trim().slice(0, max);

/**
 * Payment voucher for Finance: the advances to be paid for a project or programme.
 *   ?projectId=  ?stage=ready|paid|all  ?from=&to= (YYYY-MM-DD, on the date submitted)
 *   ?format=xlsx  downloads the voucher in the Agency's layout; `ids` (comma separated) limits it to the ticked rows, and
 *                 title, parking, paymentRun, drGl, drProject, bank, crGl, crProject fill the header and the codes.
 * Finance staff and managers and above.
 */
export const GET = withAuth(async (req, { user }) => {
  if (!(await canSeeVouchers(user))) throw forbidden("Payment vouchers are for Finance");
  const q = getQuery(req);
  const projectId = q.get("projectId") || null;
  const stage = (["ready", "paid", "all"].includes(q.get("stage") || "") ? q.get("stage") : "ready") as VoucherStage;
  const day = (v: string | null, end = false) => { if (!v) return null; const d = new Date(`${v}T${end ? "23:59:59.999" : "00:00:00"}`); return isNaN(d.getTime()) ? null : d; };
  const ids = (q.get("ids") || "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 500);
  const rows = await voucherRows(user.orgId, { projectId, stage, from: day(q.get("from")), to: day(q.get("to"), true), ids: ids.length ? ids : undefined });
  const codes = projectId ? await projectCodes(user.orgId, projectId) : {};
  if (q.get("format") === "xlsx") {
    if (!rows.length) throw badRequest("There is nothing to put on the voucher");
    const org = await prisma.organization.findUnique({ where: { id: user.orgId }, select: { name: true } });
    const header = { title: text(q.get("title"), 200), parking: text(q.get("parking"), 60), paymentRun: text(q.get("paymentRun"), 60), drGl: text(q.get("drGl"), 40) || codes.drGl, drProject: text(q.get("drProject"), 40) || codes.drProject, bank: text(q.get("bank")) || codes.bank, crGl: text(q.get("crGl"), 40) || codes.crGl, crProject: text(q.get("crProject"), 40) || codes.crProject };
    const bytes = await voucherWorkbook(org?.name || "", header, rows);
    await audit(user.orgId, user.id, "voucher.exported", "Organization", user.orgId, { projectId, lines: rows.length, total: rows.reduce((s, r) => s + r.amount, 0) });
    return fileResponse(bytes, `payment-voucher-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }
  return ok({ rows, codes, total: rows.reduce((s, r) => s + r.amount, 0) });
});

const codesSchema = z.object({
  projectId: z.string().min(1),
  codes: z.object({ drGl: z.string().max(40).optional(), drProject: z.string().max(40).optional(), bank: z.string().max(120).optional(), crGl: z.string().max(40).optional(), crProject: z.string().max(40).optional() }),
});

/** Keep the posting codes on the project, so the next voucher for it is filled in already. */
export const POST = withAuth(async (req, { user }) => {
  if (!(await canSeeVouchers(user))) throw forbidden("Payment vouchers are for Finance");
  const { projectId, codes } = await parseBody(req, codesSchema);
  const p = await prisma.project.findFirst({ where: { id: projectId, orgId: user.orgId }, select: { id: true, code: true } });
  if (!p) throw notFound("Project not found");
  const clean = Object.fromEntries(Object.entries(codes).map(([k, v]) => [k, (v || "").trim()]).filter(([, v]) => v));
  await prisma.project.update({ where: { id: p.id }, data: { financeCodes: JSON.stringify(clean) } });
  await audit(user.orgId, user.id, "project.finance_codes", "Project", p.id, { code: p.code });
  return ok(clean);
});
