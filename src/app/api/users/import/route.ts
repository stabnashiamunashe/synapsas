import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, ok, parseBody, withAuth } from "@/lib/api";
import { hashPassword } from "@/lib/auth";
import { limitsFor, withinLimit } from "@/lib/plans";
import { effectivePlan } from "@/lib/billing";
import { audit } from "@/lib/notify";
import { clientInfo, randomToken } from "@/lib/security";
import { mailConfigured } from "@/lib/mailer";
import { sendTemporaryPasswordEmail } from "@/lib/emails";
import { assertPlacement } from "@/lib/org";
import { IMPORT_CHUNK, IMPORT_ROLES, MAX_IMPORT_ROWS, validEmail } from "@/lib/staffImport";

export const runtime = "nodejs";
export const maxDuration = 120;

const text = (max: number) => z.string().trim().max(max);
const rowSchema = z.object({
  name: text(120).min(2),
  email: text(254).transform((e) => e.toLowerCase()).refine(validEmail, "Email address is not valid"),
  role: z.enum(IMPORT_ROLES as [string, ...string[]]),
  jobTitle: text(120).optional().nullable(),
  /** an existing division, department or unit */
  departmentId: z.string().max(40).optional().nullable(),
  /** or a unit to find or make under `unitParentId` */
  unitName: text(80).optional().nullable(),
});
const createSchema = z.object({
  phase: z.literal("create"),
  rows: z.array(rowSchema).min(1).max(IMPORT_CHUNK),
  unitParentId: z.string().max(40).optional().nullable(),
  /** also bring people who already have an account up to date (title, structure, role) */
  updateExisting: z.boolean().default(false),
});
const linkSchema = z.object({
  phase: z.literal("link"),
  links: z.array(z.object({ email: text(254), managerEmail: text(254).optional().nullable(), managerId: z.string().max(40).optional().nullable() })).max(MAX_IMPORT_ROWS),
});
const schema = z.discriminatedUnion("phase", [createSchema, linkSchema]);

type Result = { email: string; status: "created" | "updated" | "skipped" | "failed"; message?: string; temporaryPassword?: string; emailed?: boolean };

/**
 * Creates accounts from a reviewed staff list. The page sends the people in small batches (phase "create") so each
 * request stays short, then the line managers in one go (phase "link"), because a manager may be in a later batch.
 * A file can never give the Administrator or Owner role, and never changes someone who holds one.
 */
export const POST = withAuth(async (req, { user }) => {
  if (user.viaApiKey) throw badRequest("Staff lists are imported from the People page");
  const body = await parseBody(req, schema);
  const orgId = user.orgId;

  if (body.phase === "link") {
    const people = await prisma.user.findMany({ where: { orgId }, select: { id: true, email: true, managerId: true, isActive: true } });
    const byEmail = new Map(people.map((p) => [p.email.toLowerCase(), p]));
    const byId = new Map(people.map((p) => [p.id, p]));
    let linked = 0;
    const missing: string[] = [];
    for (const l of body.links) {
      const person = byEmail.get(l.email.toLowerCase());
      const boss = l.managerId ? byId.get(l.managerId) : l.managerEmail ? byEmail.get(l.managerEmail.toLowerCase()) : undefined;
      if (!person || !boss || !boss.isActive || boss.id === person.id) { if (person) missing.push(person.email); continue; }
      // never close a circle: walk up from the new manager and stop if we come back to this person
      let loops = false;
      const seen = new Set<string>();
      for (let cur: typeof boss | undefined = boss; cur && !seen.has(cur.id); cur = cur.managerId ? byId.get(cur.managerId) : undefined) { if (cur.id === person.id) { loops = true; break; } seen.add(cur.id); }
      if (loops) { missing.push(person.email); continue; }
      if (person.managerId !== boss.id) { await prisma.user.update({ where: { id: person.id }, data: { managerId: boss.id } }); person.managerId = boss.id; }
      linked++;
    }
    await audit(orgId, user.id, "users.import.managers", "User", null, { linked, notLinked: missing.length }, clientInfo(req));
    return ok({ linked, notLinked: missing });
  }

  const org = await prisma.organization.findUnique({ where: { id: orgId } });
  const emails = body.rows.map((r) => r.email);
  if (new Set(emails).size !== emails.length) throw badRequest("The same email address is in this batch twice");
  const already = await prisma.user.findMany({ where: { orgId, email: { in: emails } }, select: { id: true, email: true, role: true } });
  const existing = new Map(already.map((u) => [u.email, u]));
  const active = await prisma.user.count({ where: { orgId, isActive: true } });
  const adding = emails.filter((e) => !existing.has(e)).length;
  if (adding && !withinLimit(limitsFor(effectivePlan(org!)).users, active + adding - 1)) throw badRequest("User limit reached for your plan.");

  const structures = await prisma.department.findMany({ where: { orgId }, select: { id: true, name: true, kind: true, parentId: true } });
  const known = new Set(structures.map((s) => s.id));
  const parent = body.unitParentId ? structures.find((s) => s.id === body.unitParentId) : undefined;
  const unitIds = new Map<string, string>();
  const unitFor = async (name: string): Promise<string> => {
    if (!parent) throw badRequest("Choose the structure the new units belong to");
    const key = name.toLowerCase();
    const have = unitIds.get(key) || structures.find((s) => s.parentId === parent.id && s.name.trim().toLowerCase() === key)?.id;
    if (have) { unitIds.set(key, have); return have; }
    await assertPlacement(orgId, { name, kind: "UNIT", parentId: parent.id });
    const made = await prisma.department.create({ data: { orgId, name, kind: "UNIT", parentId: parent.id } });
    await audit(orgId, user.id, "department.created", "Department", made.id, { name, kind: "UNIT", parentId: parent.id, source: "staff import" }, clientInfo(req));
    structures.push({ id: made.id, name, kind: "UNIT", parentId: parent.id });
    unitIds.set(key, made.id);
    return made.id;
  };

  const emailing = mailConfigured();
  const results: Result[] = [];
  for (const row of body.rows) {
    try {
      const departmentId = row.unitName ? await unitFor(row.unitName) : row.departmentId && known.has(row.departmentId) ? row.departmentId : null;
      const was = existing.get(row.email);
      if (was) {
        if (!body.updateExisting) { results.push({ email: row.email, status: "skipped", message: "Already has an account" }); continue; }
        const system = was.role === "ADMIN" || was.role === "OWNER";
        await prisma.user.update({ where: { id: was.id }, data: { jobTitle: row.jobTitle || undefined, ...(departmentId ? { departmentId } : {}), ...(system ? {} : { role: row.role }) } });
        await audit(orgId, user.id, "user.updated", "User", was.id, { email: row.email, source: "staff import", role: system ? undefined : row.role }, clientInfo(req));
        results.push({ email: row.email, status: "updated", message: system ? "Role kept: administrators are not changed by a file" : undefined });
        continue;
      }
      const temporaryPassword = `Tmp-${randomToken(9)}1a`;
      const created = await prisma.user.create({
        data: { orgId, email: row.email, name: row.name, role: row.role, jobTitle: row.jobTitle || null, departmentId, passwordHash: await hashPassword(temporaryPassword), forcePasswordChange: true },
        select: { id: true },
      });
      await audit(orgId, user.id, "user.created", "User", created.id, { email: row.email, role: row.role, emailed: emailing, source: "staff import" }, clientInfo(req));
      // Sent by email when SMTP is set up; otherwise returned once so the administrator can hand it over. Never stored in plain text.
      if (emailing) { await sendTemporaryPasswordEmail({ email: row.email, name: row.name, orgId }, temporaryPassword, org!.slug); results.push({ email: row.email, status: "created", emailed: true }); }
      else results.push({ email: row.email, status: "created", emailed: false, temporaryPassword });
    } catch (e) {
      const message = e instanceof Error && "status" in e ? e.message : "Could not be saved";
      if (!(e instanceof Error && "status" in e)) console.error("[staff import]", row.email, e);
      results.push({ email: row.email, status: "failed", message });
    }
  }
  return ok({ results });
}, "ADMIN");
