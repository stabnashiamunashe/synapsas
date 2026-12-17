import { prisma } from "./prisma";
import { ApiError, type AuthedUser, forbidden } from "./api";
import { verifyPassword } from "./auth";
import { parseJson, toJson } from "./json";
import { audit } from "./notify";
import { clientInfo, hashBackupCode, rateLimit } from "./security";
import { verifyTotp } from "./totp";

/**
 * Proves again that the person at the keyboard is the account holder (OWASP ASVS V4.3.3 / V2.8): the password, and a
 * 2FA code when the account has 2FA. Codes are used up here just as they are at sign-in.
 */
export async function requireStepUp(req: Request, user: AuthedUser, proof: { password?: string; code?: string }, purpose: string) {
  if (user.viaApiKey) throw forbidden("Not available to API keys");
  const rl = rateLimit(`stepup:${user.id}`, 6, 15 * 60 * 1000);
  if (!rl.ok) throw new ApiError(429, `Too many attempts. Try again in ${rl.retryAfterSec} seconds.`);
  const u = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  const ctx = clientInfo(req);
  const refuse = async (message: string, code: string) => {
    await audit(u.orgId, u.id, "auth.step_up_failed", "User", u.id, { purpose, code }, ctx);
    throw new ApiError(403, message, { code });
  };
  if (!proof.password || !(await verifyPassword(proof.password, u.passwordHash))) await refuse("Password is incorrect", "PASSWORD");
  if (u.twoFactorEnabled && u.twoFactorSecret) {
    const code = (proof.code || "").trim();
    const totp = verifyTotp(u.twoFactorSecret, code, u.twoFactorLastStep);
    const spare = parseJson<string[]>(u.backupCodes, []);
    const hash = hashBackupCode(code);
    if (totp.ok) await prisma.user.update({ where: { id: u.id }, data: { twoFactorLastStep: totp.step } });
    else if (code && spare.includes(hash)) await prisma.user.update({ where: { id: u.id }, data: { backupCodes: toJson(spare.filter((x) => x !== hash)) } });
    else await refuse("The two-factor code is not valid. Wait for a new code and try again.", "TWO_FACTOR");
  }
  return ctx;
}
