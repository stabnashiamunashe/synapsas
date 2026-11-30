// Server-side helpers for the organisation tree (divisions → departments → units). Rules live in orgTree.ts.
import { prisma } from "./prisma";
import { ApiError } from "./api";
import { ALLOWED_PARENTS, isOrgKind, orgPaths, placementProblem, withDescendants, type OrgKind } from "./orgTree";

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
