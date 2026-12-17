import { forbidden, type AuthedUser } from "../api";
import { clientInfo } from "../security";
import { prisma } from "../prisma";
import type { Actor } from "./engine";

/** Backups hold everything, so they belong to the owners of the council's own organisation, in person (no API keys). */
export async function backupActor(req: Request, user: AuthedUser): Promise<Actor> {
  if (user.viaApiKey) throw forbidden("Not available to API keys");
  const main = await prisma.organization.findFirst({ orderBy: { createdAt: "asc" }, select: { id: true } });
  if (main?.id !== user.orgId) throw forbidden();
  return { id: user.id, name: user.name, orgId: user.orgId, ...clientInfo(req) };
}
