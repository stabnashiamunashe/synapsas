/**
 * Database side of backups, through the MariaDB command-line tools (in the app image; on Windows development machines
 * point MARIADB_BIN at XAMPP's mysql/bin). The password travels in the child's environment, never on its command line.
 */
import { spawn } from "child_process";
import { existsSync } from "fs";
import path from "path";

/** Tables that describe this server rather than the council's data. */
export const LOCAL_TABLES = ["BackupConfig", "BackupRun"];
/** MariaDB on Windows stores table names in lower case, on Linux as written: compare without case. */
const isLocal = (table: string) => LOCAL_TABLES.some((t) => t.toLowerCase() === table.toLowerCase());

const url = () => new URL(process.env.DATABASE_URL || "");
export const liveDatabase = () => decodeURIComponent(url().pathname.slice(1));
export const stagingDatabase = () => `${liveDatabase()}_restore`;
export const previousDatabase = () => `${liveDatabase()}_previous`;

const ident = (s: string) => {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(s)) throw new Error("Unexpected database object name");
  return "`" + s + "`";
};
const literal = (s: string) => {
  if (!/^[A-Za-z0-9_:\-.]{0,2000}$/.test(s)) throw new Error("Unexpected value");
  return `'${s}'`;
};

function tool(kind: "client" | "dump") {
  const names = kind === "dump" ? ["mariadb-dump", "mysqldump"] : ["mariadb", "mysql"];
  const dir = process.env.MARIADB_BIN;
  if (!dir) return names[0];
  for (const n of names) for (const ext of ["", ".exe"]) {
    const p = path.join(/*turbopackIgnore: true*/ dir, n + ext);
    if (existsSync(/*turbopackIgnore: true*/ p)) return p;
  }
  return path.join(/*turbopackIgnore: true*/ dir, names[0]);
}

function run(kind: "client" | "dump", args: string[]) {
  const u = url();
  const base = ["--no-defaults", `--host=${u.hostname}`, `--port=${u.port || "3306"}`, "--protocol=tcp", `--user=${decodeURIComponent(u.username)}`, "--default-character-set=utf8mb4"];
  const child = spawn(tool(kind), [...base, ...args], {
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, MYSQL_PWD: decodeURIComponent(u.password) } as unknown as NodeJS.ProcessEnv,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let err = "";
  child.stderr.on("data", (d: Buffer) => { if (err.length < 4000) err += d.toString("utf8"); });
  const done = new Promise<void>((resolve, reject) => {
    child.on("error", (e) => reject(new Error(`The database tools could not be started: ${e.message}`)));
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error(err.trim().split("\n").slice(-3).join(" ").slice(0, 600) || `The database tool stopped with code ${code}`))));
  });
  done.catch(() => undefined); // always awaited by the callers as well; this only avoids an unhandled rejection in between
  return { child, done };
}

/** Streams a consistent SQL dump of the live database; throws when the tool reports any problem. */
export async function* dumpDatabase(): AsyncGenerator<Buffer> {
  const db = liveDatabase();
  const { child, done } = run("dump", [
    "--single-transaction", "--quick", "--skip-lock-tables", "--no-tablespaces", "--hex-blob", "--skip-dump-date",
    ...LOCAL_TABLES.flatMap((t) => [`--ignore-table=${db}.${t}`, `--ignore-table=${db}.${t.toLowerCase()}`]), db,
  ]);
  child.stdin.end();
  try {
    for await (const c of child.stdout) yield c as Buffer;
    await done;
  } finally {
    if (child.exitCode === null) child.kill();
  }
}

/** Runs SQL and returns the rows as arrays of strings. */
export async function sql(statements: string): Promise<string[][]> {
  const { child, done } = run("client", ["--batch", "--skip-column-names"]);
  const out: Buffer[] = [];
  child.stdout.on("data", (d: Buffer) => out.push(d));
  child.stdin.on("error", () => undefined);
  child.stdin.end(statements);
  await done;
  return Buffer.concat(out).toString("utf8").split(/\r?\n/).filter(Boolean).map((l) => l.split("\t"));
}

/** The staging and previous databases need rights on `<database>_%`; see deploy/db/restore-grant.sql. */
export async function createStaging() {
  const s = ident(stagingDatabase());
  try {
    await sql(`DROP DATABASE IF EXISTS ${s}; CREATE DATABASE ${s} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
  } catch (e) {
    const m = (e as Error).message;
    throw new Error(/denied/i.test(m) ? `The database user may not create the temporary restore database. Run scripts/deploy-docker.sh on the server once. (${m})` : m);
  }
}

export async function loadStaging(body: AsyncIterable<Buffer>) {
  const { child, done } = run("client", ["--binary-mode", stagingDatabase()]);
  child.stdout.resume();
  child.stdin.on("error", () => undefined); // the reason is in `done`
  for await (const c of body) {
    if (!child.stdin.write(c)) await Promise.race([new Promise<void>((r) => child.stdin.once("drain", r)), done]); // `done` rejects when the import fails
  }
  child.stdin.end();
  await done;
}

async function columns(db: string) {
  const rows = await sql(`SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=${literal(db)};`);
  const map = new Map<string, Set<string>>();
  for (const [t, c] of rows) { if (!map.has(t)) map.set(t, new Set()); map.get(t)!.add(c); }
  return map;
}
export const tablesIn = async (db: string) => [...(await columns(db)).keys()];

/** An older backup is fine (the missing tables and columns are added at the next start); a newer one is not. */
export async function assertCompatible() {
  const [staged, live] = [await columns(stagingDatabase()), await columns(liveDatabase())];
  const names = new Set([...staged.keys()].map((t) => t.toLowerCase()));
  for (const t of ["organization", "user"]) if (!names.has(t)) throw new Error("The backup does not contain the council's data");
  for (const [t, cols] of staged) {
    const have = live.get(t);
    const missing = have ? [...cols].filter((c) => !have.has(c)) : [...cols];
    if (missing.length) throw new Error(`This backup comes from a newer version of the system (it has ${t}.${missing[0]}). Update the system first, then restore it.`);
  }
}

/** 2FA secrets are encrypted with a key derived from AUTH_SECRET: carry them over when the backup comes from another server. */
export async function rekeyStaging(convert: (stored: string) => string) {
  const s = ident(stagingDatabase());
  const rows = await sql(`SELECT id, twoFactorSecret FROM ${s}.\`User\` WHERE twoFactorSecret LIKE 'enc:v1:%';`);
  if (rows.length) await sql(rows.map(([id, v]) => `UPDATE ${s}.\`User\` SET twoFactorSecret=${literal(convert(v))} WHERE id=${literal(id)};`).join("\n"));
  return rows.length;
}

/** A restore must not bring back access that was withdrawn since: every session ends, and revoked API keys stay revoked. */
export async function closeOldAccess() {
  const s = ident(stagingDatabase()), l = ident(liveDatabase());
  await sql(`
    UPDATE ${s}.\`User\` n LEFT JOIN ${l}.\`User\` o ON o.id = n.id SET n.sessionVersion = GREATEST(n.sessionVersion, COALESCE(o.sessionVersion, 0)) + 1;
    UPDATE ${s}.\`ApiKey\` n JOIN ${l}.\`ApiKey\` o ON o.id = n.id SET n.revokedAt = o.revokedAt WHERE o.revokedAt IS NOT NULL AND n.revokedAt IS NULL;`);
}

function renameAll(tables: { live: string[]; staged: string[] }, from: string, aside: string) {
  const l = ident(liveDatabase()), f = ident(from), a = ident(aside);
  return `SET SESSION lock_wait_timeout=60; RENAME TABLE ${[
    ...tables.live.map((t) => `${l}.${ident(t)} TO ${a}.${ident(t)}`),
    ...tables.staged.map((t) => `${f}.${ident(t)} TO ${l}.${ident(t)}`),
  ].join(", ")};`;
}

/** One RENAME statement moves every table: either all of the restored tables are live afterwards, or none. */
export async function swapIn() {
  const p = ident(previousDatabase());
  await sql(`DROP DATABASE IF EXISTS ${p}; CREATE DATABASE ${p} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`);
  const live = (await tablesIn(liveDatabase())).filter((t) => !isLocal(t));
  await sql(renameAll({ live, staged: await tablesIn(stagingDatabase()) }, stagingDatabase(), previousDatabase()));
}

/** Undo of swapIn, for a failure right after it. */
export async function swapBack() {
  const live = (await tablesIn(liveDatabase())).filter((t) => !isLocal(t));
  await sql(renameAll({ live, staged: await tablesIn(previousDatabase()) }, previousDatabase(), stagingDatabase()));
}

export async function dropWorkDatabases() {
  const found = await sql(`SELECT SCHEMA_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME IN (${literal(stagingDatabase())}, ${literal(previousDatabase())});`);
  for (const [name] of found) await sql(`DROP DATABASE IF EXISTS ${ident(name)};`);
}
