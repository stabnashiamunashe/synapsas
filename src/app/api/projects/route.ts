import { prisma } from "@/lib/prisma";
import { badRequest, getQuery, ok, parseBody, withAuth } from "@/lib/api";
import { projectSchema } from "@/lib/validators";
import { audit } from "@/lib/notify";
import { clientInfo } from "@/lib/security";
import { projectPlacement, projectSummaries, serializeProject, withDivisions } from "@/lib/projects";

const include = { owner: { select: { id: true, name: true } }, _count: { select: { requests: true } } };

/** List projects with cost summaries. ?status=ACTIVE,ON_HOLD  ?q=search  ?all=1 includes closed/archived  ?fundCentre=  ?divisionId= */
export const GET = withAuth(async (req, { user }) => {
  const q = getQuery(req);
  const status = q.get("status");
  const search = q.get("q");
  const all = q.get("all") === "1";
  const list = await prisma.project.findMany({
    where: {
      orgId: user.orgId,
      ...(status ? { status: { in: status.split(",") } } : all ? {} : { status: { in: ["ACTIVE", "ON_HOLD"] } }),
      ...(q.get("fundCentre") ? { fundCentre: q.get("fundCentre")! } : {}),
      ...(q.get("divisionId") ? { departmentId: q.get("divisionId")! } : {}),
      ...(search ? { OR: [{ name: { contains: search, mode: "insensitive" as const } }, { code: { contains: search, mode: "insensitive" as const } }] } : {}),
    },
    include,
    orderBy: [{ status: "asc" }, { name: "asc" }],
  });
  const summaries = await projectSummaries(list.map((p) => p.id), new Map(list.map((p) => [p.id, p.budgetAmount])));
  return ok((await withDivisions(list)).map((p) => ({ ...serializeProject(p), summary: summaries.get(p.id) })));
});

export const POST = withAuth(async (req, { user }) => {
  const body = await parseBody(req, projectSchema);
  const exists = await prisma.project.findUnique({ where: { orgId_code: { orgId: user.orgId, code: body.code } } });
  if (exists) throw badRequest(`Project code ${body.code} is already in use`);
  const placement = await projectPlacement(user.orgId, body.fundCentre, body.departmentId);
  const p = await prisma.project.create({
    data: {
      orgId: user.orgId, code: body.code, name: body.name, description: body.description, status: body.status || "ACTIVE",
      budgetAmount: body.budgetAmount ?? null, currency: body.currency || "USD", ownerUserId: body.ownerUserId || null, ...placement,
      startsAt: body.startsAt ? new Date(body.startsAt) : null, endsAt: body.endsAt ? new Date(body.endsAt) : null,
    },
    include,
  });
  await audit(user.orgId, user.id, "project.created", "Project", p.id, { code: p.code, budget: body.budgetAmount }, clientInfo(req));
  return ok({ ...serializeProject((await withDivisions([p]))[0]), summary: (await projectSummaries([p.id], new Map([[p.id, p.budgetAmount]]))).get(p.id) }, { status: 201 });
}, "MANAGER");
