// Reference numbers (server): every document draws its number here, so one pattern governs them all.
// Requests (per workflow prefix), service-desk cases (ZS, DR, VR, TK…), assets, vehicle trips and notices.
// The running number lives in ReferenceCounter, one row per prefix and period, so issuing is a single atomic increment.
import { prisma } from "./prisma";
import { parseJson } from "./json";
import { numberingOf, renderReference, splitAtSeq, type NumberingSettings } from "./numberingFormat";

export type DocKind = "REQUEST" | "CASE" | "ASSET" | "TRIP" | "NOTICE";

export async function numberingSettings(orgId: string) {
  const org = await prisma.organization.findUnique({ where: { id: orgId }, select: { settings: true } });
  return numberingOf(parseJson<{ numbering?: NumberingSettings }>(org?.settings || "{}", {}).numbering);
}

/** References of this kind that start with `head`, newest first (to continue after numbers issued before the counter existed). */
async function issued(orgId: string, kind: DocKind, head: string): Promise<string[]> {
  const take = 400;
  switch (kind) {
    case "REQUEST": return (await prisma.request.findMany({ where: { orgId, referenceNo: { startsWith: head } }, select: { referenceNo: true }, orderBy: { createdAt: "desc" }, take })).map((r) => r.referenceNo);
    case "CASE": return (await prisma.case.findMany({ where: { orgId, referenceNo: { startsWith: head } }, select: { referenceNo: true }, orderBy: { createdAt: "desc" }, take })).map((r) => r.referenceNo);
    case "ASSET": return (await prisma.asset.findMany({ where: { orgId, tag: { startsWith: head } }, select: { tag: true }, orderBy: { createdAt: "desc" }, take })).map((r) => r.tag);
    case "TRIP": return (await prisma.vehicleTrip.findMany({ where: { orgId, referenceNo: { startsWith: head } }, select: { referenceNo: true }, orderBy: { createdAt: "desc" }, take })).map((r) => r.referenceNo || "");
    case "NOTICE": return (await prisma.notice.findMany({ where: { orgId, referenceNo: { startsWith: head } }, select: { referenceNo: true }, orderBy: { createdAt: "desc" }, take })).map((r) => r.referenceNo || "");
  }
}

async function taken(orgId: string, kind: DocKind, ref: string): Promise<boolean> {
  switch (kind) {
    case "REQUEST": return !!(await prisma.request.findFirst({ where: { orgId, referenceNo: ref }, select: { id: true } }));
    case "CASE": return !!(await prisma.case.findFirst({ where: { referenceNo: ref }, select: { id: true } })); // unique across the table
    case "ASSET": return !!(await prisma.asset.findFirst({ where: { orgId, tag: ref }, select: { id: true } }));
    case "TRIP": return !!(await prisma.vehicleTrip.findFirst({ where: { orgId, referenceNo: ref }, select: { id: true } }));
    case "NOTICE": return !!(await prisma.notice.findFirst({ where: { orgId, referenceNo: ref }, select: { id: true } }));
  }
}

/**
 * The next reference for a document. `prefix` is required for requests (the workflow's prefix) and cases; assets,
 * trips and notices use the prefix configured under Settings → Organisation → Reference numbers.
 * Never returns a reference that already exists: the first number for a prefix continues after the highest one
 * already issued in the current format, and a clash (for example after the pattern was changed) moves on to the next.
 */
export async function nextReference(orgId: string, kind: DocKind, prefix?: string | null, at = new Date()): Promise<string> {
  const s = await numberingSettings(orgId);
  const p = (prefix || (kind === "ASSET" ? s.prefixes.asset : kind === "TRIP" ? s.prefixes.trip : kind === "NOTICE" ? s.prefixes.notice : "REF")).toUpperCase();
  const key = `${p}|${s.reset === "NEVER" ? "ALL" : at.getFullYear()}`.slice(0, 120);
  const where = { orgId_key: { orgId, key } };
  if (!(await prisma.referenceCounter.findUnique({ where }))) {
    const { head, tail } = splitAtSeq(s.pattern, p, at);
    let floor = 0;
    for (const ref of await issued(orgId, kind, head)) {
      const mid = ref.slice(head.length, tail ? ref.length - tail.length : undefined);
      if ((!tail || ref.endsWith(tail)) && /^\d{1,9}$/.test(mid)) floor = Math.max(floor, Number(mid));
    }
    // another request may create the row at the same moment: that one wins, and both go on to increment it
    await prisma.referenceCounter.create({ data: { orgId, key, value: floor } }).catch(() => undefined);
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    const row = await prisma.referenceCounter.update({ where, data: { value: { increment: 1 } } });
    const ref = renderReference(s.pattern, p, row.value, at);
    if (!(await taken(orgId, kind, ref))) return ref;
  }
  throw new Error(`Could not allocate a reference for ${p}`);
}
