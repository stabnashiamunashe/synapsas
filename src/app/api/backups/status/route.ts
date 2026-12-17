import { ok, withAuth } from "@/lib/api";
import { backupActor } from "@/lib/backup/access";
import { currentJob } from "@/lib/backup/engine";
import { prisma } from "@/lib/prisma";

/** Light enough to poll every second or two while something runs. */
export const GET = withAuth(async (req, { user }) => {
  await backupActor(req, user);
  const last = await prisma.backupRun.findFirst({ orderBy: { startedAt: "desc" }, where: { trigger: { not: "prerestore" } }, select: { id: true, kind: true, status: true, error: true } });
  return ok({ job: currentJob(), last });
}, "OWNER");
