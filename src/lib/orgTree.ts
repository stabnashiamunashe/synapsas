// Organisation structure (client-safe): divisions at the top, then departments and units.
// A division may hold departments, units, or both; a department may hold units; a unit holds nothing.
// Every department and unit must sit inside a division (a unit either directly or through a department).
// All three levels are rows of the Department table (`kind`, `parentId`), so people, cases, categories, assets and
// approval levels keep pointing at one kind of record.

export const ORG_KINDS = ["DIVISION", "DEPARTMENT", "UNIT"] as const;
export type OrgKind = (typeof ORG_KINDS)[number];
export const ORG_KIND_LABELS: Record<OrgKind, string> = { DIVISION: "Division", DEPARTMENT: "Department", UNIT: "Unit" };
export const ORG_KIND_COLORS: Record<OrgKind, string> = { DIVISION: "blue", DEPARTMENT: "geekblue", UNIT: "default" };

/** Which kinds of parent each level may have (null = top level). */
export const ALLOWED_PARENTS: Record<OrgKind, (OrgKind | null)[]> = { DIVISION: [null], DEPARTMENT: ["DIVISION"], UNIT: ["DIVISION", "DEPARTMENT"] };
/** Which levels may be created directly under each kind. */
export const ALLOWED_CHILDREN: Record<OrgKind, OrgKind[]> = { DIVISION: ["DEPARTMENT", "UNIT"], DEPARTMENT: ["UNIT"], UNIT: [] };

export const isOrgKind = (v: unknown): v is OrgKind => (ORG_KINDS as readonly string[]).includes(String(v));

/** Why a node of `kind` cannot sit under `parentKind` (null = no parent); null when the placement is valid. */
export function placementProblem(kind: OrgKind, parentKind: OrgKind | null): string | null {
  if (ALLOWED_PARENTS[kind].includes(parentKind)) return null;
  if (kind === "DIVISION") return "A division is the top level and cannot sit under another structure";
  if (kind === "DEPARTMENT") return parentKind ? "A department can only sit directly under a division" : "A department must belong to a division";
  return parentKind ? "A unit can only sit under a division or a department" : "A unit must belong to a division or to a department";
}

export interface OrgNodeLike { id: string; name: string; kind: string; parentId: string | null }

/** "Division › Department › Unit" for every node (cycle-safe). */
export function orgPaths<T extends OrgNodeLike>(nodes: T[]): Map<string, string> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, string>();
  for (const n of nodes) {
    const parts: string[] = [];
    const seen = new Set<string>();
    for (let cur: T | undefined = n; cur && !seen.has(cur.id); cur = cur.parentId ? byId.get(cur.parentId) : undefined) { parts.unshift(cur.name); seen.add(cur.id); }
    out.set(n.id, parts.join(" › "));
  }
  return out;
}

/** The node and everything below it. */
export function withDescendants<T extends OrgNodeLike>(nodes: T[], ids: string[]): string[] {
  const kids = new Map<string, string[]>();
  for (const n of nodes) if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) || []), n.id]);
  const out = new Set<string>();
  const stack = [...ids];
  while (stack.length) { const id = stack.pop()!; if (out.has(id)) continue; out.add(id); stack.push(...(kids.get(id) || [])); }
  return [...out];
}

/** Label for pickers: the full path when the list came from /api/departments, the plain name otherwise. */
export const orgLabel = (d: { name: string; path?: string }) => d.path || d.name;
