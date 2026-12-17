import { ApiError, badRequest, ok, withAuth } from "@/lib/api";
import { backupActor } from "@/lib/backup/access";
import { BusyError, getConfig, readKeyring, startBackup } from "@/lib/backup/engine";

/** Back up now. Runs in the background; follow it with /api/backups/status. */
export const POST = withAuth(async (req, { user }) => {
  const actor = await backupActor(req, user);
  if (!readKeyring(await getConfig()).active) throw badRequest("Create and confirm the recovery key first");
  try { startBackup(actor); } catch (e) { throw e instanceof BusyError ? new ApiError(409, e.message) : e; }
  return ok({ started: true }, { status: 202 });
}, "OWNER");
