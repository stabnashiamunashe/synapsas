// Staff list import (client-safe: no server imports). Reads the provincial staff list template, tidies names, turns the
// Role column into a system role, matches "Manager / Supervisor" names to people, and says what is wrong with each row.
// The page shows the result for review before anything is created; the server runs the same checks again.
import type { Role } from "./types";

/** Roles a file may give. Administrators and owners are never created from a file. */
export type ImportRole = Exclude<Role, "OWNER" | "ADMIN">;
export const IMPORT_ROLES: ImportRole[] = ["MEMBER", "SUPERVISOR", "PROVINCIAL_STATISTICIAN", "MANAGER", "DIRECTOR"];
export const MAX_IMPORT_ROWS = 2000;
export const IMPORT_CHUNK = 10;

export interface StaffRow {
  /** row number in the sheet, as Excel shows it */
  row: number;
  first: string; surname: string; email: string; roleText: string; title: string;
  department: string; manager: string; district: string; province: string;
}
type Col = Exclude<keyof StaffRow, "row">;

const clean = (v: unknown) => String(v ?? "").replace(/[\u00a0\u200b]/g, " ").replace(/\s+/g, " ").trim();
const plain = (v: unknown) => clean(v).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** Column headings we recognise, most specific first. */
const HEADINGS: Record<Col, string[]> = {
  first: ["first name", "first names", "firstname", "forename", "forenames", "given name", "given names", "full name", "employee name", "name", "names"],
  surname: ["surname", "last name", "lastname", "family name"],
  email: ["email address", "email", "e mail address", "e mail", "work email"],
  roleText: ["role", "system role"],
  title: ["title designation", "designation", "job title", "title", "position", "post"],
  department: ["department", "section", "division"],
  manager: ["manager supervisor", "supervisor manager", "line manager", "manager", "supervisor", "reports to"],
  district: ["district", "station"],
  province: ["province"],
};

function headingMap(cells: unknown[]): Partial<Record<Col, number>> {
  const map: Partial<Record<Col, number>> = {};
  cells.forEach((c, i) => {
    const h = plain(c);
    if (!h) return;
    for (const col of Object.keys(HEADINGS) as Col[]) if (map[col] === undefined && HEADINGS[col].includes(h)) { map[col] = i; return; }
  });
  return map;
}

export interface SheetReading { rows: StaffRow[]; headerRow: number; columns: Col[]; tooMany: boolean }

/**
 * Finds the heading row (the template has four lines of instructions above it), then reads every row below that has a
 * name or an email address. The template's "Example" row and empty numbered rows are left out.
 * Returns null when the sheet has no recognisable heading row.
 */
export function readStaffSheet(matrix: unknown[][]): SheetReading | null {
  let at = -1;
  let map: Partial<Record<Col, number>> = {};
  for (let i = 0; i < Math.min(matrix.length, 40); i++) {
    const m = headingMap(matrix[i] || []);
    const hasName = m.first !== undefined || m.surname !== undefined;
    if (hasName && Object.keys(m).length >= 3) { at = i; map = m; break; }
  }
  if (at < 0) return null;
  const get = (r: unknown[], c: Col) => (map[c] === undefined ? "" : clean(r[map[c]!]));
  const rows: StaffRow[] = [];
  let tooMany = false;
  for (let i = at + 1; i < matrix.length; i++) {
    const r = matrix[i] || [];
    const row: StaffRow = { row: i + 1, first: get(r, "first"), surname: get(r, "surname"), email: get(r, "email"), roleText: get(r, "roleText"), title: get(r, "title"), department: get(r, "department"), manager: get(r, "manager"), district: get(r, "district"), province: get(r, "province") };
    if (!row.first && !row.surname && !row.email) continue;
    if (/^example$/i.test(clean(r[0])) || /@example\.(com|org|net)$/i.test(row.email)) continue;
    if (rows.length >= MAX_IMPORT_ROWS) { tooMany = true; break; }
    rows.push(row);
  }
  return { rows, headerRow: at + 1, columns: Object.keys(map) as Col[], tooMany };
}

/** "MOYO" -> "Moyo", "o'brien" -> "O'Brien"; text that already mixes cases is kept as typed. */
export function properCase(s: string): string {
  return clean(s).split(" ").map((w) => (/[a-z]/.test(w) && /[A-Z]/.test(w) ? w : w.toLowerCase().replace(/(^|[\-'’.(/])([a-z\u00e0-\u00ff])/g, (_, a: string, b: string) => a + b.toUpperCase()))).join(" ");
}

/** One display name from the two columns. A first name typed again in the surname column ("STONE MARY") is dropped. */
export function tidyName(first: string, surname: string): string {
  const f = clean(first).split(" ").filter(Boolean);
  let s = clean(surname).split(" ").filter(Boolean);
  if (s.length > 1) { const dup = new Set(f.map((x) => x.toLowerCase())); const kept = s.filter((x) => !dup.has(x.toLowerCase())); if (kept.length) s = kept; }
  return properCase([...f, ...s].join(" "));
}

type RoleGuess = ImportRole | "SYSTEM" | null;
function roleFromText(text: string): RoleGuess {
  const t = plain(text);
  if (!t) return null;
  if (["member", "officer"].includes(t)) return "MEMBER";
  if (t === "supervisor") return "SUPERVISOR";
  if (t === "manager") return "MANAGER";
  if (t === "director") return "DIRECTOR";
  if (/\b(owner|administrator|system admin|sysadmin)\b/.test(t) || t === "admin") return "SYSTEM";
  if (/\bprovincial statistician\b/.test(t)) return "PROVINCIAL_STATISTICIAN";
  if (/\b(assistant|clerk|driver|secretary|enumerator|messenger|cleaner|guard|intern)\b/.test(t)) return "MEMBER";
  if (/\bdirector\b/.test(t)) return "DIRECTOR";
  if (/\b(manager|head)\b/.test(t)) return "MANAGER";
  if (/\b(supervisor|team leader|teamleader|leader)\b/.test(t)) return "SUPERVISOR";
  if (/\b(officer|statistician|accountant|analyst|technician|programmer|member|staff)\b/.test(t)) return "MEMBER";
  return null;
}

export interface RoleReading { role: ImportRole; /** the file did not say, or said something we could not read */ guessed: boolean; note?: string }

/**
 * The Role column is meant to hold a system role, but provinces also type job titles there ("Enumerator",
 * "Team Leader"). Read it as a role when it is one, otherwise as a title; fall back to the Title column, then Officer.
 */
export function readRole(roleText: string, title: string): RoleReading {
  const fromRole = roleFromText(roleText);
  if (fromRole === "SYSTEM") return { role: "MEMBER", guessed: true, note: `"${clean(roleText)}" is a system role and is never given by a file: set to Officer` };
  const fromTitle = roleFromText(title);
  if (fromRole) {
    // a job title typed in the Role column ("Enumerator") loses to a Title column that says more ("District Team Leader")
    const exact = ["member", "officer", "supervisor", "manager", "director", "provincial statistician"].includes(plain(roleText));
    if (!exact && fromTitle && fromTitle !== "SYSTEM" && IMPORT_ROLES.indexOf(fromTitle) > IMPORT_ROLES.indexOf(fromRole)) {
      return { role: fromTitle, guessed: true, note: `Role "${clean(roleText)}" but title "${clean(title)}": check the role` };
    }
    return { role: fromRole, guessed: false };
  }
  if (fromTitle && fromTitle !== "SYSTEM") return { role: fromTitle, guessed: true, note: clean(roleText) ? `Role "${clean(roleText)}" was not recognised: taken from the title` : undefined };
  return { role: "MEMBER", guessed: true, note: clean(roleText) ? `Role "${clean(roleText)}" was not recognised: set to Officer` : undefined };
}

/** Typing slips: distance between two words, counting a swap of neighbouring letters as one change. */
export function slips(a: string, b: string): number {
  if (a === b) return 0;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    const cost = a[i - 1] === b[j - 1] ? 0 : 1;
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

/** Words of a name for comparing: upper case, no punctuation, initials dropped when real words remain. */
export function nameWords(name: string): string[] {
  const all = clean(name).toUpperCase().replace(/[^A-Z\u00c0-\u00de' -]/g, " ").replace(/['-]/g, "").split(" ").filter(Boolean);
  const words = all.filter((w) => w.length > 1);
  return (words.length >= 2 ? words : all).sort();
}

function wordDistance(a: string[], b: string[]): number | null {
  if (a.length !== b.length || a.length > 4) return null;
  let best: number | null = null;
  const used = new Array<boolean>(b.length).fill(false);
  const walk = (i: number, total: number, exact: number) => {
    if (best !== null && total >= best) return;
    if (i === a.length) { if (exact > 0 || total <= 2) best = total; return; }
    for (let j = 0; j < b.length; j++) {
      if (used[j]) continue;
      const d = slips(a[i], b[j]);
      if (d > Math.max(1, Math.floor(Math.min(a[i].length, b[j].length) / 3))) continue;
      used[j] = true; walk(i + 1, total + d, exact + (d === 0 ? 1 : 0)); used[j] = false;
    }
  };
  walk(0, 0, 0);
  return best;
}

export interface NameMatch { key: string; exact: boolean }

/**
 * Finds the person a typed name refers to. Word order does not matter ("ZHOU GILBERT" is "Gilbert Zhou"), initials are
 * ignored, and small spelling slips are accepted when exactly one person is close ("ZHOU GLIBRT").
 * Returns null when nobody fits, or when two people fit equally well.
 */
export function matchName(wanted: string, people: { key: string; name: string }[]): NameMatch | null {
  const w = nameWords(wanted);
  if (!w.length) return null;
  const same = people.filter((p) => nameWords(p.name).join(" ") === w.join(" "));
  if (same.length === 1) return { key: same[0].key, exact: true };
  if (same.length > 1 || w.length < 2) return null;
  let best: { key: string; d: number } | null = null;
  let tie = false;
  for (const p of people) {
    const d = wordDistance(w, nameWords(p.name));
    if (d === null || d > 3) continue;
    if (!best || d < best.d) { best = { key: p.key, d }; tie = false; } else if (d === best.d) tie = true;
  }
  return best && !tie ? { key: best.key, exact: false } : null;
}

const EMAIL = /^[^\s@,;<>()"]+@[^\s@,;<>()"]+\.[a-z]{2,}$/i;
export const validEmail = (email: string) => email.length <= 254 && EMAIL.test(email) && !email.includes("..");
const DOMAIN_SLIPS: Record<string, string> = {
  "gail.com": "gmail.com", "gmial.com": "gmail.com", "gmai.com": "gmail.com", "gmal.com": "gmail.com", "gamil.com": "gmail.com", "gmaill.com": "gmail.com", "gmail.co": "gmail.com", "gmail.con": "gmail.com", "gmail.cm": "gmail.com",
  "yaho.com": "yahoo.com", "yahooo.com": "yahoo.com", "yahoo.con": "yahoo.com", "hotmial.com": "hotmail.com", "hotmai.com": "hotmail.com", "outlok.com": "outlook.com", "outloook.com": "outlook.com",
};
/** A likely slip in the part after the @ ("gail.com"); null when the address looks fine. */
export function emailSuggestion(email: string): string | null {
  const [user, domain] = email.toLowerCase().split("@");
  const better = domain ? DOMAIN_SLIPS[domain] : undefined;
  return better ? `${user}@${better}` : null;
}

/** Who the "Manager / Supervisor" column points at: another row of the file, or someone already in the system. */
export type ManagerRef = { kind: "row"; key: string } | { kind: "user"; id: string } | null;

export interface Draft {
  /** stable key of the row within this import */
  key: string;
  row: number;
  name: string; email: string; role: ImportRole; roleGuessed: boolean; jobTitle: string;
  managerText: string; manager: ManagerRef; managerGuessed: boolean;
  department: string; district: string; province: string;
  notes: string[];
}

export interface ExistingUser { id: string; name: string; email: string; role: string; isActive: boolean }

/** First reading of a sheet: one draft per row, with roles and line managers worked out. Edits happen on the drafts. */
export function buildDrafts(rows: StaffRow[], existing: ExistingUser[]): Draft[] {
  const drafts: Draft[] = rows.map((r) => {
    const role = readRole(r.roleText, r.title);
    const roleIsTitle = !!clean(r.roleText) && role.guessed === false && !["member", "officer", "supervisor", "manager", "director", "provincial statistician"].includes(plain(r.roleText));
    return {
      key: `r${r.row}`, row: r.row, name: tidyName(r.first, r.surname), email: clean(r.email).replace(/^mailto:/i, "").toLowerCase(), role: role.role, roleGuessed: role.guessed,
      // a job title typed in the Role column is still the person's title when the Title column is empty
      jobTitle: properCase(r.title) || (roleIsTitle || role.guessed ? properCase(r.roleText) : ""),
      managerText: r.manager, manager: null, managerGuessed: false,
      department: r.department, district: r.district, province: r.province, notes: role.note ? [role.note] : [],
    };
  });
  const inFile = drafts.map((d) => ({ key: d.key, name: d.name }));
  const inSystem = existing.filter((u) => u.isActive).map((u) => ({ key: u.id, name: u.name }));
  for (const d of drafts) {
    if (!d.managerText) continue;
    const row = matchName(d.managerText, inFile.filter((p) => p.key !== d.key));
    if (row) { d.manager = { kind: "row", key: row.key }; d.managerGuessed = !row.exact; continue; }
    const user = matchName(d.managerText, inSystem);
    if (user) { d.manager = { kind: "user", id: user.key }; d.managerGuessed = !user.exact; }
  }
  // Nobody told us the role: someone others report to leads a team.
  const leads = new Set(drafts.map((d) => (d.manager?.kind === "row" ? d.manager.key : "")).filter(Boolean));
  for (const d of drafts) {
    const row = rows.find((r) => r.row === d.row)!;
    if (!leads.has(d.key)) continue;
    if (!clean(row.roleText) && !clean(row.title)) { d.role = "SUPERVISOR"; d.notes.push("No role in the file: set to Supervisor because others report to them"); }
    else if (d.role === "MEMBER") d.notes.push("Others report to this person: check the role");
  }
  return drafts;
}

export interface Review {
  /** stop the row from being imported */
  problems: string[];
  /** worth a look, do not stop it */
  notes: string[];
  /** the email address already has an account */
  existingId: string | null;
}

/** Checks every draft against the others and against the people already in the system. Run again after each edit. */
export function reviewDrafts(drafts: Draft[], existing: ExistingUser[]): Map<string, Review> {
  const byEmail = new Map(existing.map((u) => [u.email.toLowerCase(), u]));
  const byId = new Map(existing.map((u) => [u.id, u]));
  const byKey = new Map(drafts.map((d) => [d.key, d]));
  const firstWithEmail = new Map<string, Draft>();
  const out = new Map<string, Review>();
  for (const d of drafts) {
    const problems: string[] = [];
    const notes = [...d.notes];
    const email = d.email.trim().toLowerCase();
    if (d.name.trim().length < 2) problems.push("Name is missing");
    if (!email) problems.push("Email address is missing");
    else if (!validEmail(email)) problems.push("Email address is not valid");
    else {
      const earlier = firstWithEmail.get(email);
      if (earlier) problems.push(`Same email address as row ${earlier.row}`);
      else firstWithEmail.set(email, d);
      const better = emailSuggestion(email);
      if (better) notes.push(`Check the address: did you mean ${better}?`);
    }
    if (!IMPORT_ROLES.includes(d.role)) problems.push("Choose a role");
    const existingUser = email ? byEmail.get(email) : undefined;
    if (existingUser && !existingUser.isActive) notes.push("This account exists but is switched off");
    if (d.managerText && !d.manager) notes.push(`Manager "${d.managerText}" was not found: no line manager will be set`);
    if (d.manager && d.managerGuessed) {
      const who = d.manager.kind === "row" ? byKey.get(d.manager.key)?.name : byId.get(d.manager.id)?.name;
      if (who && d.managerText) notes.push(`Manager "${d.managerText}" read as ${who}`);
    }
    out.set(d.key, { problems, notes, existingId: existingUser?.id ?? null });
  }
  // a line manager who is in the file but cannot be created
  for (const d of drafts) {
    if (d.manager?.kind !== "row") continue;
    const boss = byKey.get(d.manager.key);
    const r = boss ? out.get(boss.key) : undefined;
    if (!boss || !r) { out.get(d.key)!.notes.push("The line manager is no longer in this list"); continue; }
    if (r.problems.length && !out.get(d.key)!.problems.length) out.get(d.key)!.notes.push(`Line manager ${boss.name || `in row ${boss.row}`} cannot be imported yet, so no line manager will be set`);
  }
  return out;
}

export interface StructureLike { id: string; name: string; kind: string; parentId: string | null; path?: string }
export type PlaceBy = "district" | "department" | "none";
export interface Placement { departmentId: string | null; unitName: string | null; note?: string }

const structureKey = (name: string) => plain(name).replace(/\b(district|province|provincial|office|unit|section|department)\b/g, " ").replace(/\s+/g, " ").trim();

/**
 * Where a person goes in the organisation structure.
 *   base      the structure the whole file belongs to (for example the province), or null
 *   by        which column names the structure below it
 *   create    make a unit under `base` for names that do not exist yet
 * A row whose column is empty, or just names the province office ("PROVINCE", "Manicaland"), stays in `base`.
 */
export function placeDraft(d: Pick<Draft, "department" | "district" | "province">, nodes: StructureLike[], opts: { baseId: string | null; by: PlaceBy; create: boolean }): Placement {
  const base = opts.baseId ? nodes.find((n) => n.id === opts.baseId) || null : null;
  const text = opts.by === "district" ? d.district : opts.by === "department" ? d.department : "";
  const want = structureKey(text);
  if (!want || want === structureKey(d.province) || (base && want === structureKey(base.name))) return { departmentId: base?.id ?? null, unitName: null };
  if (opts.by === "district" && !want.replace(/\s/g, "")) return { departmentId: base?.id ?? null, unitName: null };
  const kids = new Map<string, string[]>();
  for (const n of nodes) if (n.parentId) kids.set(n.parentId, [...(kids.get(n.parentId) || []), n.id]);
  let pool = nodes;
  if (base) {
    const ids = new Set<string>();
    const stack = [base.id];
    while (stack.length) { const id = stack.pop()!; if (ids.has(id)) continue; ids.add(id); stack.push(...(kids.get(id) || [])); }
    pool = nodes.filter((n) => ids.has(n.id) && n.id !== base.id);
  }
  const hits = pool.filter((n) => structureKey(n.name) === want);
  if (hits.length === 1) return { departmentId: hits[0].id, unitName: null };
  if (hits.length > 1) return { departmentId: base?.id ?? null, unitName: null, note: `More than one structure is called "${text}"` };
  if (opts.create && base && base.kind !== "UNIT") return { departmentId: null, unitName: properCase(text) };
  return { departmentId: base?.id ?? null, unitName: null, note: base ? `No structure called "${text}" under ${base.name}` : `No structure called "${text}"` };
}

/** A line manager chain that comes back to the same person (A reports to B, B reports to A). */
export function managerLoops(drafts: Draft[]): Set<string> {
  const next = new Map(drafts.map((d) => [d.key, d.manager?.kind === "row" ? d.manager.key : null]));
  const bad = new Set<string>();
  for (const d of drafts) {
    const seen = new Set<string>([d.key]);
    for (let cur = next.get(d.key); cur; cur = next.get(cur)) { if (cur === d.key) { bad.add(d.key); break; } if (seen.has(cur)) break; seen.add(cur); }
  }
  return bad;
}
