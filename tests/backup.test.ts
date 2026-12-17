import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { test } from "node:test";
import { createGunzip, createGzip } from "node:zlib";
import { DecryptStream, EncryptStream, backupName, formatRecoveryKey, keyIdOf, newRecoveryKey, packArchive, parseBackupName, parseRecoveryKey, safeEntryName, unpackArchive } from "../src/lib/backup/format";
import { expired, nextRun } from "../src/lib/backup/schedule";

const MIB = 1024 * 1024;

async function seal(master: Buffer, files: Record<string, Buffer>) {
  const entries = (async function* () { for (const [name, b] of Object.entries(files)) yield { name, body: [b] }; })();
  const out: Buffer[] = [];
  await pipeline(Readable.from(packArchive(entries)), createGzip(), new EncryptStream(master), async (src) => { for await (const c of src) out.push(c as Buffer); });
  return Buffer.concat(out);
}
async function open(data: Buffer, pick: (id: string) => Buffer | null, step = 70000) {
  const got: Record<string, Buffer> = {};
  const parts = (function* () { for (let o = 0; o < data.length; o += step) yield data.subarray(o, o + step); })();
  await pipeline(Readable.from(parts), new DecryptStream(pick), createGunzip(), async (src) => {
    await unpackArchive(src as AsyncIterable<Buffer>, async (name, body) => { const b: Buffer[] = []; for await (const c of body) b.push(c); got[name] = Buffer.concat(b); });
  });
  return got;
}

test("round trip, including sizes around the chunk boundary", async () => {
  const master = newRecoveryKey();
  const files = { "manifest.json": Buffer.from("{}"), "uploads/a/empty.txt": Buffer.alloc(0), "uploads/a/big.bin": randomBytes(3 * MIB + 17), "uploads/b.bin": randomBytes(MIB) };
  const got = await open(await seal(master, files), () => master);
  assert.deepEqual(Object.keys(got), Object.keys(files));
  for (const [k, v] of Object.entries(files)) assert.ok(got[k].equals(v), k);
});

test("a changed, shortened, extended or reordered file is refused", async () => {
  const master = newRecoveryKey();
  const data = await seal(master, { "x.bin": randomBytes(3 * MIB) });
  const head = 12 + data.readUInt32BE(8);
  const bad = {
    flipped: () => { const b = Buffer.from(data); b[head + MIB + 100] ^= 1; return b; },
    header: () => { const b = Buffer.from(data); b[data.indexOf("createdAt") + 14] ^= 1; return b; },
    "cut inside a chunk": () => data.subarray(0, data.length - 5),
    "cut at a chunk boundary": () => data.subarray(0, head + 2 * (MIB + 16)),
    extended: () => Buffer.concat([data, randomBytes(40)]),
    swapped: () => Buffer.concat([data.subarray(0, head), data.subarray(head + MIB + 16, head + 2 * (MIB + 16)), data.subarray(head, head + MIB + 16), data.subarray(head + 2 * (MIB + 16))]),
  };
  for (const [name, make] of Object.entries(bad)) await assert.rejects(open(make(), () => master), Error, name);
});

test("the wrong key is refused and no plain text is visible", async () => {
  const master = newRecoveryKey();
  const data = await seal(master, { "secret.txt": Buffer.from("council payroll") });
  assert.equal(data.includes("payroll"), false);
  assert.equal(data.includes("secret.txt"), false);
  await assert.rejects(open(data, () => null), /another recovery key/);
  await assert.rejects(open(data, () => newRecoveryKey()), /damaged/);
});

test("recovery key survives retyping and rejects typing mistakes", () => {
  const key = newRecoveryKey();
  const text = formatRecoveryKey(key);
  assert.match(text, /^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
  assert.ok(parseRecoveryKey(text.toLowerCase().replace(/-/g, " "))!.equals(key));
  assert.ok(parseRecoveryKey(text.replace(/0/g, "O").replace(/1/g, "l"))!.equals(key));
  const i = 7, wrong = text[i] === "A" ? "B" : "A";
  assert.equal(parseRecoveryKey(text.slice(0, i) + wrong + text.slice(i + 1)), null);
  assert.equal(parseRecoveryKey("short"), null);
});

test("entry names cannot escape the target folder", () => {
  for (const n of ["../x", "/etc/passwd", "a/../../b", "a\\b", "C:x", "a//b", "", "a\0b"]) assert.throws(() => safeEntryName(n), Error, n);
  assert.equal(safeEntryName("uploads/org/cases/f.pdf"), "uploads/org/cases/f.pdf");
});

test("object names describe the backup", () => {
  const id = keyIdOf(newRecoveryKey());
  const at = new Date("2026-12-17T23:30:05Z");
  const p = parseBackupName(backupName("ruwa", at, "scheduled", id))!;
  assert.equal(p.createdAt.getTime(), at.getTime());
  assert.equal(p.trigger, "scheduled");
  assert.equal(p.keyId, id);
  assert.equal(parseBackupName("../ruwa_20261217T233005Z_manual_00000000.synbackup"), null);
});

test("next run in Harare time", () => {
  const tz = "Africa/Harare"; // UTC+2
  const base = { everyHours: 6, timeOfDay: "01:30", weekday: 0 };
  const at = (s: string) => new Date(s);
  assert.equal(nextRun({ ...base, frequency: "DAILY" }, at("2026-12-17T10:00:00Z"), tz).toISOString(), "2026-12-17T23:30:00.000Z");
  assert.equal(nextRun({ ...base, frequency: "DAILY" }, at("2026-12-17T23:30:00Z"), tz).toISOString(), "2026-12-18T23:30:00.000Z");
  assert.equal(nextRun({ ...base, frequency: "HOURLY" }, at("2026-12-17T10:00:00Z"), tz).toISOString(), "2026-12-17T11:30:00.000Z");
  assert.equal(nextRun({ ...base, frequency: "WEEKLY" }, at("2026-12-17T10:00:00Z"), tz).toISOString(), "2026-12-19T23:30:00.000Z"); // Sunday 01:30 local
  assert.equal(nextRun({ ...base, frequency: "DAILY", timeOfDay: "02:30" }, at("2026-03-28T12:00:00Z"), "Europe/Berlin") > at("2026-03-28T12:00:00Z"), true);
});

test("retention keeps recent, monthly and the three newest", () => {
  const now = new Date("2026-12-17T12:00:00Z");
  const items = Array.from({ length: 400 }, (_, i) => ({ createdAt: new Date(now.getTime() - i * 86400000) }));
  const gone = new Set(expired(items, { keepDays: 30, keepMonthly: 12 }, now));
  const kept = items.filter((x) => !gone.has(x));
  assert.equal(kept.filter((x) => now.getTime() - x.createdAt.getTime() <= 30 * 86400000).length, 31);
  assert.equal(new Set(kept.map((x) => x.createdAt.toISOString().slice(0, 7))).size, 12);
  const old = [1, 2, 3, 4].map((y) => ({ createdAt: new Date(`202${y}-01-01T00:00:00Z`) }));
  assert.equal(expired(old, { keepDays: 1, keepMonthly: 0 }, now).length, 1);
});
