import { prisma } from "@/lib/prisma";
import { ok, parseBody, withAuth } from "@/lib/api";
import { departmentSchema } from "@/lib/validators";
import { audit } from "@/lib/notify";
import { assertPlacement, orgTreeList } from "@/lib/org";

/**
 * The organisation structure as a flat list sorted by path: divisions, departments and units (`kind`, `parentId`),
 * each with its full `path` ("Division › Department › Unit"), head, own and total head-count and a `problem` when it
 * is not validly placed. Pickers across the app use the same list.
 */
export const GET = withAuth(async (_req, { user }) => ok(await orgTreeList(user.orgId)));

/** Add a division (no parent), a department (under a division) or a unit (under a division or a department). */
export const POST = withAuth(async (req, { user }) => {
  const body = await parseBody(req, departmentSchema);
  const kind = body.kind || (body.parentId ? "DEPARTMENT" : "DIVISION");
  const name = body.name.trim();
  await assertPlacement(user.orgId, { name, kind, parentId: body.parentId || null });
  if (body.headUserId && !(await prisma.user.findFirst({ where: { id: body.headUserId, orgId: user.orgId }, select: { id: true } }))) body.headUserId = null;
  const d = await prisma.department.create({
    data: { orgId: user.orgId, name, code: body.code?.trim() || null, kind, parentId: body.parentId || null, headUserId: body.headUserId || null },
    include: { head: { select: { id: true, name: true } }, _count: { select: { members: true } } },
  });
  await audit(user.orgId, user.id, "department.created", "Department", d.id, { name: d.name, kind, parentId: d.parentId });
  return ok(d, { status: 201 });
}, "ADMIN");
