import { badRequest, ok, withAuth } from "@/lib/api";
import { backupActor } from "@/lib/backup/access";
import { getConfig, spacesOf } from "@/lib/backup/engine";
import { testSpaces } from "@/lib/backup/spaces";
import { prisma } from "@/lib/prisma";

/** Tests the saved connection: writes, reads, lists and deletes a tiny file. */
export const POST = withAuth(async (req, { user }) => {
  await backupActor(req, user);
  const c = await getConfig();
  const target = spacesOf(c);
  if (!target) throw badRequest("Save the DigitalOcean details first");
  try { await testSpaces(target); } catch (e) { throw badRequest((e as Error).message); }
  await prisma.backupConfig.update({ where: { id: c.id }, data: { testedAt: new Date(), updatedAt: c.updatedAt } });
  return ok({ connected: true });
}, "OWNER");
