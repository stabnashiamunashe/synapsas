/**
 * Backups: an encrypted copy of the database and the uploaded files, kept on this server and in DigitalOcean Spaces.
 * Restore: everything is unpacked and checked next to the live data first; the live data is replaced in one step at the end.
 */
import { createHash } from "crypto";
import { createReadStream, createWriteStream, existsSync } from "fs";
import { mkdir, open, readFile, readdir, rename, rm, stat, statfs, unlink, writeFile } from "fs/promises";
import path from "path";
import { Readable, Transform } from "stream";
import { pipeline } from "stream/promises";
import { createGunzip, createGzip } from "zlib";
import type { BackupConfig } from "@prisma/client";
import { prisma } from "../prisma";
import { decryptSecret, encryptSecret, fieldKey } from "../crypto";
import { parseJson } from "../json";
import { setMaintenance } from "../maintenance";
import { audit, notify } from "../notify";
import type { OrgSettings } from "../types";
import * as db from "./database";
import { DecryptStream, EncryptStream, type ArchiveEntry, type BackupTrigger, backupName, keyIdOf, packArchive, parseBackupName, readHeader, unpackArchive } from "./format";
import { expired, nextRun, staleAfterMs, type Schedule } from "./schedule";
import * as spaces from "./spaces";

const uploadsDir = () => path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR || "./uploads");
export const backupsDir = () => path.resolve(/*turbopackIgnore: true*/ process.env.BACKUP_DIR || "./backups");
const at = (...p: string[]) => path.join(/*turbopackIgnore: true*/ ...(p as [string]));
const journal = () => at(backupsDir(), "restore-in-progress.json");
const MAX_ATTEMPTS = 3;
const RETRY_MS = 30 * 60000;

// --- the one running job (route handlers and the scheduler are separate bundles, hence globalThis) ---
export interface Job { id: string; kind: "BACKUP" | "RESTORE"; phase: string; percent: number | null; startedAt: string }
const JOB = Symbol.for("synapsas.backup.job");
const holder = globalThis as { [JOB]?: Job | null };
export const currentJob = () => holder[JOB] || null;
export class BusyError extends Error { constructor() { super("A backup or restore is already running"); } }

async function exclusive<T>(kind: Job["kind"], trigger: BackupTrigger, startedByName: string | null, name: string | null, work: (job: Job) => Promise<T>): Promise<T> {
  if (holder[JOB]) throw new BusyError();
  const job: Job = { id: "", kind, phase: "Starting", percent: null, startedAt: new Date().toISOString() };
  holder[JOB] = job;
  try {
    const row = await prisma.backupRun.create({ data: { kind, trigger, startedByName, name } });
    job.id = row.id;
    try {
      const result = await work(job);
      await prisma.backupRun.update({ where: { id: row.id }, data: { status: "DONE", finishedAt: new Date() } });
      return result;
    } catch (e) {
      console.error(`[backup] ${kind.toLowerCase()} failed`, e);
      await prisma.backupRun.update({ where: { id: row.id }, data: { status: "FAILED", finishedAt: new Date(), error: (e as Error).message.slice(0, 2000) } }).catch(() => undefined);
      throw e;
    }
  } finally {
    holder[JOB] = null;
  }
}

// --- configuration ---
export const getConfig = () => prisma.backupConfig.upsert({ where: { id: "default" }, create: { id: "default" }, update: {} });

export interface Keyring { active: string | null; pending: string | null; keys: Record<string, string> }
export function readKeyring(c: Pick<BackupConfig, "keyringEnc">): Keyring {
  if (!c.keyringEnc) return { active: null, pending: null, keys: {} };
  try {
    return JSON.parse(decryptSecret(c.keyringEnc)) as Keyring;
  } catch {
    throw new Error("The stored recovery key cannot be read because AUTH_SECRET was changed. Enter the recovery key again.");
  }
}
export const sealKeyring = (k: Keyring) => encryptSecret(JSON.stringify(k));
const keyFrom = (k: Keyring, id: string) => (k.keys[id] ? Buffer.from(k.keys[id], "base64") : null);

export function spacesOf(c: BackupConfig): spaces.SpacesConfig | null {
  if (!c.bucket || !c.accessKey || !c.secretKeyEnc) return null;
  try {
    return { region: c.region, bucket: c.bucket, prefix: c.prefix, accessKey: c.accessKey, secretKey: decryptSecret(c.secretKeyEnc) };
  } catch {
    throw new Error("The stored DigitalOcean secret key cannot be read because AUTH_SECRET was changed. Enter it again.");
  }
}

const mainOrg = () => prisma.organization.findFirstOrThrow({ orderBy: { createdAt: "asc" }, select: { id: true, slug: true, name: true, settings: true } });
export const scheduleOf = (c: BackupConfig): Schedule => ({ frequency: c.frequency as Schedule["frequency"], everyHours: c.everyHours, timeOfDay: c.timeOfDay, weekday: c.weekday });
export async function computeNextRun(c: BackupConfig, from = new Date()) {
  return nextRun(scheduleOf(c), from, parseJson<OrgSettings>((await mainOrg()).settings, {}).timezone || "Africa/Harare");
}

async function tellOwners(title: string, body: string, type: string) {
  const org = await mainOrg();
  const owners = await prisma.user.findMany({ where: { orgId: org.id, role: "OWNER", isActive: true }, select: { id: true } });
  await notify(org.id, owners.map((u) => u.id), { title, body, link: "/app/settings/backups", type });
}

// --- backup ---
async function* walk(dir: string, base = ""): AsyncGenerator<{ rel: string; file: string }> {
  for (const e of await readdir(/*turbopackIgnore: true*/ dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith(".")) continue; // work folders of a restore, .gitkeep
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) yield* walk(at(dir, e.name), rel);
    else if (e.isFile()) yield { rel, file: at(dir, e.name) };
  }
}

async function uploadedBytes() {
  let n = 0;
  for await (const f of walk(uploadsDir())) n += (await stat(/*turbopackIgnore: true*/ f.file).catch(() => null))?.size || 0;
  return n;
}

async function assertSpace(dir: string, needed: number) {
  const s = await statfs(/*turbopackIgnore: true*/ dir);
  const free = s.bavail * s.bsize;
  const want = needed + 200 * 1024 * 1024;
  if (free < want) throw new Error(`Not enough free disk space on the server: ${Math.ceil(want / 1048576)} MB needed, ${Math.floor(free / 1048576)} MB free`);
}

async function* contents(job: Job, org: { slug: string; name: string }, trigger: BackupTrigger, total: number): AsyncGenerator<ArchiveEntry> {
  yield { name: "manifest.json", body: [Buffer.from(JSON.stringify({ v: 1, org: { slug: org.slug, name: org.name }, createdAt: new Date().toISOString(), trigger, fieldKey: fieldKey().toString("base64") }))] };
  // database first: a file added while we run is then an extra file, not a record pointing at nothing
  job.phase = "Copying the database";
  yield { name: "database.sql", body: db.dumpDatabase() };
  job.phase = "Copying uploaded files";
  let sent = 0;
  for await (const f of walk(uploadsDir())) {
    if (!existsSync(/*turbopackIgnore: true*/ f.file)) continue; // deleted meanwhile
    yield { name: `uploads/${f.rel}`, body: (async function* () { for await (const c of createReadStream(/*turbopackIgnore: true*/ f.file)) { sent += (c as Buffer).length; job.percent = total ? Math.min(99, Math.floor((sent / total) * 100)) : null; yield c as Buffer; } })() };
  }
}

/** `protect`: a backup that the clean-up must leave alone, because it is about to be restored. */
async function makeBackup(job: Job, trigger: BackupTrigger, runId: string, requireUpload: boolean, protect?: string) {
  const c = await getConfig();
  const ring = readKeyring(c);
  const key = ring.active ? keyFrom(ring, ring.active) : null;
  if (!key) throw new Error("Create and confirm the recovery key first");
  const target = spacesOf(c);
  if (requireUpload && !target) throw new Error("DigitalOcean Spaces is not set up yet");
  const org = await mainOrg();
  const dir = backupsDir();
  await mkdir(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  const total = await uploadedBytes();
  await assertSpace(dir, total);

  const name = backupName(org.slug, new Date(), trigger, keyIdOf(key));
  const file = at(dir, name), part = `${file}.part`;
  const hash = createHash("sha256");
  let size = 0;
  try {
    await pipeline(
      Readable.from(packArchive(contents(job, org, trigger, total))), createGzip({ level: 6 }), new EncryptStream(key),
      new Transform({ transform(d: Buffer, _e, cb) { hash.update(d); size += d.length; cb(null, d); } }),
      createWriteStream(/*turbopackIgnore: true*/ part, { mode: 0o600, flush: true }),
    );
    job.phase = "Checking the backup";
    job.percent = null;
    await readBackup(part, (id) => keyFrom(ring, id), async (_n, body) => { for await (const x of body) void x; });
    await rename(/*turbopackIgnore: true*/ part, /*turbopackIgnore: true*/ file);
  } catch (e) {
    await unlink(/*turbopackIgnore: true*/ part).catch(() => undefined);
    throw e;
  }
  const sha256 = hash.digest("hex");
  await prisma.backupRun.update({ where: { id: runId }, data: { name, sizeBytes: size, sha256 } });
  await pruneLocal(c, !!target, protect); // before the upload: when uploads keep failing the disk must not fill up
  if (target) {
    job.phase = "Uploading to DigitalOcean";
    job.percent = 0;
    try {
      await spaces.uploadBackup(target, name, file, size, sha256, (n) => { job.percent = size ? Math.min(99, Math.floor((n / size) * 100)) : null; });
      await prisma.backupRun.update({ where: { id: runId }, data: { uploaded: true } });
    } catch (e) {
      // the safety copy on the server is enough to go back; storage trouble must not block a restore
      if (trigger !== "prerestore") throw new Error(`The backup was made and is kept on this server, but the upload failed. ${(e as Error).message}`);
      await prisma.backupRun.update({ where: { id: runId }, data: { error: `Kept on this server only. ${(e as Error).message}` } });
    }
  }
  job.percent = null;
  if (target) {
    job.phase = "Removing old backups";
    await pruneRemote(c, target, protect).catch((e) => console.error("[backup] clean-up of old backups failed", e));
  }
  return { name, size };
}

async function readBackup(file: string, pick: (id: string) => Buffer | null, onEntry: (name: string, body: AsyncGenerator<Buffer>) => Promise<void>) {
  await pipeline(createReadStream(/*turbopackIgnore: true*/ file, { highWaterMark: 1024 * 1024 }), new DecryptStream(pick), createGunzip(), async (src) => { await unpackArchive(src as AsyncIterable<Buffer>, onEntry); });
}

export async function localBackups() {
  const out: { name: string; size: number }[] = [];
  for (const name of await readdir(/*turbopackIgnore: true*/ backupsDir()).catch(() => [] as string[])) {
    if (parseBackupName(name)) out.push({ name, size: (await stat(/*turbopackIgnore: true*/ at(backupsDir(), name))).size });
  }
  return out;
}

const dated = (l: { name: string }[]) => l.map((x) => ({ name: x.name, createdAt: parseBackupName(x.name)!.createdAt }));

async function pruneLocal(c: BackupConfig, offSite: boolean, protect?: string) {
  const local = dated(await localBackups()).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  // without off-site storage the copies on the server are the only ones: give them the full retention
  const drop = offSite ? local.slice(Math.max(1, c.keepLocal)) : expired(local, c, new Date());
  for (const x of drop) if (x.name !== protect) await unlink(/*turbopackIgnore: true*/ at(backupsDir(), x.name)).catch(() => undefined);
}

async function pruneRemote(c: BackupConfig, target: spaces.SpacesConfig, protect?: string) {
  for (const x of expired(dated(await spaces.listBackups(target)), c, new Date())) if (x.name !== protect) await spaces.deleteBackup(target, x.name);
}

export interface Actor { id: string; name: string; orgId: string; ip?: string; userAgent?: string }

/** Starts a backup and returns at once; progress is read through currentJob(). */
export function startBackup(actor: Actor) {
  if (currentJob()) throw new BusyError();
  void exclusive("BACKUP", "manual", actor.name, null, async (job) => {
    const r = await makeBackup(job, "manual", job.id, false);
    await audit(actor.orgId, actor.id, "backup.created", "Backup", null, { ...r }, actor);
  }).catch((e) => tellOwners("Backup failed", (e as Error).message, "ERROR").catch(() => undefined));
}

// --- restore ---
export async function verifyFileKey(file: string): Promise<string> {
  const h = await open(/*turbopackIgnore: true*/ file, "r");
  try {
    const buf = Buffer.alloc(65536);
    const { bytesRead } = await h.read(buf, 0, buf.length, 0);
    const r = readHeader(buf.subarray(0, bytesRead));
    if (!r) throw new Error("The backup file is incomplete");
    return r.header.keyId;
  } finally { await h.close(); }
}

async function moveChildren(from: string, to: string) {
  await mkdir(/*turbopackIgnore: true*/ to, { recursive: true });
  for (const n of await readdir(/*turbopackIgnore: true*/ from)) if (!n.startsWith(".")) await rename(/*turbopackIgnore: true*/ at(from, n), /*turbopackIgnore: true*/ at(to, n));
}

export function startRestore(name: string, source: "local" | "spaces", actor: Actor) {
  if (!parseBackupName(name)) throw new Error("Unknown backup");
  if (currentJob()) throw new BusyError();
  void exclusive("RESTORE", "manual", actor.name, name, (job) => restore(job, name, source, actor))
    .then(() => {
      // a fresh start applies schema changes made since the backup and empties every cache; Docker starts the app again
      if (process.env.NODE_ENV === "production" && process.env.BACKUP_RESTART !== "0") setTimeout(() => process.exit(0), 1500);
    })
    .catch((e) => tellOwners("Restore failed, nothing was changed", (e as Error).message, "ERROR").catch(() => undefined));
}

async function restore(job: Job, name: string, source: "local" | "spaces", actor: Actor) {
  const c = await getConfig();
  const ring = readKeyring(c);
  const pick = (id: string) => keyFrom(ring, id);
  const up = uploadsDir(), dir = backupsDir();
  const staged = at(up, ".restore"), previous = at(up, ".previous");
  const temp = at(dir, "restore-download.part");
  await mkdir(/*turbopackIgnore: true*/ dir, { recursive: true, mode: 0o700 });
  await mkdir(/*turbopackIgnore: true*/ up, { recursive: true });

  try {
    // 1. the file, complete and authentic
    let file = at(dir, name);
    if (source === "spaces") {
      const target = spacesOf(c);
      if (!target) throw new Error("DigitalOcean Spaces is not set up yet");
      const size = (await spaces.listBackups(target)).find((x) => x.name === name)?.size;
      if (!size) throw new Error("This backup is no longer in DigitalOcean Spaces");
      await assertSpace(dir, size * 2);
      job.phase = "Downloading from DigitalOcean";
      await spaces.downloadBackup(target, name, temp, (got, all) => { job.percent = all ? Math.floor((got / all) * 100) : null; });
      file = temp;
    }
    job.percent = null;
    job.phase = "Checking the backup";
    if (!pick(await verifyFileKey(file))) throw new Error("This backup was made with another recovery key. Enter that key to restore it.");
    await readBackup(file, pick, async (_n, body) => { for await (const x of body) void x; });

    // 2. from here on nobody can write, so the safety copy holds everything there is
    setMaintenance("The system is being restored from a backup");
    await new Promise((done) => setTimeout(done, 2000)); // requests already under way finish first
    const safety = await prisma.backupRun.create({ data: { kind: "BACKUP", trigger: "prerestore", startedByName: actor.name } });
    let saved: { name: string };
    try {
      const inner: Job = {
        id: safety.id, kind: "BACKUP", startedAt: job.startedAt,
        get phase() { return job.phase; }, set phase(p: string) { job.phase = `Safety copy: ${p.toLowerCase()}`; },
        get percent() { return job.percent; }, set percent(p: number | null) { job.percent = p; },
      };
      saved = await makeBackup(inner, "prerestore", safety.id, false, name);
      await prisma.backupRun.update({ where: { id: safety.id }, data: { status: "DONE", finishedAt: new Date() } });
    } catch (e) {
      await prisma.backupRun.update({ where: { id: safety.id }, data: { status: "FAILED", finishedAt: new Date(), error: (e as Error).message } });
      throw new Error(`The safety copy of the current data failed, so the restore was not started: ${(e as Error).message}`);
    }
    if (source === "local" && !existsSync(/*turbopackIgnore: true*/ file)) throw new Error("The backup file was removed while the safety copy was made");

    // 3. unpack next to the live data
    job.phase = "Unpacking the backup";
    job.percent = null;
    await rm(/*turbopackIgnore: true*/ staged, { recursive: true, force: true });
    await rm(/*turbopackIgnore: true*/ previous, { recursive: true, force: true });
    await mkdir(/*turbopackIgnore: true*/ staged, { recursive: true });
    await db.createStaging();
    let oldFieldKey: Buffer | null = null, hasDatabase = false;
    await readBackup(file, pick, async (entry, body) => {
      if (entry === "manifest.json") {
        const parts: Buffer[] = [];
        for await (const x of body) parts.push(x);
        oldFieldKey = Buffer.from((JSON.parse(Buffer.concat(parts).toString("utf8")) as { fieldKey: string }).fieldKey, "base64");
      } else if (entry === "database.sql") {
        await db.loadStaging(body);
        hasDatabase = true;
      } else if (entry.startsWith("uploads/")) {
        const to = at(staged, entry.slice("uploads/".length));
        if (!to.startsWith(staged + path.sep)) throw new Error("The backup contains an invalid file name");
        await mkdir(/*turbopackIgnore: true*/ path.dirname(to), { recursive: true });
        await pipeline(body, createWriteStream(/*turbopackIgnore: true*/ to));
      }
    });
    if (!hasDatabase || !oldFieldKey) throw new Error("The backup is incomplete");
    await db.assertCompatible();
    const from = oldFieldKey as Buffer;
    if (!from.equals(fieldKey())) await db.rekeyStaging((v) => encryptSecret(decryptSecret(v, from)));
    await db.closeOldAccess();

    // 4. switch over: the database in one statement, then the folders
    job.phase = "Switching to the restored data";
    await writeFile(/*turbopackIgnore: true*/ journal(), JSON.stringify({ at: new Date().toISOString(), name }));
    await db.swapIn();
    try {
      await moveChildren(up, previous);
      await moveChildren(staged, up);
    } catch (e) {
      // put both back as they were
      await rm(/*turbopackIgnore: true*/ staged, { recursive: true, force: true });
      const back = new Set(await readdir(/*turbopackIgnore: true*/ previous).catch(() => [] as string[]));
      for (const n of await readdir(/*turbopackIgnore: true*/ up)) if (!n.startsWith(".") && back.has(n)) await rm(/*turbopackIgnore: true*/ at(up, n), { recursive: true, force: true });
      if (back.size) await moveChildren(previous, up);
      await db.swapBack();
      await unlink(/*turbopackIgnore: true*/ journal()).catch(() => undefined);
      throw e;
    }
    await unlink(/*turbopackIgnore: true*/ journal());

    // 5. the restored data is live: record it there
    job.phase = "Finishing";
    const org = await mainOrg();
    const me = await prisma.user.findUnique({ where: { id: actor.id }, select: { id: true } });
    await audit(org.id, me?.id || null, "backup.restored", "Backup", null, { name, source, by: actor.name, safetyCopy: saved.name }, actor);
  } finally {
    await cleanUp();
    setMaintenance(null);
  }
}

async function cleanUp() {
  await rm(/*turbopackIgnore: true*/ at(uploadsDir(), ".restore"), { recursive: true, force: true }).catch(() => undefined);
  await rm(/*turbopackIgnore: true*/ at(uploadsDir(), ".previous"), { recursive: true, force: true }).catch(() => undefined);
  for (const n of await readdir(/*turbopackIgnore: true*/ backupsDir()).catch(() => [] as string[])) if (n.endsWith(".part")) await unlink(/*turbopackIgnore: true*/ at(backupsDir(), n)).catch(() => undefined);
  await db.dropWorkDatabases().catch((e) => console.error("[backup] could not drop the work databases", e));
}

/** At start-up: close runs cut off by a restart, and complete a restore that stopped between the database and the folders. */
export async function recover() {
  const cut = await prisma.backupRun.updateMany({ where: { status: "RUNNING" }, data: { status: "FAILED", finishedAt: new Date(), error: "The server was restarted while this was running" } });
  const pending = existsSync(/*turbopackIgnore: true*/ journal());
  if (pending) {
    const info = parseJson<{ name?: string }>(await readFile(/*turbopackIgnore: true*/ journal(), "utf8"), {});
    const staged = at(uploadsDir(), ".restore");
    const switched = (await db.tablesIn(db.previousDatabase())).length > 0 && (await db.tablesIn(db.stagingDatabase())).length === 0;
    if (switched && existsSync(/*turbopackIgnore: true*/ staged)) {
      // children still in .restore have not been moved in; what is live under the same name is the old copy
      for (const n of await readdir(/*turbopackIgnore: true*/ staged)) {
        await mkdir(/*turbopackIgnore: true*/ at(uploadsDir(), ".previous"), { recursive: true });
        if (existsSync(/*turbopackIgnore: true*/ at(uploadsDir(), n))) await rename(/*turbopackIgnore: true*/ at(uploadsDir(), n), /*turbopackIgnore: true*/ at(uploadsDir(), ".previous", `${n}-${Date.now()}`));
        await rename(/*turbopackIgnore: true*/ at(staged, n), /*turbopackIgnore: true*/ at(uploadsDir(), n));
      }
      console.warn(`[backup] completed the interrupted restore of ${info.name}`);
    }
    await unlink(/*turbopackIgnore: true*/ journal()).catch(() => undefined);
  }
  if (cut.count || pending) await cleanUp();
}

// --- scheduler: one check a minute ---
export async function tick(now = new Date()) {
  const c = await getConfig();
  if (!c.enabled || currentJob()) return;
  if (!c.nextRunAt) { await prisma.backupConfig.update({ where: { id: c.id }, data: { nextRunAt: await computeNextRun(c, now) } }); return; }
  if (c.nextRunAt <= now) {
    try {
      await exclusive("BACKUP", "scheduled", null, null, (job) => makeBackup(job, "scheduled", job.id, true));
      await prisma.backupConfig.update({ where: { id: c.id }, data: { attempts: 0, staleAlertAt: null, nextRunAt: await computeNextRun(c) } });
    } catch (e) {
      if (e instanceof BusyError) return;
      const attempts = c.attempts + 1, again = attempts < MAX_ATTEMPTS;
      const regular = await computeNextRun(c), retry = new Date(Date.now() + RETRY_MS);
      await prisma.backupConfig.update({ where: { id: c.id }, data: { attempts: again ? attempts : 0, nextRunAt: again && retry < regular ? retry : regular } });
      if (attempts === 1 || !again) await tellOwners("Scheduled backup failed", `${(e as Error).message}${again ? " It will be tried again in 30 minutes." : " All tries failed; the next one is at the regular time."}`, "ERROR");
    }
    return;
  }
  // nothing failed loudly, yet there is no recent good backup
  if (c.staleAlertAt && now.getTime() - c.staleAlertAt.getTime() < 86400000) return;
  const last = await lastGood();
  const since = last?.finishedAt || c.updatedAt;
  if (now.getTime() - since.getTime() > staleAfterMs(scheduleOf(c))) {
    await prisma.backupConfig.update({ where: { id: c.id }, data: { staleAlertAt: now, updatedAt: c.updatedAt } });
    await tellOwners("No recent backup", `The last good backup in DigitalOcean was ${last ? `at ${since.toISOString().slice(0, 16).replace("T", " ")} UTC` : "never made"}.`, "WARNING");
  }
}

export const lastGood = () => prisma.backupRun.findFirst({ where: { kind: "BACKUP", status: "DONE", uploaded: true }, orderBy: { startedAt: "desc" } });

export function startScheduler() {
  const g = globalThis as { __backupTimer?: NodeJS.Timeout };
  if (g.__backupTimer) return;
  let busy = false;
  g.__backupTimer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try { await tick(); } catch (e) { console.error("[backup] scheduler", e); } finally { busy = false; }
  }, 60000);
  g.__backupTimer.unref?.();
}
