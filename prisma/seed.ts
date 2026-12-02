/*
 * ZimStat (Zimbabwe National Statistics Agency) single-organisation seed.
 * Creates the agency, its sections, demo officers, and the four workflows modelled on the Agency's paper forms:
 *   1. Application for Field Duty and Travelling & Subsistence Advance
 *   2. Travelling and Subsistence Expense Claim Form
 *   3. Application for Leave (Public Service form, Second Schedule s.34)
 *   4. Application for Annual Leave (off days, 12-day entitlement)
 * All names here are fictional. Password for every demo account: Password123!
 */
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { applyChatbotSeed } from "./seed-chatbot";
import { createBasicWorkflows } from "./workflows";

const prisma = new PrismaClient();
const j = (v: unknown) => JSON.stringify(v);

const HOLIDAY_YEAR = new Date().getFullYear();
const HOLIDAYS = [
  [`${HOLIDAY_YEAR}-01-01`, "New Year's Day"], [`${HOLIDAY_YEAR}-02-21`, "Robert Gabriel Mugabe National Youth Day"], [`${HOLIDAY_YEAR}-04-18`, "Independence Day"],
  [`${HOLIDAY_YEAR}-05-01`, "Workers' Day"], [`${HOLIDAY_YEAR}-05-25`, "Africa Day"], [`${HOLIDAY_YEAR}-08-11`, "Heroes' Day"], [`${HOLIDAY_YEAR}-08-12`, "Defence Forces Day"],
  [`${HOLIDAY_YEAR}-12-22`, "Unity Day"], [`${HOLIDAY_YEAR}-12-25`, "Christmas Day"], [`${HOLIDAY_YEAR}-12-26`, "Boxing Day"],
].map(([date, name]) => ({ date, name }));

async function main() {
  const existing = await prisma.organization.findUnique({ where: { slug: "zimstat" } });
  if (existing) {
    console.log("ZimStat organisation already exists, skipping seed.");
    return;
  }
  const pw = await bcrypt.hash("Password123!", 10);

  const org = await prisma.organization.create({
    data: {
      name: "Zimbabwe National Statistics Agency",
      slug: "zimstat",
      plan: "ENTERPRISE",
      planStatus: "ACTIVE",
      onboardingCompletedAt: new Date(),
      billingEmail: "ict@zimstat.co.zw",
      branding: j({
        productName: "ZimStat Approvals", primaryColor: "#1414D2", sidebarTheme: "dark", borderRadius: 0,
        logoUrl: "/brand/zimstat-logo.png", loginTagline: "Travelling & subsistence, leave and internal approvals",
        footerText: "© Zimbabwe National Statistics Agency · 20th Floor, Kaguvi Building, Harare", hideVendorBranding: true, supportEmail: "ict@zimstat.co.zw",
      }),
      settings: j({ currency: "USD", timezone: "Africa/Harare", requireCommentOnReject: true, allowSelfApproval: false, emailNotifications: true, annualLeaveDays: 12, sessionHours: 8, lockoutThreshold: 5, publicHolidays: HOLIDAYS }),
    },
  });

  const mk = (email: string, name: string, role: string, jobTitle: string) =>
    prisma.user.create({ data: { orgId: org.id, email, name, role, jobTitle, passwordHash: pw, emailVerifiedAt: new Date() } });

  // --- People (fictional) ---
  const ict = await mk("ict.admin@zimstat.co.zw", "Tendai Moyo", "OWNER", "ICT Systems Administrator");
  const dg = await mk("dg@zimstat.co.zw", "Dr. Rufaro Chikwanha", "ADMIN", "Director General");
  const dirFinance = await mk("director.finance@zimstat.co.zw", "Nyasha Dube", "ADMIN", "Director, Finance & Administration");
  const accountant = await mk("accountant@zimstat.co.zw", "Farai Ncube", "MANAGER", "Accountant");
  const cashier = await mk("finance.officer@zimstat.co.zw", "Rudo Mutasa", "MEMBER", "Finance Officer (Advances)");
  const hrHead = await mk("hr.head@zimstat.co.zw", "Chipo Mlambo", "MANAGER", "Head of Human Resources");
  const registry = await mk("registry@zimstat.co.zw", "Blessing Sibanda", "MEMBER", "Registry Clerk");
  const auditor = await mk("internal.audit@zimstat.co.zw", "Tapiwa Gumbo", "MANAGER", "Internal Auditor");
  const ictHead = await mk("ict.head@zimstat.co.zw", "Kudzai Mhlanga", "MANAGER", "Head of ICT Section");
  const surveysHead = await mk("surveys.head@zimstat.co.zw", "Tariro Chigumba", "DIRECTOR", "Head of Population Census & Surveys Division");
  const supervisor = await mk("field.supervisor@zimstat.co.zw", "Munyaradzi Zvobgo", "SUPERVISOR", "Field Supervisor / Team Leader");
  const officer1 = await mk("l.officer@zimstat.co.zw", "Leonard Officer", "MEMBER", "Statistical Officer (ICT)");
  const officer2 = await mk("p.officer@zimstat.co.zw", "Pamela Officer", "MEMBER", "Enumerator Supervisor (Surveys)");

  // --- Organisation structure: divisions at the top, then departments and units. A division may hold units directly
  //     (Internal Audit), departments without units (Finance, HR, ICT) or a department with a unit (Household Surveys).
  //     The "Section" on the T&S form is the requester's structure; its head, or the nearest head above, is Head of Section.
  const node = (kind: "DIVISION" | "DEPARTMENT" | "UNIT", name: string, code: string, headUserId: string | null, parentId: string | null = null) =>
    prisma.department.create({ data: { orgId: org.id, kind, name, code, headUserId, parentId } });
  const directorate = await node("DIVISION", "Office of the Director General", "DG", dg.id);
  const audit = await node("UNIT", "Internal Audit", "AUD", auditor.id, directorate.id);
  const corporate = await node("DIVISION", "Finance & Administration Division", "FAD", dirFinance.id);
  const finance = await node("DEPARTMENT", "Finance Section", "FIN", dirFinance.id, corporate.id);
  const hr = await node("DEPARTMENT", "Human Resources & Administration (Registry)", "HRA", hrHead.id, corporate.id);
  const ictSec = await node("DEPARTMENT", "ICT Section", "ICT", ictHead.id, corporate.id);
  const surveys = await node("DIVISION", "Population Census & Surveys Division", "PCS", surveysHead.id);
  const household = await node("DEPARTMENT", "Household Surveys", "HHS", supervisor.id, surveys.id);
  const fieldOps = await node("UNIT", "Field Operations", "FLD", null, household.id);

  const place = (id: string, departmentId: string, managerId?: string) => prisma.user.update({ where: { id }, data: { departmentId, managerId } });
  await place(dg.id, directorate.id);
  await place(dirFinance.id, finance.id, dg.id);
  await place(accountant.id, finance.id, dirFinance.id);
  await place(cashier.id, finance.id, accountant.id);
  await place(hrHead.id, hr.id, dg.id);
  await place(registry.id, hr.id, hrHead.id);
  await place(auditor.id, audit.id, dg.id);
  await place(ictHead.id, ictSec.id, dg.id);
  await place(ict.id, ictSec.id, ictHead.id);
  await place(officer1.id, ictSec.id, ictHead.id);
  await place(surveysHead.id, surveys.id, dg.id);
  await place(supervisor.id, household.id, surveysHead.id);
  await place(officer2.id, fieldOps.id, supervisor.id);

  // --- Projects / surveys (the "Cost to be borne by" and Project columns on the forms) ---
  const project = (code: string, name: string, description: string, budgetAmount: number, ownerUserId: string, fundCentre: string, departmentId: string) =>
    prisma.project.create({ data: { orgId: org.id, code, name, description, budgetAmount, currency: "USD", status: "ACTIVE", ownerUserId, fundCentre, departmentId, startsAt: new Date("2025-01-01") } });
  const zdhs = await project("ZDHS", "Zimbabwe Demographic and Health Survey", "Funded by USAID. Field work, report finalisation and dissemination.", 250000, surveysHead.id, "Projects", surveys.id);
  const mics = await project("MICS", "Multiple Indicator Cluster Survey", "Funded by UNICEF. Field supervision and data collection.", 180000, surveysHead.id, "Statistical Production", surveys.id);
  await project("GVT-OPS", "Government operations (Treasury)", "Recurrent, Treasury-funded travel and subsistence.", 120000, dirFinance.id, "Government and Administration", corporate.id);

  // --- Workflows: the Agency's basic forms (defined in prisma/workflows.ts, shared with the clean install) ---
  const { tsAdvance, tsClaim, leave, annual, memo, vehicleReq } = await createBasicWorkflows(prisma, org.id, {
    createdById: ict.id, financeId: finance.id, auditId: audit.id, hrId: hr.id,
    directorIds: [dg.id, dirFinance.id], payerIds: [accountant.id, dirFinance.id], dgIds: [dg.id], headFallbackId: dg.id, leaveFallbackId: hrHead.id,
  });

  // --- Sample history so the dashboard is not empty ---
  const snap = async (t: { id: string }) => {
    const x = await prisma.workflowTemplate.findUnique({ where: { id: t.id } });
    return j({ name: x!.name, category: x!.category, fields: JSON.parse(x!.fields), levels: JSON.parse(x!.levels), settings: JSON.parse(x!.settings), version: 1 });
  };
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3600000);
  const year = new Date().getFullYear();

  // Approved T&S advance (ZDHS report finalisation, Kadoma)
  const breakdown = [
    { item: "Bed & Breakfast", unit: "Nights", number: 8, rate: 70, total: 560 },
    { item: "Supplementary", unit: "Days", number: 8, rate: 20, total: 160 },
    { item: "Lunch", unit: "Days", number: 2, rate: 15, total: 30 },
    { item: "Dinner", unit: "Days", number: 8, rate: 15, total: 120 },
  ];
  const r1 = await prisma.request.create({
    data: {
      orgId: org.id, templateId: tsAdvance.id, referenceNo: `TSA-${year}-0001`, title: "T&S advance: Kadoma", requesterId: officer1.id, status: "APPROVED", priority: "NORMAL",
      projectId: zdhs.id, costAmount: 870, currentLevel: 4, activeLevels: j([1, 2, 3, 4]), templateSnapshot: await snap(tsAdvance), submittedAt: hoursAgo(200), completedAt: hoursAgo(120), createdAt: hoursAgo(201),
      data: j({ ecNumber: "0000000X", salaryGrade: "D3", section: ictSec.id, destination: "Kadoma", period: ["2025-03-20", "2025-03-27"], purpose: "ZDHS report finalisation", costBorneBy: "ZDHS (USAID)", breakdown, breakdownTotal: 870, declaration: true, priority: "NORMAL" }),
    },
  });
  for (const [lvl, name, who, h, comment] of [
    [1, "Recommended by Head of Section", ictHead.id, 190, "Recommended."],
    [2, "Finance Section certification", cashier.id, 170, "Advance account balance: USD 0.00. Certified."],
    [3, "Advance approval — Director General / Head of Division", dg.id, 150, "Approved."],
    [4, "Disbursement by Finance", cashier.id, 120, "Paid by EFT, ref ADV-0391."],
  ] as const) {
    await prisma.requestApproval.create({ data: { requestId: r1.id, levelOrder: lvl, levelName: name, approverId: who, status: "APPROVED", comment, actedAt: hoursAgo(h), createdAt: hoursAgo(h + 5) } });
  }

  // Pending T&S claim at Accounts (MICS supervision)
  const itinerary = [
    { date: "2025-10-20", route: "Harare – Chinhoyi", days: 1, breakfast: 0, lunch: 25, dinner: 75, supplementary: 3, total: 103, accommodationType: "GVT" },
    { date: "2025-10-21", route: "Chinhoyi – Karoi", days: 1, breakfast: 20, lunch: 25, dinner: 75, supplementary: 3, total: 123, accommodationType: "GVT" },
    { date: "2025-10-22", route: "Karoi", days: 1, breakfast: 20, lunch: 25, dinner: 75, supplementary: 3, total: 123, accommodationType: "Private" },
    { date: "2025-10-23", route: "Karoi – Harare", days: 1, breakfast: 20, lunch: 0, dinner: 0, supplementary: 3, total: 23, accommodationType: "Private" },
  ];
  const r2 = await prisma.request.create({
    data: {
      orgId: org.id, templateId: tsClaim.id, referenceNo: `TSC-${year}-0001`, title: "T&S claim: MICS supervision, Mashonaland West", requesterId: officer2.id, status: "PENDING", priority: "NORMAL",
      projectId: mics.id, costAmount: 372, currentLevel: 2, activeLevels: j([1, 2, 3, 4]), templateSnapshot: await snap(tsClaim), submittedAt: hoursAgo(40), createdAt: hoursAgo(41), dueAt: new Date(Date.now() + 10 * 86400000),
      data: j({ ecNumber: "0000001Y", cellPhone: "0770 000 000", physicalAddress: "12 Example Road, Harare", stationedAt: "Head Office", period: ["2025-10-20", "2025-10-23"], campingEquipment: "Not been with camping equipment", fundedBy: "MICS (UNICEF)", itinerary, itineraryTotal: 372, purpose: "MICS supervision. Travel by Agency vehicle. Government and private accommodation.", ownVehicle: false, advances: [], advancesTotal: 0, certify: true, priority: "NORMAL" }),
    },
  });
  await prisma.requestApproval.create({ data: { requestId: r2.id, levelOrder: 1, levelName: "Certified correct — Supervisor / Team Leader", approverId: supervisor.id, status: "APPROVED", comment: "Journeys undertaken as stated.", actedAt: hoursAgo(30), createdAt: hoursAgo(40) } });
  for (const who of [dirFinance.id, accountant.id, cashier.id]) {
    await prisma.requestApproval.create({ data: { requestId: r2.id, levelOrder: 2, levelName: "Checked / certified not previously paid — Accounts", approverId: who, status: "PENDING", dueAt: new Date(Date.now() + 42 * 3600000), createdAt: hoursAgo(30) } });
    await prisma.notification.create({ data: { orgId: org.id, userId: who, title: `Approval needed: TSC-${year}-0001`, body: "T&S claim: MICS supervision is waiting for Accounts (checked / not previously paid).", link: `/app/requests/${r2.id}`, type: "APPROVAL" } });
  }

  // Approved annual leave (3 days) so the balance shows 9 remaining
  const r3 = await prisma.request.create({
    data: {
      orgId: org.id, templateId: annual.id, referenceNo: `AL-${year}-0001`, title: "Annual leave: 3 days", requesterId: officer1.id, status: "APPROVED", priority: "NORMAL",
      currentLevel: 3, activeLevels: j([1, 2, 3]), templateSnapshot: await snap(annual), submittedAt: hoursAgo(500), completedAt: hoursAgo(450), createdAt: hoursAgo(501),
      data: j({ leaveType: "Annual (off days)", daysRequired: 3, dates: [`${year}-02-10`, `${year}-02-12`], notes: "", priority: "NORMAL" }),
    },
  });
  await prisma.requestApproval.create({ data: { requestId: r3.id, levelOrder: 1, levelName: "Recommended — Supervisor", approverId: ictHead.id, status: "APPROVED", actedAt: hoursAgo(490), createdAt: hoursAgo(500) } });
  await prisma.requestApproval.create({ data: { requestId: r3.id, levelOrder: 2, levelName: "Approved — Head of Office", approverId: ictHead.id, status: "APPROVED", actedAt: hoursAgo(480), createdAt: hoursAgo(490) } });
  await prisma.requestApproval.create({ data: { requestId: r3.id, levelOrder: 3, levelName: "Recorded and filed — Registry / Admin", approverId: registry.id, status: "APPROVED", comment: "Recorded. Balance 9 days.", actedAt: hoursAgo(450), createdAt: hoursAgo(480) } });

  // Pending leave application at the supervisor
  const r4 = await prisma.request.create({
    data: {
      orgId: org.id, templateId: leave.id, referenceNo: `LV-${year}-0001`, title: "Vacation leave: 10 days", requesterId: officer2.id, status: "PENDING", priority: "NORMAL",
      currentLevel: 1, activeLevels: j([1, 2, 3]), templateSnapshot: await snap(leave), submittedAt: hoursAgo(6), createdAt: hoursAgo(6),
      data: j({ employeeCode: "0000001", checkDigit: "7", station: "Head Office, Harare", leaveType: "Vacation", dates: [`${year}-12-15`, `${year}-12-26`], daysRequired: 10, advanceOfSalary: false, vacatingAccommodation: false, notes: "Contactable on cell.", priority: "NORMAL" }),
    },
  });
  await prisma.requestApproval.create({ data: { requestId: r4.id, levelOrder: 1, levelName: "Recommended — Supervisor", approverId: supervisor.id, status: "PENDING", dueAt: new Date(Date.now() + 42 * 3600000), createdAt: hoursAgo(6) } });
  await prisma.notification.create({ data: { orgId: org.id, userId: supervisor.id, title: `Approval needed: LV-${year}-0001`, body: "Vacation leave: 10 days is waiting for your recommendation.", link: `/app/requests/${r4.id}`, type: "APPROVAL" } });

  await prisma.workflowTemplate.update({ where: { id: tsAdvance.id }, data: { counter: 1 } });
  await prisma.workflowTemplate.update({ where: { id: tsClaim.id }, data: { counter: 1 } });
  await prisma.workflowTemplate.update({ where: { id: annual.id }, data: { counter: 1 } });
  await prisma.workflowTemplate.update({ where: { id: leave.id }, data: { counter: 1 } });
  void memo;

  await prisma.auditLog.createMany({
    data: [
      { orgId: org.id, userId: ict.id, action: "org.created", entityType: "Organization", entityId: org.id, meta: j({ slug: "zimstat" }) },
      { orgId: org.id, userId: ict.id, action: "template.created", entityType: "WorkflowTemplate", entityId: tsAdvance.id, meta: j({ name: "T&S Advance Application" }) },
      { orgId: org.id, userId: ict.id, action: "template.created", entityType: "WorkflowTemplate", entityId: tsClaim.id, meta: j({ name: "T&S Expense Claim" }) },
    ],
  });

  // --- Service desk: categories with SLAs and a few cases ---
  const cat = (name: string, departmentId: string, defaultSlaHours: number, defaultPriority: string, icon: string, description: string, isPublic = true) =>
    prisma.caseCategory.create({ data: { orgId: org.id, name, departmentId, defaultSlaHours, defaultPriority, icon, description, isPublic } });
  const catData = await cat("Statistical data request", surveys.id, 120, "MEDIUM", "data", "Request tables, microdata or publications (census, surveys, CPI, trade).");
  const catPublication = await cat("Publication or release query", surveys.id, 72, "LOW", "publication", "Questions about a published release or dissemination schedule.");
  const catIct = await cat("ICT support", ictSec.id, 24, "HIGH", "laptop", "Email, network, laptop, printer, system access.", false);
  const catSystem = await cat("System access / password", ictSec.id, 8, "HIGH", "lock", "Account creation, password reset, access to applications.", false);
  const catFacilities = await cat("Facilities & office maintenance", hr.id, 72, "MEDIUM", "building", "Lifts, lights, plumbing, furniture, office equipment.", false);
  const catComplaint = await cat("Complaint about service", directorate.id, 48, "HIGH", "megaphone", "Complaints about a ZimStat service, officer or field visit.");
  const catPayment = await cat("Payment or finance query", finance.id, 72, "MEDIUM", "payment", "Advance, claim or supplier payment queries.", false);

  const mkCase = async (d: { ref: string; title: string; description: string; category: { id: string; departmentId: string; defaultSlaHours: number }; status: string; priority: string; assigneeId?: string | null; reporterName: string; reporterPhone?: string; reporterEmail?: string; reporterUserId?: string | null; source: string; location?: string; office?: string; ageHours: number; resolvedHoursAgo?: number; projectId?: string | null }) => {
    const created = hoursAgo(d.ageHours);
    const c = await prisma.case.create({
      data: {
        orgId: org.id, referenceNo: d.ref, title: d.title, description: d.description, status: d.status, priority: d.priority, departmentId: d.category.departmentId, categoryId: d.category.id,
        assigneeId: d.assigneeId ?? null, projectId: d.projectId ?? null, reporterName: d.reporterName, reporterPhone: d.reporterPhone, reporterEmail: d.reporterEmail, reporterUserId: d.reporterUserId ?? null, source: d.source,
        locationAddress: d.location, office: d.office, slaHours: d.category.defaultSlaHours, slaDueAt: new Date(created.getTime() + d.category.defaultSlaHours * 3600000), createdAt: created, lastActivityAt: created,
        resolvedAt: d.resolvedHoursAgo !== undefined ? hoursAgo(d.resolvedHoursAgo) : null,
        events: { create: [{ fromStatus: null, toStatus: d.assigneeId ? "ASSIGNED" : "TRIAGED", changedByName: d.reporterUserId ? d.reporterName : `${d.reporterName} (reporter)`, reason: `Logged via ${d.source.toLowerCase().replace("_", " ")}`, createdAt: created }] },
      },
    });
    return c;
  };
  const c1 = await mkCase({ ref: `ZS-${year}-0001`, title: "Request for 2022 census population tables by district", description: "Researcher requesting district-level population and household tables from the 2022 Population and Housing Census for Manicaland.", category: catData, status: "IN_PROGRESS", priority: "MEDIUM", assigneeId: officer2.id, reporterName: "Tinashe Researcher", reporterPhone: "0771 000 111", reporterEmail: "tinashe@example.org", source: "PUBLIC", location: "Mutare", ageHours: 30 });
  await prisma.caseEvent.create({ data: { caseId: c1.id, fromStatus: "ASSIGNED", toStatus: "IN_PROGRESS", changedById: officer2.id, changedByName: officer2.name, reason: "Tables being extracted", createdAt: hoursAgo(20) } });
  await prisma.caseComment.create({ data: { caseId: c1.id, userId: officer2.id, authorName: officer2.name, body: "We are compiling the district tables; expect them within two working days.", isInternal: false, createdAt: hoursAgo(20) } });
  const c2 = await mkCase({ ref: `ZS-${year}-0002`, title: "Laptop will not connect to the office Wi-Fi", description: "Since Monday morning the Dell Latitude cannot see ZIMSTAT-STAFF. Other devices connect fine.", category: catIct, status: "ASSIGNED", priority: "HIGH", assigneeId: officer1.id, reporterName: "Pamela Officer", reporterEmail: "p.officer@zimstat.co.zw", reporterUserId: officer2.id, source: "STAFF", office: "Head Office, 7th floor", ageHours: 28 });
  await mkCase({ ref: `ZS-${year}-0003`, title: "Password reset for the HR system", description: "Locked out after three attempts.", category: catSystem, status: "RESOLVED", priority: "HIGH", assigneeId: officer1.id, reporterName: "Blessing Sibanda", reporterEmail: "registry@zimstat.co.zw", reporterUserId: registry.id, source: "STAFF", ageHours: 50, resolvedHoursAgo: 47 });
  await mkCase({ ref: `ZS-${year}-0004`, title: "Lift on the Kaguvi Building side out of order", description: "The second lift has been stuck on the ground floor since yesterday afternoon.", category: catFacilities, status: "TRIAGED", priority: "MEDIUM", reporterName: "Kudzai Mhlanga", reporterEmail: "ict.head@zimstat.co.zw", reporterUserId: ictHead.id, source: "WALK_IN", location: "Kaguvi Building, Harare", ageHours: 80 });
  await mkCase({ ref: `ZS-${year}-0005`, title: "Enumerator visit complaint, Kadoma ward 6", description: "Resident reports an enumerator arrived without identification and would not state the survey name.", category: catComplaint, status: "ASSIGNED", priority: "HIGH", assigneeId: supervisor.id, reporterName: "Rutendo Resident", reporterPhone: "0773 222 333", source: "PHONE", location: "Kadoma, Ward 6", ageHours: 6, projectId: mics.id });
  void catPublication; void catPayment;

  // --- Advances ledger: the approved TSA opened an advance that is now overdue (travel ended months ago, no claim yet) ---
  const adv1 = await prisma.advance.create({
    data: { orgId: org.id, userId: officer1.id, requestId: r1.id, referenceNo: `TSA-${year}-0001`, amount: 870, clearedAmount: 0, currency: "USD", status: "OPEN", disbursedAt: hoursAgo(120), travelEndsAt: new Date("2025-03-27"), dueAt: new Date("2025-04-06"), notes: "Paid by EFT, ref ADV-0391." },
  });
  await prisma.notification.create({ data: { orgId: org.id, userId: officer1.id, title: `Advance TSA-${year}-0001 is overdue`, body: "USD 870.00 outstanding. Submit the T&S Expense Claim with receipts, or the amount is recovered from salary.", link: "/app/advances", type: "WARNING" } });
  void adv1;

  // --- Notice board ---
  const notice = (data: { title: string; body: string; kind: string; requiresAck?: boolean; pinned?: boolean; departmentIds?: string[]; hoursOld: number }) =>
    prisma.notice.create({ data: { orgId: org.id, title: data.title, body: data.body, kind: data.kind, requiresAck: !!data.requiresAck, pinned: !!data.pinned, departmentIds: j(data.departmentIds || []), roles: j([]), publishedAt: hoursAgo(data.hoursOld), createdAt: hoursAgo(data.hoursOld), createdById: data.kind === "POLICY" ? dirFinance.id : dg.id } });
  const n1 = await notice({ kind: "CIRCULAR", pinned: true, requiresAck: true, hoursOld: 72, title: `Circular 3/${year}: Clearance of T&S advances within 10 days`, body: "All officers are reminded that Travelling and Subsistence advances must be cleared within ten (10) working days of return from duty, by submitting the T&S Expense Claim form with original receipts to the Finance Section.\n\nWith effect from 1 November, outstanding advances older than 30 days will be recovered from salary in terms of Treasury Instruction 1206, and no further advance will be approved for an officer with an uncleared account.\n\nHeads of Section are requested to ensure compliance within their sections.\n\nDirector General" });
  await notice({ kind: "POLICY", requiresAck: true, hoursOld: 240, title: "ICT Acceptable Use and Equipment Policy (rev. 2)", body: "1. Agency laptops, tablets and GPS devices are issued to named officers and recorded in the asset register. The officer is responsible for the equipment until it is returned to the ICT store.\n2. Loss or damage must be reported through the service desk within 24 hours.\n3. Personal software and unlicensed media may not be installed on Agency devices.\n4. Survey data must be synchronised to the Agency server daily and never stored on personal devices.\n\nPlease acknowledge that you have read and understood this policy." });
  await notice({ kind: "ANNOUNCEMENT", hoursOld: 20, title: "MICS field teams: vehicle allocation for Mashonaland West deployment", body: "Field teams deploying on Monday will collect allocated vehicles from the Head Office car park from 07:00. Team leaders must sign the trip log and record the odometer reading before departure. Fuel cards are issued by the Administration office.", departmentIds: [surveys.id] });
  await notice({ kind: "MEMO", hoursOld: 6, title: "Half-day closure: Friday staff wellness programme", body: "Head Office will close at 12:30 on Friday for the staff wellness programme at the sports club. Essential services (service desk, cashier) remain on duty until 14:00." });
  await prisma.noticeAck.createMany({ data: [{ noticeId: n1.id, userId: ictHead.id, ackAt: hoursAgo(60) }, { noticeId: n1.id, userId: officer2.id, ackAt: hoursAgo(40) }, { noticeId: n1.id, userId: cashier.id, ackAt: hoursAgo(70) }] });

  // --- Asset register ---
  const asset = async (data: { tag: string; category: string; make: string; model: string; serial: string; status?: string; assignedToId?: string; departmentId: string; location?: string; purchaseDate: string; purchaseCost: number; warrantyUntil?: string; notes?: string }) =>
    prisma.asset.create({ data: { orgId: org.id, tag: data.tag, category: data.category, make: data.make, model: data.model, serial: data.serial, status: data.status || (data.assignedToId ? "ISSUED" : "IN_STORE"), assignedToId: data.assignedToId || null, departmentId: data.departmentId, location: data.location, purchaseDate: new Date(data.purchaseDate), purchaseCost: data.purchaseCost, warrantyUntil: data.warrantyUntil ? new Date(data.warrantyUntil) : null, notes: data.notes,
      events: { create: [{ kind: "CREATED", actorId: ict.id, note: "Added to the register", createdAt: hoursAgo(2000) }, ...(data.assignedToId ? [{ kind: "ISSUED", actorId: ict.id, toUserId: data.assignedToId, note: "Issued with charger and bag", createdAt: hoursAgo(1900) }] : []), ...(data.status === "IN_REPAIR" ? [{ kind: "REPAIR", actorId: officer1.id, note: "Wi-Fi adapter fault; sent to supplier under warranty", createdAt: hoursAgo(26) }] : [])] } } });
  const a1 = await asset({ tag: "ZS/ICT/0041", category: "Laptop", make: "Dell", model: "Latitude 5540", serial: "7KQ2P93", assignedToId: officer2.id, departmentId: surveys.id, location: "Head Office, 7th floor", purchaseDate: "2024-08-12", purchaseCost: 1450, warrantyUntil: `${year + 1}-08-12`, status: "IN_REPAIR" });
  await asset({ tag: "ZS/ICT/0042", category: "Laptop", make: "HP", model: "ProBook 450 G9", serial: "5CD3281XYZ", assignedToId: officer1.id, departmentId: ictSec.id, location: "Head Office, 5th floor", purchaseDate: "2024-08-12", purchaseCost: 1320, warrantyUntil: `${year + 1}-08-12` });
  await asset({ tag: "ZS/ICT/0043", category: "Laptop", make: "HP", model: "ProBook 450 G9", serial: "5CD3281ABC", departmentId: ictSec.id, location: "ICT store", purchaseDate: "2024-08-12", purchaseCost: 1320, warrantyUntil: `${year + 1}-08-12`, notes: "Spare for field deployments." });
  for (let i = 1; i <= 4; i++) await asset({ tag: `ZS/PCS/GPS-${String(i).padStart(2, "0")}`, category: "GPS / PDA", make: "Garmin", model: "eTrex 32x", serial: `GRM32X-${1000 + i}`, assignedToId: i <= 2 ? supervisor.id : undefined, departmentId: surveys.id, location: i <= 2 ? "Field (MICS)" : "Surveys store", purchaseDate: "2023-03-01", purchaseCost: 310 });
  await asset({ tag: "ZS/ICT/PRN-07", category: "Printer", make: "Kyocera", model: "ECOSYS M3655idn", serial: "VKY7342201", departmentId: finance.id, location: "Finance Section, Room 214", purchaseDate: "2022-11-20", purchaseCost: 980, status: "IN_STORE" });
  await asset({ tag: "ZS/ICT/TAB-115", category: "Tablet", make: "Samsung", model: "Galaxy Tab A9", serial: "R52W40ABCDE", assignedToId: officer2.id, departmentId: surveys.id, location: "Field (MICS)", purchaseDate: `${year}-01-15`, purchaseCost: 240, warrantyUntil: `${year + 1}-01-15` });
  await prisma.case.update({ where: { id: c2.id }, data: { assetId: a1.id } });

  // --- Fleet ---
  const vehicle = (registration: string, make: string, model: string, type: string, odometer: number, status = "AVAILABLE", departmentId?: string, notes?: string) =>
    prisma.vehicle.create({ data: { orgId: org.id, registration, make, model, type, odometer, status, departmentId: departmentId || null, notes } });
  const v1 = await vehicle("GZ 4471", "Toyota", "Hilux 2.8 GD-6", "Double cab", 84210, "AVAILABLE", surveys.id);
  const v2 = await vehicle("GZ 4472", "Toyota", "Hilux 2.8 GD-6", "Double cab", 91530, "AVAILABLE", surveys.id);
  const v3 = await vehicle("GZ 3310", "Toyota", "Land Cruiser 79", "SUV / 4x4", 143880, "MAINTENANCE", undefined, "Clutch replacement at CMED, due back Thursday.");
  const v4 = await vehicle("GZ 2208", "Nissan", "NP300 Hardbody", "Single cab", 167400, "AVAILABLE", hr.id, "Head Office runner.");
  void v3; void v4;
  const d = (days: number, hour = 7) => { const x = new Date(); x.setDate(x.getDate() + days); x.setHours(hour, 0, 0, 0); return x; };
  // approved vehicle request → trip waiting for assignment
  const r5 = await prisma.request.create({
    data: {
      orgId: org.id, templateId: vehicleReq.id, referenceNo: `VR-${year}-0001`, title: "Vehicle: Chinhoyi and Karoi (MICS supervision)", requesterId: officer2.id, status: "APPROVED", priority: "NORMAL",
      projectId: mics.id, currentLevel: 2, activeLevels: j([1, 2]), templateSnapshot: await snap(vehicleReq), submittedAt: hoursAgo(30), completedAt: hoursAgo(4), createdAt: hoursAgo(31),
      data: j({ destination: "Chinhoyi and Karoi", dates: [d(3).toISOString().slice(0, 10), d(6).toISOString().slice(0, 10)], purpose: "MICS field supervision, Mashonaland West clusters 14–19.", passengers: 4, needsDriver: true, equipment: "4 tablets, 2 GPS units, camping kit", priority: "NORMAL" }),
    },
  });
  await prisma.requestApproval.create({ data: { requestId: r5.id, levelOrder: 1, levelName: "Approved — Head of Section", approverId: surveysHead.id, status: "APPROVED", comment: "Approved.", actedAt: hoursAgo(20), createdAt: hoursAgo(30) } });
  await prisma.requestApproval.create({ data: { requestId: r5.id, levelOrder: 2, levelName: "Vehicle availability confirmed — Administration (transport)", approverId: registry.id, status: "APPROVED", comment: "Hilux available.", actedAt: hoursAgo(4), createdAt: hoursAgo(20) } });
  await prisma.vehicleTrip.create({ data: { orgId: org.id, requestId: r5.id, requesterId: officer2.id, projectId: mics.id, purpose: "MICS field supervision, Mashonaland West clusters 14–19.", destination: "Chinhoyi and Karoi", passengers: 4, startsAt: d(3), endsAt: d(6, 18), status: "PLANNED" } });
  await prisma.notification.create({ data: { orgId: org.id, userId: hrHead.id, title: `Vehicle needed: VR-${year}-0001`, body: "Chinhoyi and Karoi, 4 passengers. Assign a vehicle and driver.", link: "/app/fleet", type: "APPROVAL" } });
  // assigned trip tomorrow and a completed trip last week
  await prisma.vehicleTrip.create({ data: { orgId: org.id, requesterId: officer1.id, driverUserId: registry.id, vehicleId: v1.id, projectId: zdhs.id, purpose: "ZDHS dissemination workshop set-up", destination: "Kadoma", passengers: 3, startsAt: d(1), endsAt: d(1, 18), status: "ASSIGNED" } });
  await prisma.vehicleTrip.create({ data: { orgId: org.id, requesterId: supervisor.id, driverUserId: supervisor.id, vehicleId: v2.id, projectId: mics.id, purpose: "MICS cluster 11 enumeration", destination: "Chegutu", passengers: 4, startsAt: d(-6), endsAt: d(-4, 17), status: "COMPLETED", odometerStart: 91010, odometerEnd: 91530, fuelLitres: 58.5, notes: "Rear left tyre slow puncture; repaired in Chegutu." } });
  await prisma.workflowTemplate.update({ where: { id: vehicleReq.id }, data: { counter: 1 } });

  await applyChatbotSeed(org.id); // WhatsApp chatbot: headline statistics, release calendar, surveys and field-staff register, enquiry categories

  console.log("Seeded ZimStat organisation. Logins (password: Password123!):");
  for (const u of [ict, dg, dirFinance, accountant, cashier, hrHead, registry, auditor, ictHead, surveysHead, supervisor, officer1, officer2]) {
    console.log(`  ${u.email.padEnd(34)} ${u.role.padEnd(8)} ${u.name} — ${u.jobTitle}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
