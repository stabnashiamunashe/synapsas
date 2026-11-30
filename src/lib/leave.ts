// Annual leave balance and the note the "Application for Annual Leave" form ends with:
// "Mr/Mrs/Ms … note that out of 12 days annual leave you were allocated this year, you have taken … days to date and
//  you are left with a balance of … days.   cc Supervisor"
import { prisma } from "./prisma";
import { parseJson } from "./json";
import { notify } from "./notify";
import type { OrgSettings } from "./types";

const daysOf = (data: string) => {
  const d = parseJson<Record<string, unknown>>(data, {});
  const n = Number(d.daysRequired ?? d.days ?? d.numberOfDays);
  return Number.isFinite(n) && n > 0 ? n : 0;
};
/** Only annual / vacation-type leave counts against the yearly entitlement; sick, special and unpaid leave do not. */
const countsAsAnnual = (data: string) => {
  const t = String(parseJson<Record<string, unknown>>(data, {}).leaveType || "Annual").toLowerCase();
  return t.includes("annual") || t.includes("vacation") || t.includes("off");
};

/**
 * Balance for the calendar year: entitlement (organisation setting, 12 days on the ZIMSTAT form) minus days on approved
 * leave requests; pending days are reported separately. Counts requests of LEAVE workflows that carry a number of days.
 */
export async function annualLeaveBalance(orgId: string, userId: string, year = new Date().getFullYear()) {
  const [org, target, requests] = await Promise.all([
    prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } }),
    prisma.user.findFirst({ where: { id: userId, orgId }, select: { id: true, name: true, managerId: true } }),
    prisma.request.findMany({
      where: { orgId, requesterId: userId, status: { in: ["APPROVED", "PENDING"] }, template: { category: "LEAVE" }, submittedAt: { gte: new Date(Date.UTC(year, 0, 1)), lt: new Date(Date.UTC(year + 1, 0, 1)) } },
      select: { id: true, referenceNo: true, status: true, data: true, title: true, submittedAt: true },
      orderBy: { submittedAt: "desc" },
    }),
  ]);
  if (!target) return null;
  const entitlement = parseJson<OrgSettings>(org?.settings || "{}", {}).annualLeaveDays ?? 12;
  const annual = requests.filter((r) => countsAsAnnual(r.data));
  const taken = annual.filter((r) => r.status === "APPROVED").reduce((s, r) => s + daysOf(r.data), 0);
  const pending = annual.filter((r) => r.status === "PENDING").reduce((s, r) => s + daysOf(r.data), 0);
  return {
    userId: target.id, name: target.name, managerId: target.managerId, year, entitlement, taken, pending,
    remaining: Math.max(0, entitlement - taken), availableAfterPending: Math.max(0, entitlement - taken - pending),
    requests: annual.map((r) => ({ id: r.id, referenceNo: r.referenceNo, title: r.title, status: r.status, days: daysOf(r.data), submittedAt: r.submittedAt })),
  };
}

/** When annual leave is finally approved, send the balance note to the officer and copy the supervisor (line manager). */
export async function onLeaveApproved(requestId: string) {
  const r = await prisma.request.findUnique({ where: { id: requestId }, select: { id: true, orgId: true, referenceNo: true, requesterId: true, data: true, status: true, template: { select: { category: true } } } });
  if (!r || r.status !== "APPROVED" || r.template.category !== "LEAVE" || !countsAsAnnual(r.data)) return;
  const b = await annualLeaveBalance(r.orgId, r.requesterId);
  if (!b) return;
  const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;
  await notify(r.orgId, [r.requesterId], {
    title: `${r.referenceNo}: your annual leave balance`,
    body: `Note that out of ${plural(b.entitlement)} annual leave you were allocated this year, you have taken ${plural(b.taken)} to date and you are left with a balance of ${plural(b.remaining)}.`,
    link: `/app/requests/${r.id}`, type: "INFO",
  });
  if (b.managerId && b.managerId !== r.requesterId) {
    await notify(r.orgId, [b.managerId], {
      title: `${r.referenceNo}: leave approved for ${b.name} (copy to supervisor)`,
      body: `Out of ${plural(b.entitlement)} annual leave allocated this year, ${b.name} has taken ${plural(b.taken)} to date and is left with a balance of ${plural(b.remaining)}.`,
      link: `/app/requests/${r.id}`, type: "INFO",
    });
  }
}
