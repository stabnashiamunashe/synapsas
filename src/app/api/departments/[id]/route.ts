import { prisma } from "@/lib/prisma";
import { badRequest, notFound, ok, parseBody, withAuth } from "@/lib/api";
import { departmentSchema } from "@/lib/validators";
import { audit } from "@/lib/notify";
import { assertPlacement } from "@/lib/org";
import { isOrgKind, type OrgKind } from "@/lib/orgTree";

/** Rename, set the head or default assignee, change the level, or move it under another structure. */
export const PATCH = withAuth(async (req, { params, user }) => {
  const d = await prisma.department.findFirst({ where: { id: params.id, orgId: user.orgId } });
  if (!d) throw notFound();
  const body = await parseBody(req, departmentSchema.partial());
  const kind: OrgKind = body.kind || (isOrgKind(d.kind) ? d.kind : "DEPARTMENT");
  const parentId = body.parentId === undefined ? d.parentId : body.parentId || null;
  const name = (body.name ?? d.name).trim();
  if (body.kind !== undefined || body.parentId !== undefined || body.name !== undefined) await assertPlacement(user.orgId, { id: d.id, name, kind, parentId });
  for (const key of ["headUserId", "defaultAssigneeId"] as const) {
    if (body[key] && !(await prisma.user.findFirst({ where: { id: body[key]!, orgId: user.orgId }, select: { id: true } }))) throw badRequest("That person was not found");
  }
  const updated = await prisma.department.update({
    where: { id: d.id },
    data: {
      name, code: body.code === undefined ? undefined : body.code?.trim() || null, kind, parentId,
      headUserId: body.headUserId === undefined ? undefined : body.headUserId || null,
      defaultAssigneeId: body.defaultAssigneeId === undefined ? undefined : body.defaultAssigneeId || null,
    },
    include: { head: { select: { id: true, name: true } }, defaultAssignee: { select: { id: true, name: true } }, _count: { select: { members: true } } },
  });
  await audit(user.orgId, user.id, "department.updated", "Department", d.id, { name, kind, parentId });
  return ok(updated);
}, "ADMIN");

export const DELETE = withAuth(async (_req, { params, user }) => {
  const d = await prisma.department.findFirst({ where: { id: params.id, orgId: user.orgId }, include: { _count: { select: { members: true, children: true } } } });
  if (!d) throw notFound();
  if (d._count.children > 0) throw badRequest("Move or remove the departments and units under it first");
  if (d._count.members > 0) throw badRequest("Move its people elsewhere first");
  await prisma.department.delete({ where: { id: d.id } });
  await audit(user.orgId, user.id, "department.deleted", "Department", d.id, { name: d.name, kind: d.kind });
  return ok({ id: d.id });
}, "ADMIN");
