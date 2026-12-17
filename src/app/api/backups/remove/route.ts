import { unlink } from "fs/promises";
import path from "path";
import { z } from "zod";
import { ApiError, badRequest, ok, parseBody, withAuth } from "@/lib/api";
import { audit } from "@/lib/notify";
import { requireStepUp } from "@/lib/stepUp";
import { backupActor } from "@/lib/backup/access";
import { backupsDir, currentJob, getConfig, localBackups, spacesOf } from "@/lib/backup/engine";
import { parseBackupName } from "@/lib/backup/format";
import { deleteBackup } from "@/lib/backup/spaces";

const schema = z.object({ name: z.string().max(120), password: z.string().max(200), code: z.string().max(40).optional() });

/** Deletes one backup for good, on the server and in DigitalOcean. */
export const POST = withAuth(async (req, { user }) => {
  const actor = await backupActor(req, user);
  const { name, password, code } = await parseBody(req, schema);
  if (!parseBackupName(name)) throw badRequest("Unknown backup");
  if (currentJob()) throw new ApiError(409, "Wait until the running backup or restore has finished");
  await requireStepUp(req, user, { password, code }, "backup.delete");
  const target = spacesOf(await getConfig());
  if (target) { try { await deleteBackup(target, name); } catch (e) { throw badRequest((e as Error).message); } }
  if ((await localBackups()).some((b) => b.name === name)) await unlink(/*turbopackIgnore: true*/ path.join(backupsDir(), name));
  await audit(user.orgId, user.id, "backup.deleted", "Backup", null, { name }, actor);
  return ok({ deleted: true });
}, "OWNER");
