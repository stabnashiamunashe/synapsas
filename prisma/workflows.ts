/**
 * The Agency's basic workflows, modelled on its paper forms, shared by the clean install (seed-admin.ts) and the demo
 * workspace (seed.ts):
 *   TSA  Application for Field Duty and Travelling & Subsistence Advance
 *   TSC  Travelling and Subsistence Expense Claim
 *   LV   Application for Leave (Public Service form, Second Schedule s.34)
 *   AL   Application for Annual Leave (off days)
 *   MEMO Internal memo
 *   PR   Purchase request (line items and estimated cost; Finance confirms funds, Procurement buys)
 *   SR   Stores request (items issued from stores)
 *   VR   Vehicle request (approved requests become trip bookings)
 *
 * Approvers are resolved from the organisation, not from named people, so the workflows work on an empty system and
 * route correctly as it is filled in:
 *   - line approvals follow the reporting line Officer -> Supervisor -> Manager -> Director (src/lib/org.ts
 *     lineApprovers): "Supervisor" steps go to the requester's supervisor and are skipped when there is none;
 *     "Head of Section / Office" steps go to their manager, or to the director when there is no manager; the advance
 *     approval goes to their director. The claim's "Supervisor / Team Leader" certification goes to the supervisor,
 *     or the next level up when there is none;
 *   - Finance, Internal Audit and Registry/HR steps go to the structure whose code is FIN, AUD or HRA; the
 *     purchase request's procurement step to PMU and the stores request's issue step to STR;
 *   - the memo's Director General step goes to Directors placed in the structure with code DG;
 *   - while a step resolves to nobody, it goes to `fallbackUserId` (the administrator on a clean install) instead of
 *     being skipped.
 * The demo seed passes real ids (`financeId`, `directorIds`, ...) and gets the same routing it always had.
 */
import type { PrismaClient, WorkflowTemplate } from "@prisma/client";

const j = (v: unknown) => JSON.stringify(v);

export interface WorkflowRefs {
  createdById: string;
  /** receives a step for which nobody can be resolved yet */
  fallbackUserId?: string;
  financeId?: string; auditId?: string; hrId?: string; procurementId?: string; storesId?: string;
  directorIds?: string[]; payerIds?: string[]; dgIds?: string[];
  headFallbackId?: string; leaveFallbackId?: string;
}

export const BASIC_WORKFLOW_PREFIXES = ["TSA", "TSC", "LV", "AL", "MEMO", "PR", "SR", "VR"] as const;
/** The four paper forms the Agency supplied: T&S advance, T&S expense claim, Application for Leave, Annual Leave (off days). */
export const FORM_WORKFLOW_PREFIXES = ["TSA", "TSC", "LV", "AL"] as const;
/** What a clean install gets: the four forms plus the internal memo, the purchase request and the stores request. */
export const STANDARD_WORKFLOW_PREFIXES = [...FORM_WORKFLOW_PREFIXES, "MEMO", "PR", "SR"] as const;
/** Workflows that joined the standard set at a revision: an install seeded before it receives them once. */
export const WORKFLOWS_ADDED_IN: Record<number, readonly string[]> = { 3: ["MEMO", "PR", "SR"] };
/** Bumped when the definitions change, so installs whose seeded workflows were never edited are brought up to date once. */
export const WORKFLOW_REV = 3;

/** A seeded workflow nobody has used or edited since it was created: safe to refresh or remove. */
export function isUntouchedSeed(t: { version: number; counter: number; createdById: string | null; createdAt: Date; updatedAt: Date; _count: { requests: number } }, createdById: string) {
  return t.version === 1 && t.counter === 0 && t.createdById === createdById && t._count.requests === 0 && Math.abs(t.updatedAt.getTime() - t.createdAt.getTime()) < 5000;
}

/**
 * Create the basic workflows that the organisation does not have yet (matched by reference prefix).
 * `only` limits the set (the clean install creates the four paper forms); a prefix left out comes back as null.
 * `refreshUntouched` brings an existing, never used and never edited seeded workflow up to the current definition.
 */
export async function createBasicWorkflows(prisma: PrismaClient, orgId: string, r: WorkflowRefs, opts: { only?: readonly string[]; refreshUntouched?: boolean; createMissing?: boolean; createAlso?: readonly string[] } = {}) {
  const created: string[] = [];
  const refreshed: string[] = [];
  // callers that exclude a prefix with `only` must not use that key of the result
  const LEFT_OUT = null as unknown as WorkflowTemplate;
  const make = async (data: Parameters<PrismaClient["workflowTemplate"]["create"]>[0]["data"] & { prefix: string; name: string }): Promise<WorkflowTemplate> => {
    if (opts.only && !opts.only.includes(data.prefix)) return LEFT_OUT;
    const existing = await prisma.workflowTemplate.findFirst({ where: { orgId, prefix: data.prefix }, include: { _count: { select: { requests: true } } } });
    if (existing) {
      const differs = existing.fields !== data.fields || existing.levels !== data.levels || existing.settings !== data.settings || existing.description !== data.description;
      if (opts.refreshUntouched && differs && isUntouchedSeed(existing, r.createdById)) {
        refreshed.push(data.name);
        return prisma.workflowTemplate.update({ where: { id: existing.id }, data: { name: data.name, description: data.description, category: data.category, icon: data.icon, color: data.color, fields: data.fields, levels: data.levels, settings: data.settings, updatedAt: existing.createdAt } }); // still counts as untouched
      }
      return existing;
    }
    // a later pass only refreshes: a workflow the administrator deleted stays deleted
    if (opts.createMissing === false && !(opts.createAlso || []).includes(data.prefix)) return LEFT_OUT;
    created.push(data.name);
    return prisma.workflowTemplate.create({ data });
  };
  const fb = (specific?: string) => { const id = specific || r.fallbackUserId; return id ? { fallbackUserId: id } : {}; };
  /** a step handled by the people of one structure: the given one, or the structure carrying `code` */
  const dept = (code: string, id?: string) => ({ approverType: "DEPARTMENT", ...(id ? { departmentId: id } : {}), departmentCode: code, minRole: "MEMBER", ...fb() });
  /** named people when the caller has them (demo), otherwise the generic rule with the fallback approver */
  const people = (ids: string[] | undefined, generic: Record<string, unknown>) => (ids?.length ? { approverType: "USER", approverUserIds: ids } : { ...generic, ...fb() });

  const COST_CENTRES = ["ZDHS (USAID)", "MICS (UNICEF)", "Government / Treasury", "Census", "Other donor"];
  const RATES = { bb: 70, supplementary: 20, lunch: 15, dinner: 15, fieldDuty: 10 };

  // 1. Application for Field Duty and Travelling & Subsistence Advance
  const tsAdvance = await make({
      orgId, name: "T&S Advance Application", category: "EXPENSE", prefix: "TSA", icon: "travel", color: "#1414D2", createdById: r.createdById,
      description: "Application for Field Duty and Travelling & Subsistence Advance. Recommended by the Head of Section, certified by Finance, approved by the Director General / Head of Division.",
      fields: j([
        { key: "h1", label: "Section A — Basic information", type: "heading", width: "full" },
        { key: "ecNumber", label: "E.C. / I.D. number", type: "text", required: true, width: "third", placeholder: "e.g. 6118542N" },
        { key: "salaryGrade", label: "Salary grade", type: "text", required: true, width: "third" },
        { key: "section", label: "Section", type: "department", required: true, width: "third", helpText: "The section you are attached to" },
        { key: "destination", label: "Travel to (destination)", type: "text", required: true, width: "half", placeholder: "e.g. Kadoma" },
        { key: "period", label: "Period of travel", type: "daterange", required: true, width: "half" },
        { key: "purpose", label: "Purpose of journey", type: "textarea", required: true, width: "full", placeholder: "e.g. ZDHS report finalisation" },
        { key: "costBorneBy", label: "Cost to be borne by", type: "select", options: COST_CENTRES, required: true, width: "half", helpText: "Funder or vote the advance is charged to. Also choose the matching project above." },
        { key: "h2", label: "Section B — Breakdown of allowance", type: "heading", width: "full" },
        { key: "breakdown", label: "Allowances requested", type: "table", required: true, minRows: 1, totalColumn: "total", width: "full", columns: [
          { key: "item", label: "Item", type: "select", options: ["Bed & Breakfast", "Supplementary", "Lunch", "Dinner", "Field duty", "Other expenses"], required: true, width: 170 },
          { key: "unit", label: "Nights / days", type: "select", options: ["Nights", "Days", "Item"], required: true, width: 110 },
          { key: "number", label: "No.", type: "number", required: true, width: 80 },
          { key: "rate", label: "Rate (USD)", type: "currency", required: true, width: 110 },
          { key: "total", label: "Total (USD)", type: "computed", formula: "number * rate", sum: true, width: 120 },
        ], helpText: `Standard rates: Bed & Breakfast ${RATES.bb}/night, Supplementary ${RATES.supplementary}/day, Lunch ${RATES.lunch}, Dinner ${RATES.dinner}, Field duty ${RATES.fieldDuty}/day.` },
        { key: "h3", label: "Section C — Declaration by applicant", type: "heading", width: "full" },
        { key: "declaration", label: "I undertake to clear this advance by production of receipts, claim form, air tickets and pay back remaining balance in local or foreign currency (in case of foreign travel) immediately on my return. I understand that should I fail to clear this advance within 10 days after my return, the Finance Section shall automatically recover this from my salary and / or my other immediate payments in terms of the Agency's Policies.", type: "checkbox", required: true, width: "full" },
      ]),
      levels: j([
        { id: "l1", order: 1, name: "Recommended by Head of Section", description: "Recommend / not recommend the application.", approverType: "LINE_ROLE", approverRole: "MANAGER", orAbove: true, mode: "ANY", slaHours: 24, allowDelegate: true, allowReturn: true, skipIfRequester: true, ...fb(r.headFallbackId) },
        { id: "l2", order: 2, name: "Finance Section certification", description: "Certify the officer's advance account balance (state the balance in your comment).", ...dept("FIN", r.financeId), mode: "ANY", slaHours: 48, allowDelegate: false, allowReturn: true, requireComment: true, returnTo: 1 },
        { id: "l3", order: 3, name: "Advance approval — Director General / Head of Division / Province", description: "On the basis of the certification above the advance is approved / not approved.", ...people(r.directorIds, { approverType: "LINE_ROLE", approverRole: "DIRECTOR" }), mode: "ANY", slaHours: 72, allowDelegate: true, allowReturn: true, requireComment: false },
        { id: "l4", order: 4, name: "Disbursement by Finance", description: "Pay out the advance and record it against the officer's advance account.", ...dept("FIN", r.financeId), mode: "ANY", slaHours: 72, allowDelegate: false, allowReturn: false },
      ]),
      settings: j({ titleTemplate: "T&S advance: {{destination}}", allowAttachments: true, allowRequesterCancel: true, costField: "breakdownTotal", requireProject: true, dueInDays: 7, advances: "open" }),
  });

  // 2. Travelling and Subsistence Expense Claim Form
  const tsClaim = await make({
      orgId, name: "T&S Expense Claim", category: "EXPENSE", prefix: "TSC", icon: "receipt", color: "#D7262D", createdById: r.createdById,
      description: "Travelling and Subsistence Expense Claim. Certified by the Supervisor/Team Leader, checked and passed for payment by Finance, examined by Internal Audit.",
      fields: j([
        { key: "h1", label: "Claimant", type: "heading", width: "full" },
        { key: "ecNumber", label: "E.C. / I.D. number", type: "text", required: true, width: "third" },
        { key: "vendorNumber", label: "Vendor number", type: "text", width: "third" },
        { key: "cellPhone", label: "Cell phone number", type: "text", required: true, width: "third" },
        { key: "physicalAddress", label: "Physical address", type: "text", required: true, width: "full" },
        { key: "stationedAt", label: "Stationed at", type: "text", required: true, width: "half", defaultValue: "Head Office" },
        { key: "period", label: "Period covered by claim", type: "daterange", required: true, width: "half" },
        { key: "campingEquipment", label: "Camping equipment", type: "select", options: ["Not been with camping equipment", "Been with camping equipment"], required: true, width: "half" },
        { key: "fundedBy", label: "Cost centre / funder", type: "select", options: COST_CENTRES, required: true, width: "half" },
        { key: "h2", label: "Journeys and subsistence (one row per day)", type: "heading", width: "full" },
        { key: "itinerary", label: "Daily itinerary", type: "table", required: true, minRows: 1, totalColumn: "total", width: "full", columns: [
          { key: "date", label: "Date", type: "date", required: true, width: 120 },
          { key: "route", label: "Place from / to", type: "text", required: true, width: 160 },
          { key: "depart", label: "Dep.", type: "text", width: 70 },
          { key: "arrive", label: "Arr.", type: "text", width: 70 },
          { key: "days", label: "Days/hrs", type: "number", width: 80 },
          { key: "fieldDuty", label: "Field duty", type: "currency", width: 100 },
          { key: "breakfast", label: "Breakfast", type: "currency", width: 100 },
          { key: "lunch", label: "Lunch", type: "currency", width: 90 },
          { key: "dinner", label: "Dinner", type: "currency", width: 90 },
          { key: "accommodation", label: "Accommodation", type: "currency", width: 120 },
          { key: "transport", label: "Transport", type: "currency", width: 100 },
          { key: "supplementary", label: "Supplementary", type: "currency", width: 120 },
          { key: "other", label: "Other (toll, visa…)", type: "currency", width: 120 },
          { key: "total", label: "Total", type: "computed", formula: "fieldDuty + breakfast + lunch + dinner + accommodation + transport + supplementary + other", sum: true, width: 110 },
          { key: "accommodationType", label: "Accommodation", type: "select", options: ["GVT", "Private", "Hotel", "Field camp"], width: 120 },
        ], helpText: "State the purpose of each journey, mode of transport other than own vehicle, and class of accommodation in the Purpose field below." },
        { key: "purpose", label: "Purpose of the journey(s), mode of transport and class of accommodation", type: "textarea", required: true, width: "full" },
        { key: "h3", label: "Use of own vehicle", type: "heading", width: "full" },
        { key: "ownVehicle", label: "Own vehicle used", type: "checkbox", width: "third" },
        { key: "vehicleReg", label: "Vehicle registration number", type: "text", width: "third", visibleWhen: { field: "ownVehicle", op: "eq", value: true } },
        { key: "vehicleKm", label: "Distance (km)", type: "number", width: "third", visibleWhen: { field: "ownVehicle", op: "eq", value: true } },
        { key: "vehicleRate", label: "Rate per km (USD)", type: "currency", width: "third", visibleWhen: { field: "ownVehicle", op: "eq", value: true } },
        { key: "vehicleAllowance", label: "Allowance for use of own vehicle (km × rate, USD)", type: "currency", width: "third", visibleWhen: { field: "ownVehicle", op: "eq", value: true } },
        { key: "h4", label: "Advances received in respect of this claim", type: "heading", width: "full" },
        { key: "advances", label: "Advances received", type: "table", minRows: 0, totalColumn: "amount", width: "full", columns: [
          { key: "date", label: "Date", type: "date", width: 130 },
          { key: "where", label: "Where received", type: "text", width: 200 },
          { key: "reference", label: "Advance reference (TSA-…)", type: "text", width: 160 },
          { key: "amount", label: "Amount (USD)", type: "currency", required: true, sum: true, width: 130 },
        ] },
        { key: "otherExpenses", label: "Other expenses not listed above (USD)", type: "currency", width: "half" },
        { key: "certify", label: "I certify that the journeys stated were undertaken for the purposes stated and that this is a true claim for allowances and refunds payable to me in terms of the ZIMSTAT (Travelling and Subsistence) Regulations.", type: "checkbox", required: true, width: "full" },
      ]),
      levels: j([
        { id: "c1", order: 1, name: "Certified correct — Supervisor / Team Leader", description: "Certify that the journeys stated were undertaken for the purposes stated.", approverType: "LINE_ROLE", approverRole: "SUPERVISOR", orAbove: true, mode: "ANY", slaHours: 48, allowDelegate: true, allowReturn: true, skipIfRequester: true },
        { id: "c2", order: 2, name: "Checked / certified not previously paid — Accounts", description: "Check arithmetic, receipts, advances deducted and that the claim has not been paid before. Enter the appropriation (cost centre, GL, project) in your comment.", ...dept("FIN", r.financeId), mode: "ANY", slaHours: 72, allowReturn: true, requireComment: true, returnTo: 1 },
        { id: "c3", order: 3, name: "Passed for payment — Accountant / Deputy Director", ...people(r.payerIds, { approverType: "DEPARTMENT", departmentCode: "FIN", minRole: "MANAGER" }), mode: "ANY", slaHours: 72, allowDelegate: true, allowReturn: true, requireComment: true },
        { id: "c4", order: 4, name: "Examined — Internal Audit", description: "Post-payment examination. Comment on any exceptions.", ...dept("AUD", r.auditId), mode: "ANY", slaHours: 168, allowDelegate: false, allowReturn: true, returnTo: 2 },
      ]),
      settings: j({ titleTemplate: "T&S claim: {{period}}", allowAttachments: true, requireAttachment: true, allowRequesterCancel: true, costField: "itineraryTotal", requireProject: true, dueInDays: 14, advances: "clear" }),
  });

  // 3. Application for Leave (Public Service form)
  const leave = await make({
      orgId, name: "Application for Leave", category: "LEAVE", prefix: "LV", icon: "clipboard", color: "#2F855A", createdById: r.createdById,
      description: "Public Service Application for Leave (Second Schedule, s.34): vacation, sick, annual, special, without pay, urgent private affairs. Recommended by the supervisor, approved by the Head of Section, recorded by Registry.",
      fields: j([
        { key: "employeeCode", label: "Employee code number", type: "text", required: true, width: "third", helpText: "If the E.C. number or check digit is incorrect the form is rejected." },
        { key: "checkDigit", label: "Check digit", type: "text", required: true, width: "third" },
        { key: "station", label: "Station", type: "text", required: true, width: "third", defaultValue: "Head Office, Harare" },
        { key: "leaveType", label: "Type of leave", type: "select", options: ["Vacation", "Sick", "Annual", "Special", "Without pay", "Urgent private affairs"], required: true, width: "half" },
        { key: "dates", label: "From / to (inclusive)", type: "daterange", required: true, width: "half" },
        { key: "daysRequired", label: "Number of days", type: "number", required: true, min: 0.5, width: "third", helpText: "Working days. Sick leave over three consecutive working days requires a medical certificate (attach it)." },
        { key: "advanceOfSalary", label: "Advance of salary requested", type: "checkbox", width: "third", helpText: "Applications for advances of salary must reach the Salary Service Bureau at least six weeks before the leave starts." },
        { key: "advanceMonths", label: "Number of months' advance", type: "number", width: "third", visibleWhen: { field: "advanceOfSalary", op: "eq", value: true } },
        { key: "vacatingAccommodation", label: "I will be vacating Government accommodation", type: "checkbox", width: "half" },
        { key: "accommodationDates", label: "Accommodation vacated from / to", type: "daterange", width: "half", visibleWhen: { field: "vacatingAccommodation", op: "eq", value: true } },
        { key: "amended", label: "Amended / cancelled form (state original dates)", type: "text", width: "full", placeholder: "AMENDED/CANCELLED. ORIGINAL DATES WERE … TO …" },
        { key: "deptStationCode", label: "Dept. & Stn. code no.", type: "text", width: "half", helpText: "As on your payslip, if known." },
        { key: "addressOnLeave", label: "Address while on leave", type: "text", width: "half" },
        { key: "notes", label: "Handover notes / contact while away", type: "textarea", width: "full" },
      ]),
      levels: j([
        { id: "v1", order: 1, name: "Recommended — Supervisor", approverType: "LINE_ROLE", approverRole: "SUPERVISOR", mode: "ANY", slaHours: 48, allowDelegate: true, allowReturn: true, skipIfRequester: true },
        { id: "v2", order: 2, name: "Approved — Head of Section / Office", approverType: "LINE_ROLE", approverRole: "MANAGER", orAbove: true, mode: "ANY", slaHours: 72, allowDelegate: true, allowReturn: true, skipIfRequester: true, ...fb(r.leaveFallbackId) },
        { id: "v3", order: 3, name: "Recorded and filed — Registry / HR", description: "Record the leave, update the leave register and file the form.", ...dept("HRA", r.hrId), mode: "ANY", slaHours: 72, allowDelegate: false, allowReturn: false },
      ]),
      settings: j({ titleTemplate: "{{leaveType}} leave: {{daysRequired}} days", allowAttachments: true, allowRequesterCancel: true, costField: "none" }),
  });

  // 4. Application for Annual Leave (off days)
  const annual = await make({
      orgId, name: "Application for Annual Leave (off days)", category: "LEAVE", prefix: "AL", icon: "leave", color: "#F0A020", createdById: r.createdById,
      description: "Annual leave / off days against the 12-day yearly entitlement. Recommended by the supervisor, approved by the Head of Office, recorded and filed by Registry/Admin. The officer's balance is shown on the request.",
      fields: j([
        { key: "leaveType", label: "Type", type: "select", options: ["Annual (off days)"], required: true, width: "third", defaultValue: "Annual (off days)" },
        { key: "daysRequired", label: "Number of days required", type: "number", required: true, min: 0.5, width: "third" },
        { key: "dates", label: "On / from — to (both dates inclusive)", type: "daterange", required: true, width: "third" },
        { key: "notes", label: "Notes", type: "textarea", width: "full", helpText: "N.B. If annual leave is taken in conjunction with vacation leave, any Saturday, Sunday or public holiday falling within the leave period must be included. If more than six working days are taken at any one time the above days must also be included." },
      ]),
      levels: j([
        { id: "a1", order: 1, name: "Recommended — Supervisor", approverType: "LINE_ROLE", approverRole: "SUPERVISOR", mode: "ANY", slaHours: 48, allowDelegate: true, allowReturn: true, skipIfRequester: true },
        { id: "a2", order: 2, name: "Approved — Head of Office", approverType: "LINE_ROLE", approverRole: "MANAGER", orAbove: true, mode: "ANY", slaHours: 72, allowDelegate: true, allowReturn: true, skipIfRequester: true, ...fb(r.leaveFallbackId) },
        { id: "a3", order: 3, name: "Recorded and filed — Registry / Admin", description: "Update the officer's leave record. On approval the balance note (days taken and days left out of the year's entitlement) goes to the officer, with a copy to the supervisor.", ...dept("HRA", r.hrId), mode: "ANY", slaHours: 72, allowDelegate: false, allowReturn: false },
      ]),
      settings: j({ titleTemplate: "Annual leave: {{daysRequired}} days", allowAttachments: false, allowRequesterCancel: true, costField: "none" }),
  });

  // 5. Internal memo (general purpose)
  const memo = await make({
      orgId, name: "Internal memo", category: "MEMO", prefix: "MEMO", icon: "memo", color: "#722ed1", createdById: r.createdById,
      description: "Write an internal memo and send it up the line: approved by the Head of Section, and by the Director General when marked for the Directorate. The reference number is the memo number.",
      fields: j([
        { key: "to", label: "To", type: "text", required: true, width: "half" },
        { key: "through", label: "Through (if any)", type: "text", width: "half" },
        { key: "subject", label: "Subject", type: "text", required: true, width: "full" },
        { key: "body", label: "Memo", type: "richtext", required: true, width: "full" },
        { key: "forDirectorate", label: "Requires Director General's approval", type: "checkbox", width: "half" },
      ]),
      levels: j([
        { id: "m1", order: 1, name: "Head of Section", approverType: "LINE_ROLE", approverRole: "MANAGER", orAbove: true, mode: "ANY", slaHours: 48, allowDelegate: true, allowReturn: true, skipIfRequester: true, ...fb(r.headFallbackId) },
        { id: "m2", order: 2, name: "Director General", ...people(r.dgIds, { approverType: "DEPARTMENT", departmentCode: "DG", minRole: "DIRECTOR" }), mode: "ANY", slaHours: 72, allowDelegate: true, allowReturn: true, condition: { field: "forDirectorate", op: "eq", value: true } },
      ]),
      settings: j({ titleTemplate: "Memo: {{subject}}", allowAttachments: true, costField: "none" }),
  });

  // 5b. Purchase request: goods or services to be bought (from the original purchase requisition, in ZIMSTAT's line)
  const purchase = await make({
      orgId, name: "Purchase request", category: "REQUISITION", prefix: "PR", icon: "cart", color: "#13c2c2", createdById: r.createdById,
      description: "Request the purchase of goods or services, with line items and estimated cost. Recommended by the supervisor, approved by the Head of Section, funds confirmed by Finance, authorised by the Director, then handled by Procurement.",
      fields: j([
        { key: "subject", label: "What is being requested", type: "text", required: true, width: "full", placeholder: "e.g. Toner cartridges for the Provincial Office printers" },
        { key: "purpose", label: "Purpose / justification", type: "textarea", required: true, width: "full" },
        { key: "neededBy", label: "Needed by", type: "date", width: "third" },
        { key: "costBorneBy", label: "Cost to be borne by", type: "select", options: COST_CENTRES, required: true, width: "third" },
        { key: "deliverTo", label: "Deliver to", type: "text", width: "third", placeholder: "Office / station" },
        { key: "items", label: "Items required", type: "table", required: true, minRows: 1, totalColumn: "total", width: "full", columns: [
          { key: "description", label: "Description / specification", type: "text", required: true, width: 280 },
          { key: "unit", label: "Unit", type: "text", width: 90 },
          { key: "quantity", label: "Qty", type: "number", required: true, width: 90 },
          { key: "unitPrice", label: "Est. unit price (USD)", type: "currency", required: true, width: 150 },
          { key: "total", label: "Est. total (USD)", type: "computed", formula: "quantity * unitPrice", sum: true, width: 140 },
        ] },
        { key: "supplier", label: "Suggested supplier (if any)", type: "text", width: "half" },
        { key: "budgetLine", label: "Budget line / vote", type: "text", width: "half" },
      ]),
      levels: j([
        { id: "p1", order: 1, name: "Recommended — Supervisor", approverType: "LINE_ROLE", approverRole: "SUPERVISOR", mode: "ANY", slaHours: 24, allowDelegate: true, allowReturn: true, skipIfRequester: true },
        { id: "p2", order: 2, name: "Approved — Head of Section", approverType: "LINE_ROLE", approverRole: "MANAGER", orAbove: true, mode: "ANY", slaHours: 48, allowDelegate: true, allowReturn: true, skipIfRequester: true, ...fb(r.headFallbackId) },
        { id: "p3", order: 3, name: "Funds confirmed — Finance", description: "Confirm that funds are available on the stated budget line or project (state the balance in your comment).", ...dept("FIN", r.financeId), mode: "ANY", slaHours: 48, allowDelegate: false, allowReturn: true, requireComment: true, returnTo: 2 },
        { id: "p4", order: 4, name: "Authorised — Director", ...people(r.directorIds, { approverType: "LINE_ROLE", approverRole: "DIRECTOR" }), mode: "ANY", slaHours: 72, allowDelegate: true, allowReturn: true },
        { id: "p5", order: 5, name: "Procurement", description: "Source quotations and raise the order in line with the procurement regulations. Record the order or tender number in your comment.", ...dept("PMU", r.procurementId), mode: "ANY", slaHours: 120, allowDelegate: false, allowReturn: true, requireComment: true, returnTo: 2 },
      ]),
      settings: j({ titleTemplate: "Purchase: {{subject}}", allowAttachments: true, allowRequesterCancel: true, costField: "itemsTotal", requireProject: false, dueInDays: 14 }),
  });

  // 5c. Stores request: items issued from stores (stationery, consumables, field materials)
  const stores = await make({
      orgId, name: "Stores request", category: "REQUISITION", prefix: "SR", icon: "container", color: "#d48806", createdById: r.createdById,
      description: "Request items held in stores: stationery, consumables, field materials. Recommended by the supervisor, authorised by the Head of Section, issued by Stores.",
      fields: j([
        { key: "subject", label: "Required for", type: "text", required: true, width: "half", placeholder: "e.g. MICS field teams, office use" },
        { key: "neededBy", label: "Needed by", type: "date", width: "half" },
        { key: "items", label: "Items requested", type: "table", required: true, minRows: 1, width: "full", columns: [
          { key: "description", label: "Item", type: "text", required: true, width: 320 },
          { key: "unit", label: "Unit (ream, box, each…)", type: "text", width: 170 },
          { key: "quantity", label: "Quantity requested", type: "number", required: true, width: 160 },
        ] },
        { key: "collectedBy", label: "To be collected by", type: "text", width: "half" },
        { key: "notes", label: "Notes", type: "textarea", width: "half" },
      ]),
      levels: j([
        { id: "s1", order: 1, name: "Recommended — Supervisor", approverType: "LINE_ROLE", approverRole: "SUPERVISOR", mode: "ANY", slaHours: 24, allowDelegate: true, allowReturn: true, skipIfRequester: true },
        { id: "s2", order: 2, name: "Authorised — Head of Section", approverType: "LINE_ROLE", approverRole: "MANAGER", orAbove: true, mode: "ANY", slaHours: 48, allowDelegate: true, allowReturn: true, skipIfRequester: true, ...fb(r.headFallbackId) },
        { id: "s3", order: 3, name: "Issued — Stores", description: "Issue the items and record the quantities issued and the issue voucher number in your comment. Return the request when items are out of stock.", ...dept("STR", r.storesId), mode: "ANY", slaHours: 72, allowDelegate: false, allowReturn: true, requireComment: true, returnTo: 2 },
      ]),
      settings: j({ titleTemplate: "Stores: {{subject}}", allowAttachments: false, allowRequesterCancel: true, costField: "none" }),
  });

  // 6. Vehicle request (fleet): approved requests become trip bookings for the transport office
  const vehicleReq = await make({
      orgId, name: "Vehicle request", category: "OTHER", prefix: "VR", icon: "vehicle", color: "#0e7490", createdById: r.createdById,
      description: "Request an Agency vehicle for official travel. Approved by the Head of Section, then the transport office assigns a vehicle and driver on the Fleet page.",
      fields: j([
        { key: "destination", label: "Destination", type: "text", required: true, width: "half" },
        { key: "dates", label: "Travel dates (from – to)", type: "daterange", required: true, width: "half" },
        { key: "purpose", label: "Purpose of travel", type: "textarea", required: true, width: "full" },
        { key: "passengers", label: "Number of passengers (incl. driver)", type: "number", required: true, min: 1, max: 60, width: "half" },
        { key: "needsDriver", label: "Driver required", type: "checkbox", width: "half" },
        { key: "equipment", label: "Equipment / load to carry", type: "text", width: "full" },
      ]),
      levels: j([
        { id: "v1", order: 1, name: "Approved — Head of Section", approverType: "LINE_ROLE", approverRole: "MANAGER", orAbove: true, mode: "ANY", slaHours: 24, allowDelegate: true, allowReturn: true, skipIfRequester: true, ...fb(r.headFallbackId) },
        { id: "v2", order: 2, name: "Vehicle availability confirmed — Administration (transport)", description: "Confirm a vehicle can be made available; the booking is created automatically on approval.", ...dept("HRA", r.hrId), mode: "ANY", slaHours: 24, allowDelegate: false, allowReturn: true },
      ]),
      settings: j({ titleTemplate: "Vehicle: {{destination}}", allowAttachments: true, allowRequesterCancel: true, costField: "none", requireProject: false, createsTrip: true }),
  });

  return { tsAdvance, tsClaim, leave, annual, memo, purchase, stores, vehicleReq, created, refreshed };
}
