// Run by CI against a freshly installed server: first sign-in, backup settings, a backup, a restore, the restart after it.
//   BASE, EMAIL, PASSWORD (the one-time password), S3_KEY, S3_SECRET
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
const { BASE: base, EMAIL: email, PASSWORD: first, S3_KEY, S3_SECRET } = process.env;
let cookie = "";
const call = async (path, { method, json } = {}) => {
  const r = await fetch(base + path, { method: method || (json ? "POST" : "GET"), redirect: "manual", headers: { ...(json ? { "content-type": "application/json" } : {}), origin: base, ...(cookie ? { cookie } : {}) }, body: json ? JSON.stringify(json) : undefined });
  const set = r.headers.get("set-cookie");
  if (set && /wf_session=[^;]/.test(set)) cookie = set.split(";")[0];
  const text = await r.text();
  let body = null;
  try { body = JSON.parse(text); } catch { /* a page */ }
  return { status: r.status, body, text, headers: r.headers };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ok = (s) => console.log(`ok  ${s}`);
const password = `Ci-${randomBytes(12).toString("hex")}-Zx9`;
const signIn = async (pw) => { cookie = ""; const r = await call("/api/auth/login", { json: { email, password: pw } }); assert.equal(r.status, 200, r.text); };

async function main() {
  assert.ok(first, "the installer printed no first password");
  const page = await call("/login");
  assert.equal(page.status, 200);
  assert.match(page.headers.get("strict-transport-security") || "", /max-age=63072000/);
  assert.match(page.headers.get("content-security-policy") || "", /nonce-/);
  const plain = await fetch(base.replace("https:", "http:") + "/login", { redirect: "manual" });
  assert.equal(plain.status, 301); assert.equal(plain.headers.get("location"), `${base}/login`);
  assert.equal((await call("/api/cron/email")).status, 404);
  ok("HTTPS page, security headers, redirect from HTTP, scheduled jobs closed to the outside");

  await signIn(first);
  assert.equal((await call("/api/backups")).status, 403);
  const changed = await call("/api/auth/password/change", { json: { currentPassword: first, newPassword: password } });
  assert.equal(changed.status, 200, changed.text);
  await signIn(password);
  ok("the one-time password only opens the password change");

  let r = await call("/api/backups/key", { json: { action: "create", password } });
  assert.equal(r.status, 200, r.text);
  r = await call("/api/backups/key", { json: { action: "confirm", key: r.body.data.key.slice(-9) } });
  assert.equal(r.status, 200, r.text);
  const conf = { enabled: true, region: "fra1", bucket: "ruwa-backups", prefix: "ci", accessKey: S3_KEY, secretKey: S3_SECRET, frequency: "DAILY", everyHours: 6, timeOfDay: "01:30", weekday: 0, keepDays: 30, keepMonthly: 12, keepLocal: 3, password };
  r = await call("/api/backups", { method: "PUT", json: { ...conf, secretKey: "not-the-secret" } });
  assert.equal(r.status, 400); assert.match(r.body.error, /secret key does not match/);
  r = await call("/api/backups", { method: "PUT", json: conf });
  assert.equal(r.status, 200, r.text);
  ok("a wrong secret key is refused, the right one is saved");

  r = await call("/api/backups/run", { method: "POST" });
  assert.equal(r.status, 202, r.text);
  let last;
  for (let i = 0; i < 300; i++) { const s = (await call("/api/backups/status")).body.data; last = s.last; if (!s.job) break; await sleep(500); }
  assert.equal(last.status, "DONE", last.error);
  const made = (await call("/api/backups?fresh=1")).body.data.backups;
  assert.equal(made.length, 1); assert.ok(made[0].remote && made[0].local);
  ok("backup made and stored off-site");

  const before = (await call("/api/departments")).text;
  r = await call("/api/departments", { json: { name: "Added after the backup", code: "TMP" } });
  assert.ok(r.status < 300, r.text);
  r = await call("/api/backups/restore", { json: { name: made[0].name, source: "spaces", confirm: "RESTORE", password } });
  assert.equal(r.status, 202, r.text);
  let ended = false;
  for (let i = 0; i < 400 && !ended; i++) {
    const s = await call("/api/backups/status").catch(() => null); // the app restarts at the end
    if (s?.status === 401) ended = true;
    else if (s?.body?.data?.last?.kind === "RESTORE" && s.body.data.last.status === "FAILED") throw new Error(`restore: ${s.body.data.last.error}`);
    else await sleep(300);
  }
  assert.ok(ended, "the restore did not finish");
  await sleep(4000);
  for (let i = 0; i < 120; i++) { if ((await call("/api/public/branding").catch(() => null))?.status === 200) break; await sleep(1000); }
  await signIn(password);
  const after = (await call("/api/departments")).text;
  assert.ok(!after.includes("Added after the backup"));
  assert.equal(after.length, before.length);
  const state = (await call("/api/backups?fresh=1")).body.data;
  assert.ok(state.backups.some((b) => b.trigger === "prerestore"));
  ok("restored from off-site storage; the app restarted by itself; a safety copy was kept");
}
main().catch((e) => { console.log(`::error::${String(e.stack || e).replace(/\r?\n/g, " | ").slice(0, 900)}`); process.exit(1); });
