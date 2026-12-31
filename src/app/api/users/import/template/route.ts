import { prisma } from "@/lib/prisma";
import { withAuth } from "@/lib/api";
import { staffTemplate } from "@/lib/staffImportFile";

export const runtime = "nodejs";

/** A blank staff list with the columns the import reads. */
export const GET = withAuth(async (_req, { user }) => {
  const org = await prisma.organization.findUnique({ where: { id: user.orgId }, select: { name: true } });
  const body = await staffTemplate(org?.name || "Organisation");
  return new Response(new Uint8Array(body), { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": 'attachment; filename="staff-list-template.xlsx"', "cache-control": "no-store" } });
}, "ADMIN");
