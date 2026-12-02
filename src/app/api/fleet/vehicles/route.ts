import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, getQuery, ok, withAuth } from "@/lib/api";
import { availableVehicles } from "@/lib/fleet";

export const vehicleSchema = z.object({
  registration: z.string().min(2).max(32),
  make: z.string().max(80).optional().nullable(),
  model: z.string().max(80).optional().nullable(),
  type: z.string().max(40).optional(),
  status: z.enum(["AVAILABLE", "IN_USE", "MAINTENANCE", "RETIRED"]).optional(),
  odometer: z.number().int().min(0).optional(),
  departmentId: z.string().optional().nullable(),
  notes: z.string().max(5000).optional().nullable(),
});

/** Vehicles; with ?from=&to= each carries `free` for that window. */
export const GET = withAuth(async (req, { user }) => {
  const q = getQuery(req);
  if (q.get("from") && q.get("to")) return ok(await availableVehicles(user.orgId, new Date(q.get("from")!), new Date(q.get("to")!), q.get("excludeTripId") || undefined));
  const list = await prisma.vehicle.findMany({ where: { orgId: user.orgId }, include: { asset: { select: { id: true, tag: true } }, department: { select: { id: true, name: true } }, trips: { where: { status: { in: ["ASSIGNED", "ONGOING"] }, endsAt: { gte: new Date() } }, orderBy: { startsAt: "asc" }, take: 1, select: { id: true, destination: true, startsAt: true, endsAt: true, status: true } } }, orderBy: { registration: "asc" } });
  return ok(list.map((v) => ({ ...v, nextTrip: v.trips[0] || null, trips: undefined })));
});

/**
 * Vehicles are not created here: a vehicle is first entered in the asset register (category "Vehicle") and sent to
 * fleet management from there (POST /api/assets/{id}/fleet), so every fleet vehicle has an asset record behind it.
 */
export const POST = withAuth(async () => {
  throw badRequest("Add the vehicle in the Asset register first (category Vehicle), then use “Send to fleet” on that asset.");
}, "MANAGER");
