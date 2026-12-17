import { z } from "zod";
import { ApiError, badRequest, ok, parseBody, withAuth } from "@/lib/api";
import { audit } from "@/lib/notify";
import { requireStepUp } from "@/lib/stepUp";
import { backupActor } from "@/lib/backup/access";
import { BusyError, currentJob, getConfig, localBackups, readKeyring, startRestore } from "@/lib/backup/engine";
import { parseBackupName } from "@/lib/backup/format";

const schema = z.object({ name: z.string().max(120), source: z.enum(["local", "spaces"]), confirm: z.literal("RESTORE", { message: "Type RESTORE to confirm" }), password: z.string().max(200), code: z.string().max(40).optional() });

/** Replaces all data with a backup. Runs in the background; the app restarts itself when it is done. */
export const POST = withAuth(async (req, { user }) => {
  const actor = await backupActor(req, user);
  const { name, source, password, code } = await parseBody(req, schema);
  const info = parseBackupName(name);
  if (!info) throw badRequest("Unknown backup");
  if (currentJob()) throw new ApiError(409, "A backup or restore is already running");
  const ring = readKeyring(await getConfig());
  if (!ring.keys[info.keyId]) throw badRequest("This backup was made with another recovery key. Enter that key first.");
  if (!ring.active) throw badRequest("Confirm the recovery key first");
  if (source === "local" && !(await localBackups()).some((b) => b.name === name)) throw badRequest("This backup is no longer on the server");
  await requireStepUp(req, user, { password, code }, "backup.restore");
  await audit(user.orgId, user.id, "backup.restore_started", "Backup", null, { name, source }, actor);
  try { startRestore(name, source, actor); } catch (e) { throw e instanceof BusyError ? new ApiError(409, e.message) : e; }
  return ok({ started: true }, { status: 202 });
}, "OWNER");
