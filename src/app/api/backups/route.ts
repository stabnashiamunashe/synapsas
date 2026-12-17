import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, getQuery, ok, parseBody, withAuth } from "@/lib/api";
import { encryptSecret } from "@/lib/crypto";
import { audit } from "@/lib/notify";
import { requireStepUp } from "@/lib/stepUp";
import { backupActor } from "@/lib/backup/access";
import { computeNextRun, currentJob, getConfig, lastGood, localBackups, readKeyring, scheduleOf, spacesOf } from "@/lib/backup/engine";
import { parseBackupName } from "@/lib/backup/format";
import { staleAfterMs } from "@/lib/backup/schedule";
import { listBackups, testSpaces } from "@/lib/backup/spaces";

const tail = (s: string | null) => (s ? `••••${s.slice(-4)}` : null);

// the bucket is listed at most once a minute unless the page asks for a fresh list
let cache: { key: string; at: number; items: { name: string; size: number }[] } | null = null;

/** Everything the backups page shows. Secrets never leave the server: only whether they are set. */
export const GET = withAuth(async (req, { user }) => {
  await backupActor(req, user);
  const c = await getConfig();
  const problems: string[] = [];
  let ring = { active: null as string | null, pending: null as string | null, keys: {} as Record<string, string> };
  try { ring = readKeyring(c); } catch (e) { problems.push((e as Error).message); }

  let remote: { name: string; size: number }[] = [];
  let remoteError: string | null = null;
  try {
    const target = spacesOf(c);
    if (target) {
      const key = `${target.region}/${target.bucket}/${target.prefix}/${target.accessKey}`;
      if (!cache || cache.key !== key || Date.now() - cache.at > 60000 || getQuery(req).get("fresh")) cache = { key, at: Date.now(), items: await listBackups(target) };
      remote = cache.items;
    }
  } catch (e) { remoteError = (e as Error).message; }

  const local = await localBackups();
  const merged = new Map<string, { name: string; size: number; local: boolean; remote: boolean }>();
  for (const x of remote) merged.set(x.name, { ...x, local: false, remote: true });
  for (const x of local) merged.set(x.name, { ...x, local: true, remote: !!merged.get(x.name) });
  const backups = [...merged.values()].map((b) => {
    const p = parseBackupName(b.name)!;
    return { ...b, createdAt: p.createdAt, trigger: p.trigger, keyId: p.keyId, keyKnown: !!ring.keys[p.keyId] };
  }).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());

  const [runs, last] = await Promise.all([prisma.backupRun.findMany({ orderBy: { startedAt: "desc" }, take: 20 }), lastGood()]);
  const lastAt = last?.finishedAt || null;
  return ok({
    config: {
      enabled: c.enabled, region: c.region, bucket: c.bucket, prefix: c.prefix, accessKey: tail(c.accessKey), secretSet: !!c.secretKeyEnc,
      frequency: c.frequency, everyHours: c.everyHours, timeOfDay: c.timeOfDay, weekday: c.weekday, keepDays: c.keepDays, keepMonthly: c.keepMonthly, keepLocal: c.keepLocal,
      nextRunAt: c.enabled ? c.nextRunAt : null, testedAt: c.testedAt, updatedByName: c.updatedByName, updatedAt: c.updatedAt,
    },
    key: { activeId: ring.active, pendingId: ring.pending },
    lastGoodAt: lastAt,
    overdue: c.enabled && Date.now() - (lastAt || c.updatedAt).getTime() > staleAfterMs(scheduleOf(c)),
    job: currentJob(),
    backups, remoteError, problems,
    runs: runs.map((r) => ({ ...r, sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes) })),
  });
}, "OWNER");

const schema = z.object({
  enabled: z.boolean(),
  region: z.string().regex(/^[a-z]{3}\d$/, "Choose a region such as fra1"),
  bucket: z.string().trim().regex(/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/, "The name of the Space: lower-case letters, digits and hyphens"),
  prefix: z.string().trim().regex(/^[A-Za-z0-9_-]*(\/[A-Za-z0-9_-]+)*$/, "Letters, digits, hyphens and slashes").max(120),
  accessKey: z.string().trim().max(200).regex(/^[\x21-\x7e]*$/, "Remove spaces from the access key").optional(),
  secretKey: z.string().trim().max(400).regex(/^[\x21-\x7e]*$/, "Remove spaces from the secret key").optional(),
  frequency: z.enum(["HOURLY", "DAILY", "WEEKLY"]),
  everyHours: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(6), z.literal(8), z.literal(12)]),
  timeOfDay: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:MM"),
  weekday: z.number().int().min(0).max(6),
  keepDays: z.number().int().min(1).max(3650),
  keepMonthly: z.number().int().min(0).max(120),
  keepLocal: z.number().int().min(1).max(30),
  password: z.string().max(200),
  code: z.string().max(40).optional(),
});

/** Saves the settings. The storage is tested with them first, so a typing mistake is found now and not at 01:30. */
export const PUT = withAuth(async (req, { user }) => {
  const actor = await backupActor(req, user);
  const { password, code, accessKey, secretKey, ...v } = await parseBody(req, schema);
  await requireStepUp(req, user, { password, code }, "backup.settings");
  const old = await getConfig();
  const data = {
    ...v,
    ...(accessKey ? { accessKey } : {}),
    ...(secretKey ? { secretKeyEnc: encryptSecret(secretKey) } : {}),
    updatedByName: actor.name, attempts: 0,
  };
  const next = { ...old, ...data };
  const target = spacesOf(next);
  if (!target) throw badRequest("Enter the access key and the secret key of the Space");
  if (accessKey && accessKey !== old.accessKey && !secretKey) throw badRequest("Enter the secret key that belongs to the new access key");
  if (v.enabled && !readKeyring(old).active) throw badRequest("Create and confirm the recovery key before switching scheduled backups on");
  try { await testSpaces(target); } catch (e) { throw badRequest((e as Error).message); }
  const nextRunAt = await computeNextRun(next);
  await prisma.backupConfig.update({ where: { id: old.id }, data: { ...data, testedAt: new Date(), nextRunAt } });
  cache = null;
  await audit(user.orgId, user.id, "backup.settings_changed", "Backup", null, { ...v, accessKeyChanged: !!accessKey, secretKeyChanged: !!secretKey }, actor);
  return ok({ saved: true, nextRunAt });
}, "OWNER");
