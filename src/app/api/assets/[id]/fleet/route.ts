import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { badRequest, notFound, ok, parseBody, withAuth } from "@/lib/api";
import { audit } from "@/lib/notify";

/** Categories of the asset register that are vehicles and can be sent to fleet management. */
const VEHICLE_CATEGORY = /^(motor )?vehicle$|^motor ?cycle$/i;

const schema = z.object({
  registration: z.string().min(2).max(32),
  type: z.string().max(40).optional(),
  odometer: z.number().int().min(0).optional(),
  notes: z.string().max(5000).optional().nullable(),
});

/**
 * Send a vehicle from the asset register to fleet management. This is the only way a vehicle enters the fleet: it
 * creates the fleet record (registration, type, odometer) linked to the asset, carrying over make, model and the
 * owning structure, and records the hand-over in the asset's history.
 */
export const POST = withAuth(async (req, { params, user }) => {
  const a = await prisma.asset.findFirst({ where: { id: params.id, orgId: user.orgId }, include: { vehicles: { select: { id: true, registration: true } } } });
  if (!a) throw notFound();
  if (!VEHICLE_CATEGORY.test(a.category)) throw badRequest("Only assets in the Vehicle category can be sent to fleet management");
  if (a.vehicles.length) throw badRequest(`This asset is already in the fleet as ${a.vehicles[0].registration}`);
  if (a.status === "LOST" || a.status === "DISPOSED") throw badRequest("A lost or disposed asset cannot be sent to the fleet");
  const body = await parseBody(req, schema);
  const registration = body.registration.toUpperCase().replace(/\s+/g, " ").trim();
  if (await prisma.vehicle.findUnique({ where: { orgId_registration: { orgId: user.orgId, registration } } })) throw badRequest("That registration is already on the fleet list");
  const v = await prisma.vehicle.create({
    data: { orgId: user.orgId, assetId: a.id, registration, make: a.make, model: a.model, type: body.type || "Double cab", status: a.status === "IN_REPAIR" ? "MAINTENANCE" : "AVAILABLE", odometer: body.odometer || 0, departmentId: a.departmentId, notes: body.notes || null },
  });
  await prisma.assetEvent.create({ data: { assetId: a.id, kind: "FLEET", actorId: user.id, note: `Sent to fleet management as ${registration}` } });
  await audit(user.orgId, user.id, "vehicle.created", "Vehicle", v.id, { registration, assetTag: a.tag });
  return ok(v, { status: 201 });
}, "MANAGER");
