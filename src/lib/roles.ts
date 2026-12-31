// Client-safe role helpers (no server-only imports). The single place where roles are ranked, named and coloured.
// Order, lowest to highest: Officer (MEMBER) < Supervisor < Provincial Statistician < Manager < Director < Administrator < Owner.
// A check for a minimum role passes for every role above it, so a Director can do everything a Manager can.
import type { Role, SessionUser } from "./types";

export const ROLE_RANK: Record<Role, number> = {
  OWNER: 7,
  ADMIN: 6,
  DIRECTOR: 5,
  MANAGER: 4,
  PROVINCIAL_STATISTICIAN: 3,
  SUPERVISOR: 2,
  MEMBER: 1,
};

export const ROLE_LABELS: Record<Role, string> = { OWNER: "Owner", ADMIN: "Administrator", DIRECTOR: "Director", MANAGER: "Manager", PROVINCIAL_STATISTICIAN: "Provincial Statistician", SUPERVISOR: "Supervisor", MEMBER: "Officer" };
export const ROLE_COLORS: Record<Role, string> = { OWNER: "gold", ADMIN: "purple", DIRECTOR: "magenta", MANAGER: "blue", PROVINCIAL_STATISTICIAN: "geekblue", SUPERVISOR: "cyan", MEMBER: "default" };
/** One line per role for the pickers. */
export const ROLE_HINTS: Record<Role, string> = {
  OWNER: "Full control, including ownership and other owners",
  ADMIN: "Runs the system: people, structure, workflows and settings",
  DIRECTOR: "Heads a division: everything a manager can do, across the structures under them",
  MANAGER: "Heads a department or section: reports, projects, registers and decisions for their structure",
  PROVINCIAL_STATISTICIAN: "Leads the statistical work of a province, under the provincial manager: sees the work of the districts and teams under them, can be an approval level",
  SUPERVISOR: "Leads a unit or team: sees the work of their structure, can be an approval level",
  MEMBER: "Raises requests and handles work assigned to them",
};

export const roleLabel = (r: string) => ROLE_LABELS[r as Role] || r;

export function hasRole(user: Pick<SessionUser, "role">, min: Role) {
  return ROLE_RANK[user.role] >= ROLE_RANK[min];
}

/**
 * Roles that see the records of their own structures (those they sit in or head, with everything below) rather than
 * only their own (officers) or everything (administrators and owners): supervisors, provincial statisticians, managers
 * and directors.
 */
export const isSectionScoped = (role: Role) => ROLE_RANK[role] >= ROLE_RANK.SUPERVISOR && ROLE_RANK[role] < ROLE_RANK.ADMIN;
