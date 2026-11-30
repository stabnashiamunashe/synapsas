import { prisma } from "@/lib/prisma";
import { forbidden, getQuery, ok, withAuth } from "@/lib/api";
import { hasRole } from "@/lib/auth";
import { annualLeaveBalance } from "@/lib/leave";

/**
 * Annual leave balance for the calendar year: entitlement (org setting, default 12 days as on the ZimStat
 * "Application for Annual Leave" form) minus days on approved leave requests, plus days still pending.
 * Counts requests whose template category is LEAVE and whose form carries `daysRequired` (or `days`).
 */
export const GET = withAuth(async (req, { user }) => {
  const q = getQuery(req);
  const userId = q.get("userId") || user.id;
  const year = Number(q.get("year")) || new Date().getFullYear();
  // someone else's balance: supervisors and above, or anyone who is (or was) an approver on that officer's leave, e.g. the Registry clerk who records it
  if (userId !== user.id && !hasRole(user, "SUPERVISOR")) {
    const approver = await prisma.requestApproval.findFirst({ where: { approverId: user.id, request: { orgId: user.orgId, requesterId: userId, template: { category: "LEAVE" } } }, select: { id: true } });
    if (!approver) throw forbidden();
  }
  const b = await annualLeaveBalance(user.orgId, userId, year);
  if (!b) throw forbidden();
  const { managerId: _managerId, ...balance } = b;
  void _managerId;
  return ok(balance);
});
