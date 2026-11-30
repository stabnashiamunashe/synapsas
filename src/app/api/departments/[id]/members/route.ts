import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, getQuery, notFound, ok, parseBody, withAuth } from "@/lib/api";
import { audit } from "@/lib/notify";
import { descendantIds } from "@/lib/org";

const person = { id: true, name: true, email: true, jobTitle: true, role: true, isActive: true, avatarUrl: true, departmentId: true } as const;

async function node(id: string, orgId: string) {
  const d = await prisma.department.findFirst({ where: { id, orgId }, select: { id: true, name: true, kind: true, headUserId: true } });
  if (!d) throw notFound();
  return d;
}

/** People placed directly in this structure, and (separately) those in the departments and units below it. */
export const GET = withAuth(async (_req, { params, user }) => {
  const d = await node(params.id, user.orgId);
  const below = (await descendantIds(user.orgId, [d.id])).filter((x) => x !== d.id);
  const [members, inherited] = await Promise.all([
    prisma.user.findMany({ where: { orgId: user.orgId, departmentId: d.id }, select: person, orderBy: [{ isActive: "desc" }, { name: "asc" }] }),
    below.length ? prisma.user.findMany({ where: { orgId: user.orgId, departmentId: { in: below } }, select: { ...person, department: { select: { id: true, name: true, kind: true } } }, orderBy: { name: "asc" } }) : [],
  ]);
  return ok({ headUserId: d.headUserId, members, below: inherited });
}, "ADMIN");

/** Place people in this structure. A person sits in one structure at a time, so this moves them from wherever they were. */
export const POST = withAuth(async (req, { params, user }) => {
  const d = await node(params.id, user.orgId);
  const { userIds } = await parseBody(req, z.object({ userIds: z.array(z.string().min(1)).min(1).max(500) }));
  const found = await prisma.user.findMany({ where: { orgId: user.orgId, id: { in: userIds } }, select: { id: true, departmentId: true } });
  if (!found.length) throw badRequest("None of those people were found");
  const moving = found.filter((u) => u.departmentId !== d.id).map((u) => u.id);
  if (moving.length) {
    // someone who headed the structure they are leaving stops heading it
    await prisma.department.updateMany({ where: { orgId: user.orgId, headUserId: { in: moving }, id: { in: found.filter((u) => moving.includes(u.id) && u.departmentId).map((u) => u.departmentId!) } }, data: { headUserId: null } });
    await prisma.user.updateMany({ where: { orgId: user.orgId, id: { in: moving } }, data: { departmentId: d.id } });
  }
  await audit(user.orgId, user.id, "department.members_added", "Department", d.id, { name: d.name, count: moving.length });
  return ok({ added: moving.length });
}, "ADMIN");

/** Take one person out of this structure (`?userId=`). They stay in the organisation, unplaced, until put elsewhere. */
export const DELETE = withAuth(async (req, { params, user }) => {
  const d = await node(params.id, user.orgId);
  const userId = getQuery(req).get("userId") || "";
  const u = await prisma.user.findFirst({ where: { id: userId, orgId: user.orgId, departmentId: d.id }, select: { id: true } });
  if (!u) throw notFound("That person is not in this structure");
  await prisma.user.update({ where: { id: u.id }, data: { departmentId: null } });
  if (d.headUserId === u.id) await prisma.department.update({ where: { id: d.id }, data: { headUserId: null } });
  await audit(user.orgId, user.id, "department.member_removed", "Department", d.id, { name: d.name, userId: u.id });
  return ok({ removed: u.id });
}, "ADMIN");
