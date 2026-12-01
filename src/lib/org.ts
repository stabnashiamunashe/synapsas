// Server-side helpers for the organisation tree (divisions → departments → units). Rules live in orgTree.ts.
import { prisma } from "./prisma";
import { ApiError } from "./api";
import { ALLOWED_PARENTS, isOrgKind, orgPaths, placementProblem, withDescendants, type OrgKind } from "./orgTree";
import { ROLE_RANK } from "./roles";
import type { Role } from "./types";

export async function orgNodes(orgId: string) {
  return prisma.department.findMany({ where: { orgId }, select: { id: true, name: true, kind: true, parentId: true, headUserId: true } });
}

/** The given structures and everything under them. */
export async function descendantIds(orgId: string, ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  return withDescendants(await orgNodes(orgId), ids);
}

/**
 * Head responsible for a structure: its own head, or the nearest head above it (a unit without a head answers to its
 * department's or division's head). `skipUserId` passes over that person, so a head's own request goes one level up;
 * when nobody else is found above, the structure's own head is returned.
 */
export async function headFor(orgId: string, departmentId: string | null | undefined, skipUserId?: string | null): Promise<string | null> {
  if (!departmentId) return null;
  const nodes = await orgNodes(orgId);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  let own: string | null = null;
  for (let cur = byId.get(departmentId); cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    seen.add(cur.id);
    if (cur.headUserId) {
      if (!own) own = cur.headUserId;
      if (cur.headUserId !== skipUserId) return cur.headUserId;
    }
  }
  return own;
}

/**
 * Validate where a structure is being placed. Checks the parent exists in the organisation, the level pairing is
 * allowed, the move creates no loop, existing children stay valid under the new level, and no sibling has the name.
 */
export async function assertPlacement(orgId: string, input: { id?: string; name: string; kind: OrgKind; parentId: string | null }) {
  const nodes = await orgNodes(orgId);
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const parent = input.parentId ? byId.get(input.parentId) : null;
  if (input.parentId && !parent) throw new ApiError(400, "The parent structure was not found");
  if (parent && !isOrgKind(parent.kind)) throw new ApiError(400, "The parent structure has no valid level");
  const problem = placementProblem(input.kind, parent ? (parent.kind as OrgKind) : null);
  if (problem) throw new ApiError(400, problem);
  if (input.id) {
    if (input.parentId === input.id) throw new ApiError(400, "A structure cannot be placed under itself");
    if (input.parentId && withDescendants(nodes, [input.id]).includes(input.parentId)) throw new ApiError(400, "A structure cannot be moved under one of its own sub-structures");
    const children = nodes.filter((n) => n.parentId === input.id);
    const bad = children.find((c) => !isOrgKind(c.kind) || !ALLOWED_PARENTS[c.kind as OrgKind].includes(input.kind));
    if (bad) throw new ApiError(400, `"${bad.name}" sits under this structure and cannot stay there if it becomes a ${input.kind.toLowerCase()}. Move it first.`);
  }
  const clash = nodes.find((n) => n.id !== input.id && (n.parentId || null) === (input.parentId || null) && n.name.trim().toLowerCase() === input.name.trim().toLowerCase());
  if (clash) throw new ApiError(400, parent ? `"${parent.name}" already has a structure called "${input.name}"` : `A division called "${input.name}" already exists`);
}

/** Flat list with paths, own and total head-counts, and whether each node is validly placed. Sorted by path. */
export async function orgTreeList(orgId: string) {
  const list = await prisma.department.findMany({
    where: { orgId },
    include: { head: { select: { id: true, name: true } }, defaultAssignee: { select: { id: true, name: true } }, _count: { select: { members: true } } },
  });
  const paths = orgPaths(list);
  const byId = new Map(list.map((n) => [n.id, n]));
  return list
    .map((n) => {
      const below = withDescendants(list, [n.id]);
      const parent = n.parentId ? byId.get(n.parentId) : null;
      const kind = isOrgKind(n.kind) ? n.kind : "DEPARTMENT";
      return {
        ...n, kind, path: paths.get(n.id) || n.name,
        childCount: list.filter((c) => c.parentId === n.id).length,
        totalMembers: below.reduce((sum, id) => sum + (byId.get(id)?._count.members || 0), 0),
        // null when correctly placed; otherwise what is wrong (for example a department left outside any division)
        problem: placementProblem(kind, parent && isOrgKind(parent.kind) ? parent.kind : null),
      };
    })
    .sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Who holds a level of the requester's reporting line: Officer -> Supervisor -> Manager -> Director.
 * The line is read from the requester's line managers first, then from their place in the structure: their own unit,
 * department or division and everything above it, nearest first. At each structure the head counts if they hold the
 * level, otherwise the people placed there who do.
 *   exact (default)  only that level: an empty list when nobody holds it, or when the requester is already at or
 *                    above it (a supervisor's request does not go to a supervisor), so the step is skipped.
 *   orAbove          that level or, when nobody holds it, the nearest level above (no supervisor -> the manager).
 * Only people ranked above the requester count; administrators and owners are system roles, not part of the line.
 */
export async function lineApprovers(orgId: string, requesterId: string, role: Role, orAbove = false): Promise<string[]> {
  const people = await prisma.user.findMany({ where: { orgId, isActive: true }, select: { id: true, role: true, departmentId: true, managerId: true } });
  const byId = new Map(people.map((p) => [p.id, p]));
  const me = byId.get(requesterId);
  if (!me) return [];
  const rank = (r: string) => ROLE_RANK[r as Role] ?? 0;
  const mine = rank(me.role);
  const want = ROLE_RANK[role];
  if (!orAbove && mine >= want) return [];
  const fits = (p: { id: string; role: string }) => p.id !== requesterId && rank(p.role) > mine && rank(p.role) < ROLE_RANK.ADMIN && (orAbove ? rank(p.role) >= want : rank(p.role) === want);
  /** the nearest level present among the candidates (for orAbove: supervisors before managers before directors) */
  const nearest = (list: { id: string; role: string }[]) => { const low = Math.min(...list.map((p) => rank(p.role))); return list.filter((p) => rank(p.role) === low).map((p) => p.id); };

  // 1. line managers, nearest first
  const seen = new Set<string>([requesterId]);
  for (let cur = me.managerId ? byId.get(me.managerId) : undefined; cur && !seen.has(cur.id); cur = cur.managerId ? byId.get(cur.managerId) : undefined) {
    seen.add(cur.id);
    if (fits(cur)) return [cur.id];
  }
  // 2. the structure they sit in, then each structure above it
  const nodes = await orgNodes(orgId);
  const node = new Map(nodes.map((n) => [n.id, n]));
  const visited = new Set<string>();
  for (let cur = me.departmentId ? node.get(me.departmentId) : undefined; cur && !visited.has(cur.id); cur = cur.parentId ? node.get(cur.parentId) : undefined) {
    visited.add(cur.id);
    const head = cur.headUserId ? byId.get(cur.headUserId) : undefined;
    const here = people.filter((p) => p.departmentId === cur!.id && fits(p));
    const candidates = head && fits(head) ? [head, ...here.filter((p) => p.id !== head.id)] : here;
    if (!candidates.length) continue;
    const ids = nearest(candidates);
    // the head speaks for the structure when they are at that level
    return head && ids.includes(head.id) ? [head.id] : ids;
  }
  return [];
}
