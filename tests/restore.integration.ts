/**
 * End-to-end check of backup and restore against a real MariaDB and an S3-compatible server. It REPLACES the data in
 * DATABASE_URL, so it only runs against a database whose name ends in "_backuptest".
 *   DATABASE_URL=mysql://root@127.0.0.1:3306/ruwa_backuptest MARIADB_BIN=C:/xampp/mysql/bin \
 *   BACKUP_S3_ENDPOINT=http://127.0.0.1:4568 S3_BUCKET=ruwa-backups S3_KEY=S3RVER S3_SECRET=S3RVER npx tsx tests/restore.integration.ts
 */
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync } from "node:fs";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

if (!/_backuptest$/.test(new URL(process.env.DATABASE_URL || "mysql://x/x").pathname)) throw new Error("Use a database whose name ends in _backuptest");
const root = mkdtempSync(path.join(tmpdir(), "backuptest-"));
process.env.UPLOAD_DIR = path.join(root, "uploads");
process.env.BACKUP_DIR = path.join(root, "backups");
process.env.AUTH_SECRET = "first-server-secret-0123456789-abcdefgh";

async function main() {
  const { prisma } = await import("../src/lib/prisma");
  const { encryptSecret, decryptSecret } = await import("../src/lib/crypto");
  const { maintenanceReason } = await import("../src/lib/maintenance");
  const { formatRecoveryKey, keyIdOf, newRecoveryKey } = await import("../src/lib/backup/format");
  const e = await import("../src/lib/backup/engine");
  const db = await import("../src/lib/backup/database");
  const spaces = await import("../src/lib/backup/spaces");
  const step = (s: string) => console.log(`ok  ${s}`);
  const idle = async () => { await new Promise((r) => setTimeout(r, 50)); while (e.currentJob()) await new Promise((r) => setTimeout(r, 50)); };
  const lastRun = (kind: string) => prisma.backupRun.findFirstOrThrow({ where: { kind, trigger: { not: "prerestore" } }, orderBy: { startedAt: "desc" } });

  const owner = await prisma.user.findFirstOrThrow({ where: { role: "OWNER" } });
  const actor = { id: owner.id, name: owner.name, orgId: owner.orgId };
  const up = process.env.UPLOAD_DIR!;
  const big = randomBytes(5 * 1024 * 1024 + 3);
  await mkdir(path.join(up, owner.orgId, "cases"), { recursive: true });
  await writeFile(path.join(up, owner.orgId, "cases", "photo.jpg"), big);
  await writeFile(path.join(up, owner.orgId, "letter – ünicode.pdf"), "letter");
  await writeFile(path.join(up, ".gitkeep"), "");

  const key = newRecoveryKey(), id = keyIdOf(key);
  await e.getConfig();
  await prisma.backupConfig.update({ where: { id: "default" }, data: { region: "fra1", bucket: process.env.S3_BUCKET!, prefix: `t/${Date.now()}`, accessKey: process.env.S3_KEY!, secretKeyEnc: encryptSecret(process.env.S3_SECRET!), keyringEnc: e.sealKeyring({ active: id, pending: null, keys: { [id]: key.toString("base64") } }) } });
  const target = () => e.getConfig().then((c) => e.spacesOf(c)!);
  await spaces.testSpaces(await target());
  step("connection test writes, reads, lists and deletes");
  await assert.rejects(spaces.testSpaces({ ...(await target()), accessKey: "wrong" }), /does not know this access key/);
  await assert.rejects(spaces.testSpaces({ ...(await target()), bucket: "no-such-space" }), /no Space with this name/);
  step("wrong access key and wrong Space are reported");

  // data that is easy to damage on the way: quotes, backslashes, new lines, emoji, binary-looking text
  const tricky = "O'Brien \\ \"quoted\"\r\nline two\t\u0000 end – Чи 😀 ; DROP TABLE User; -- \\! echo";
  await prisma.organization.update({ where: { id: owner.orgId }, data: { billingEmail: "before@ruwa.org.zw" } });
  const notice = await prisma.notice.create({ data: { orgId: owner.orgId, title: "Backup test", body: tricky.replace("\u0000", ""), kind: "MEMO", departmentIds: "[]", roles: "[]" } });
  await prisma.user.update({ where: { id: owner.id }, data: { twoFactorSecret: encryptSecret("TOTPSECRET234567"), sessionVersion: 5 } });
  const apiKey = await prisma.apiKey.create({ data: { orgId: owner.orgId, name: "t", prefix: "wf_test", keyHash: randomBytes(16).toString("hex") } });
  const counts = async () => Object.fromEntries(await Promise.all((await db.tablesIn(db.liveDatabase())).filter((t) => !["backupconfig", "backuprun", "auditlog", "notification", "emailoutbox"].includes(t.toLowerCase())).sort().map(async (t) => [t, (await db.sql(`SELECT COUNT(*) FROM \`${db.liveDatabase()}\`.\`${t}\`;`))[0][0]])));
  const before = await counts();

  e.startBackup(actor); await idle();
  const b = await lastRun("BACKUP");
  assert.equal(b.status, "DONE", b.error || ""); assert.equal(b.uploaded, true);
  const raw = readFileSync(path.join(process.env.BACKUP_DIR!, b.name!));
  for (const s of ["O'Brien", "CREATE TABLE", "photo.jpg", owner.email]) assert.equal(raw.includes(s), false, s);
  assert.deepEqual(await spaces.listBackups(await target()), [{ name: b.name, size: raw.length }]);
  step(`backup made, encrypted and uploaded (${raw.length} bytes)`);

  const damage = async () => {
    await prisma.organization.update({ where: { id: owner.orgId }, data: { billingEmail: "after@ruwa.org.zw" } });
    await prisma.notice.deleteMany({ where: { id: notice.id } });
    await prisma.user.update({ where: { id: owner.id }, data: { sessionVersion: 9 } });
    await prisma.apiKey.updateMany({ where: { id: apiKey.id }, data: { revokedAt: new Date() } });
    await rm(path.join(up, owner.orgId, "cases"), { recursive: true });
    await writeFile(path.join(up, owner.orgId, "later.txt"), "added after the backup");
  };
  const check = async (what: string) => {
    const r = await lastRun("RESTORE");
    assert.equal(r.status, "DONE", r.error || "");
    const org = await prisma.organization.findUniqueOrThrow({ where: { id: owner.orgId } });
    assert.equal(org.billingEmail, "before@ruwa.org.zw");
    assert.equal((await prisma.notice.findUniqueOrThrow({ where: { id: notice.id } })).body, notice.body);
    assert.ok(readFileSync(path.join(up, owner.orgId, "cases", "photo.jpg")).equals(big));
    assert.equal(readFileSync(path.join(up, owner.orgId, "letter – ünicode.pdf"), "utf8"), "letter");
    assert.equal(existsSync(path.join(up, owner.orgId, "later.txt")), false);
    assert.deepEqual(await counts(), before);
    const u = await prisma.user.findUniqueOrThrow({ where: { id: owner.id } });
    assert.ok(u.sessionVersion > 9, "sessions ended");
    assert.equal(decryptSecret(u.twoFactorSecret!), "TOTPSECRET234567");
    assert.ok((await prisma.apiKey.findUniqueOrThrow({ where: { id: apiKey.id } })).revokedAt, "revoked key stays revoked");
    assert.ok(await prisma.auditLog.findFirst({ where: { action: "backup.restored" } }));
    assert.deepEqual(readdirSync(up).filter((n) => n.startsWith(".") && n !== ".gitkeep"), []);
    assert.equal((await db.tablesIn(db.stagingDatabase())).length + (await db.tablesIn(db.previousDatabase())).length, 0);
    assert.equal(maintenanceReason(), null);
    assert.equal((await e.getConfig()).bucket, process.env.S3_BUCKET);
    // foreign keys still point at the live tables
    const fk = await db.sql(`SELECT COUNT(*), SUM(UNIQUE_CONSTRAINT_SCHEMA='${db.liveDatabase()}') FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA='${db.liveDatabase()}';`);
    assert.ok(Number(fk[0][0]) > 50 && fk[0][0] === fk[0][1], `foreign keys ${fk[0]}`);
    await assert.rejects(prisma.notice.create({ data: { orgId: "nobody", title: "x", body: "x", kind: "MEMO", departmentIds: "[]", roles: "[]" } }));
    step(what);
  };

  await damage(); e.startRestore(b.name!, "spaces", actor); await idle(); await check("restored from the Space: data, files, 2FA, foreign keys");
  await damage(); e.startRestore(b.name!, "local", actor); await idle(); await check("restored from the copy on the server");

  // a different server: other AUTH_SECRET, empty key ring, then the typed recovery key
  process.env.AUTH_SECRET = "second-server-secret-9876543210-zyxwvu";
  await assert.rejects(e.getConfig().then((c) => e.readKeyring(c)), /Enter the recovery key again/);
  const { parseRecoveryKey } = await import("../src/lib/backup/format");
  const typed = parseRecoveryKey(formatRecoveryKey(key).toLowerCase())!;
  await prisma.backupConfig.update({ where: { id: "default" }, data: { secretKeyEnc: encryptSecret(process.env.S3_SECRET!), keyringEnc: e.sealKeyring({ active: id, pending: null, keys: { [id]: typed.toString("base64") } }) } });
  await rm(process.env.BACKUP_DIR!, { recursive: true });
  await damage(); e.startRestore(b.name!, "spaces", actor); await idle(); await check("restored on a second server with another AUTH_SECRET");

  // failures must leave the live data alone
  await damage();
  const now = await counts();
  const name = b.name!.replace(/_(\d{8}T\d{6}Z)_/, "_20200101T000000Z_");
  const bad = Buffer.from(raw); bad[bad.length - 2000000] ^= 1;
  await writeFile(path.join(process.env.BACKUP_DIR!, name), bad);
  e.startRestore(name, "local", actor); await idle();
  let r = await lastRun("RESTORE");
  assert.equal(r.status, "FAILED"); assert.match(r.error!, /damaged/);
  assert.deepEqual(await counts(), now);
  step("a damaged file is refused and nothing changes");

  await db.sql(`ALTER TABLE \`${db.liveDatabase()}\`.\`Notice\` ADD COLUMN fromTheFuture INT NULL;`);
  e.startBackup(actor); await idle();
  const newer = (await lastRun("BACKUP")).name!;
  await db.sql(`ALTER TABLE \`${db.liveDatabase()}\`.\`Notice\` DROP COLUMN fromTheFuture;`);
  e.startRestore(newer, "local", actor); await idle();
  r = await lastRun("RESTORE");
  assert.equal(r.status, "FAILED"); assert.match(r.error!, /newer version/);
  assert.deepEqual(await counts(), now);
  assert.equal(maintenanceReason(), null);
  step("a backup from a newer version is refused and nothing changes");

  // scheduler: due, then failing storage, then alerts
  await prisma.backupConfig.update({ where: { id: "default" }, data: { enabled: true, nextRunAt: new Date(Date.now() - 1000) } });
  await e.tick();
  let s = await lastRun("BACKUP"); let c = await e.getConfig();
  assert.equal(s.trigger, "scheduled"); assert.equal(s.status, "DONE", s.error || ""); assert.ok(c.nextRunAt! > new Date());
  step(`scheduled backup ran; next at ${c.nextRunAt!.toISOString()}`);
  await prisma.backupConfig.update({ where: { id: "default" }, data: { bucket: "no-such-space", nextRunAt: new Date(Date.now() - 1000) } });
  await e.tick();
  s = await lastRun("BACKUP"); c = await e.getConfig();
  assert.equal(s.status, "FAILED"); assert.equal(c.attempts, 1);
  const soon = c.nextRunAt!.getTime() - Date.now(); assert.ok(soon > 0 && soon <= 30 * 60000 + 1000);
  assert.ok(await prisma.notification.findFirst({ where: { title: "Scheduled backup failed", userId: owner.id } }));
  step("a failed scheduled backup is retried within 30 minutes and the owner is told");
  assert.throws(() => { e.startBackup(actor); e.startBackup(actor); }, /already running/);
  await idle();
  step("only one job runs at a time");

  const left = (await prisma.backupRun.create({ data: { kind: "BACKUP", trigger: "manual" } })).id;
  await e.recover();
  assert.equal((await prisma.backupRun.findUniqueOrThrow({ where: { id: left } })).status, "FAILED");
  step("a run cut off by a restart is closed at start-up");
  await prisma.$disconnect();
  await rm(root, { recursive: true, force: true });
}
main().then(() => { console.log("all passed"); process.exit(0); }, (err) => { console.error(err); process.exit(1); });
