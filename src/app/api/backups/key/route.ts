import { z } from "zod";
import { badRequest, ok, parseBody, withAuth } from "@/lib/api";
import { audit } from "@/lib/notify";
import { prisma } from "@/lib/prisma";
import { requireStepUp } from "@/lib/stepUp";
import { backupActor } from "@/lib/backup/access";
import { type Keyring, currentJob, getConfig, readKeyring, sealKeyring } from "@/lib/backup/engine";
import { formatRecoveryKey, keyIdOf, newRecoveryKey, parseRecoveryKey } from "@/lib/backup/format";

const schema = z.object({
  action: z.enum(["create", "confirm", "show", "enter"]),
  /** confirm: the last two groups of the new key; enter: the whole key */
  key: z.string().max(200).optional(),
  password: z.string().max(200).optional(),
  code: z.string().max(40).optional(),
});

/**
 * The recovery key encrypts every backup and is the only way to read them on another server.
 *   create   makes a new key and shows it; it is used only after `confirm` proves that somebody wrote it down
 *   show     shows the current key again
 *   enter    adds an existing key, e.g. on a new server; it becomes the current key
 * Keys used earlier are kept, so their backups stay restorable.
 */
export const POST = withAuth(async (req, { user }) => {
  const actor = await backupActor(req, user);
  const { action, key, password, code } = await parseBody(req, schema);
  if (currentJob()) throw badRequest("Wait until the running backup or restore has finished");
  const c = await getConfig();
  let ring: Keyring = { active: null, pending: null, keys: {} };
  // an unreadable key ring (AUTH_SECRET was changed) can only be replaced by entering the key again
  try { ring = readKeyring(c); } catch (e) { if (action !== "enter") throw badRequest((e as Error).message); }
  const save = (k: Keyring) => prisma.backupConfig.update({ where: { id: c.id }, data: { keyringEnc: sealKeyring(k), updatedAt: c.updatedAt } });

  if (action === "confirm") {
    const pending = ring.pending ? Buffer.from(ring.keys[ring.pending], "base64") : null;
    if (!pending) throw badRequest("There is no new key to confirm");
    const typed = (key || "").toUpperCase().replace(/[^0-9A-Z]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
    if (typed !== formatRecoveryKey(pending).replace(/-/g, "").slice(-8)) throw badRequest("That does not match the last two groups of the key");
    await save({ ...ring, active: ring.pending, pending: null });
    await audit(user.orgId, user.id, "backup.key_confirmed", "Backup", null, { keyId: ring.pending }, actor);
    return ok({ activeId: ring.pending });
  }

  await requireStepUp(req, user, { password, code }, `backup.key_${action}`);
  if (action === "create") {
    const k = newRecoveryKey(), id = keyIdOf(k);
    const keys = { ...ring.keys };
    if (ring.pending) delete keys[ring.pending]; // never confirmed, so never used
    await save({ ...ring, pending: id, keys: { ...keys, [id]: k.toString("base64") } });
    await audit(user.orgId, user.id, "backup.key_created", "Backup", null, { keyId: id }, actor);
    return ok({ key: formatRecoveryKey(k), keyId: id });
  }
  if (action === "show") {
    if (!ring.active) throw badRequest("There is no recovery key yet");
    await audit(user.orgId, user.id, "backup.key_shown", "Backup", null, { keyId: ring.active }, actor);
    return ok({ key: formatRecoveryKey(Buffer.from(ring.keys[ring.active], "base64")), keyId: ring.active });
  }
  const k = parseRecoveryKey(key || "");
  if (!k) throw badRequest("That is not a complete recovery key. It has 14 groups of 4 characters; check it for typing mistakes.");
  const id = keyIdOf(k);
  await save({ ...ring, active: id, pending: ring.pending === id ? null : ring.pending, keys: { ...ring.keys, [id]: k.toString("base64") } });
  await audit(user.orgId, user.id, "backup.key_entered", "Backup", null, { keyId: id }, actor);
  return ok({ activeId: id });
}, "OWNER");
