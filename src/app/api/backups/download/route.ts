import { createReadStream } from "fs";
import path from "path";
import { Readable } from "stream";
import { badRequest, getQuery, notFound, withAuth } from "@/lib/api";
import { audit } from "@/lib/notify";
import { backupActor } from "@/lib/backup/access";
import { backupsDir, getConfig, localBackups, spacesOf } from "@/lib/backup/engine";
import { parseBackupName } from "@/lib/backup/format";
import { openBackup } from "@/lib/backup/spaces";

/** The encrypted file as it is: useless without the recovery key. */
export const GET = withAuth(async (req, { user }) => {
  const actor = await backupActor(req, user);
  const name = getQuery(req).get("name") || "";
  if (!parseBackupName(name)) throw badRequest("Unknown backup");
  const local = (await localBackups()).find((b) => b.name === name);
  let body: Readable, size: number;
  if (local) {
    body = createReadStream(/*turbopackIgnore: true*/ path.join(backupsDir(), name));
    size = local.size;
  } else {
    const target = spacesOf(await getConfig());
    if (!target) throw notFound("Backup not found");
    ({ body, size } = await openBackup(target, name));
  }
  await audit(user.orgId, user.id, "backup.downloaded", "Backup", null, { name }, actor);
  return new Response(Readable.toWeb(body) as ReadableStream, {
    headers: { "content-type": "application/octet-stream", "content-length": String(size), "content-disposition": `attachment; filename="${name}"`, "x-content-type-options": "nosniff", "cache-control": "no-store" },
  });
}, "OWNER");
