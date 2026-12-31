# ZimStat Approvals

Internal approval system for the **Zimbabwe National Statistics Agency**: travelling & subsistence advances and expense claims, leave applications and internal memos, routed through the same signatures as the paper forms (Head of Section → Finance → Director General, Supervisor → Head of Office → Registry, and so on).

Next.js 16 (App Router) + Ant Design + Prisma on **PostgreSQL 16**. The API lives in `src/app/api/*` and the UI in `src/app/*`. This `master` branch is the single-organisation edition; the multi-tenant SaaS edition with subscriptions and billing lives on the `billing` branch.

- [docs/ZIMSTAT-WORKFLOWS.md](docs/ZIMSTAT-WORKFLOWS.md): how each paper form maps to a workflow.
- [docs/TEST-ACCOUNTS.md](docs/TEST-ACCOUNTS.md): demo officers and walk-throughs.
- [SECURITY.md](SECURITY.md): OWASP ASVS control map and operator duties.

## Quick start (development)

1. Run a PostgreSQL 16 server and create an empty database, for example with Docker Desktop:

   ```bash
   docker run -d --name approvals-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=approvals -p 5432:5432 postgres:16-alpine
   ```

2. Copy `.env.example` to `.env` and set `DATABASE_URL` (`postgresql://postgres:postgres@localhost:5432/approvals?schema=public` for the container above).
3. Install, create the tables and seed:

   ```bash
   npm install
   npx prisma db push
   npm run db:seed:admin   # clean workspace: the Agency and one administrator (ADMIN_EMAIL / ADMIN_PASSWORD, see prisma/seed-admin.ts)
   npm run db:seed         # or the demo workspace with sample officers, requests and cases
   npm run dev             # http://localhost:3000
   ```

The demo workspace signs in as `ict.admin@zimstat.co.zw` / `Password123!` (full list in docs/TEST-ACCOUNTS.md).

## Roles

Seven roles, lowest to highest: **Officer** (raises requests, handles assigned work), **Supervisor** (leads a unit or team; sees the work of their structure), **Provincial Statistician** (leads the statistical work of a province under the provincial manager; the district team leaders report to them), **Manager** (heads a department or section), **Director** (heads a division; everything a manager can do), **Administrator** (runs the system) and **Owner**. A permission that asks for a minimum role is met by every role above it. Supervisors, provincial statisticians, managers and directors see the cases, advances and leave of their own structure and of everything under the structures they head; officers see their own; administrators see all. Any role can be an approval level ("every Director", "managers and above in Finance"). Ranks, names and colours are in `src/lib/roles.ts`.

**Reporting line.** Approvals climb **Officer → Supervisor → Manager → Director**; a Provincial Statistician sits between Supervisor and Manager, so a step set to *the requester's supervisor, or the next level up* reaches them for a district team leader, and a workflow can name them as a step of its own. A workflow step of type *Requester's supervisor, manager or director* finds whoever holds that level above the requester: first among their line managers, then in their own unit, department or division and each structure above it (the head when they hold the level, otherwise the people placed there who do). When nobody holds the level the step is skipped, so where there is no supervisor an officer's request goes straight to the manager; a step can instead be set to go to the next level up. Someone already at or above the level skips it (a supervisor's request starts at the manager), and the same person is never asked twice up the line. Administrators and owners are system roles and are not part of the line.

## Importing a staff list

**People → Import staff list** (administrators) reads the provincial staff list template (.xlsx or .csv: First name, Surname, Email address, Role, Title / Designation, Department, Manager / Supervisor, District, Province) and shows every row for review before anything is created. Nothing in the file is trusted as typed:

- **Role.** A system role is used as it is. A job title typed in the Role column is read as one (*Enumerator* → Officer, *Team Leader* → Supervisor, *Provincial Statistician*, *Provincial Manager* → Manager). With no role at all, people whom others report to are suggested as Supervisor. A file can never give Administrator or Owner, and never changes someone who holds one.
- **Line manager.** Names are matched in any word order, without initials and through small spelling slips (*ZHOU GLIBRT* → Gilbert Zhou), first in the file and then among the people already in the system. A guess is shown as a guess.
- **Email address.** It is the sign-in, so a row without a valid, unique one is left out until it is typed in on the review screen. Likely slips such as *gail.com* are pointed out.
- **Structure.** Choose where the file belongs (for example the province) and whether to place people by the District or the Department column; a unit can be created for each district that does not exist yet.

Each new person gets a temporary password that must be changed at the first sign-in: emailed when SMTP is set up, otherwise offered once as a download. The same file can be imported again; people who already have an account are left as they are unless *Also update people who already have an account* is ticked. *Download this review* gives the list back with what is missing, to return to the province. Logic and tests: `src/lib/staffImport.ts`, `tests/staff-import.test.ts` (`npm test`).

## Organisation structure

Administration → **Organisation structure** holds three levels in one tree: **divisions** at the top, then **departments** and **units**. A division can hold departments, units, or both; a department can hold units; every department and unit must sit inside a division. Each structure has a head and the people placed in it (a person sits in one structure at a time; add, move and remove them from the People panel of any level, or from Administration → People). "Head of section" approval levels use the head of the requester's own structure and, when it has none or the requester is that head, the nearest head above it. Heads see the service-desk cases of everything under them. All three levels are rows of the `Department` table (`kind`, `parentId`); the rules are in `src/lib/orgTree.ts` and `src/lib/org.ts`.

## Projects and surveys

Every project or survey is placed under a **fund centre** and a **division**; both are required when one is created or edited. Fund centres start as the Agency's three (Government and Administration, Statistical Production, Projects) and the list is maintained under Settings → Organisation → Fund centres. The division is chosen from the divisions of the organisation structure. The list can be filtered by either, and a project created before this rule shows what is missing until it is edited.

## Payment voucher (Finance)

Resources → **Payment voucher** lists the advances to be paid for a project or programme, in the layout of the Agency's "Advance forms voucher" sheet: number, vendor number, payee, amount, programme details and the SAP appropriation codes (Dr G/L, Dr Project, name of bank or cash account, Cr bank or cash GL, Cr Project), with the total. Finance chooses the project, whether to list advances awaiting disbursement (approved, with only Finance's payment step left), already disbursed, or both, ticks the lines to include, and completes the voucher title and SAP parking and payment-run references. **Download voucher (Excel)** produces the sheet with the same columns, the total as a formula and the Compiled / Passed for payment / Certified (under 5,000) / Authorised (5,000 and above) signature blocks. The posting codes can be kept on the project so its next voucher starts with them. Vendor numbers come from the officer's most recent claim form. The report is open to Finance (the structure coded `FIN` and everything under it) and to managers and above; nothing is paid or changed by it (`src/lib/paymentVoucher.ts`).

## Reference numbers

Every document carries a reference number, issued in one place (`src/lib/numbering.ts`): workflow requests (each workflow has its own prefix: `TSA`, `TSC`, `LV`, `AL`, `MEMO`, `PR`, `SR`…), service-desk cases (`ZS`, and `DR`, `VR`, `TK` from the chatbot), assets, vehicle trips and notices. They all follow one pattern, set under **Settings → Organisation → Reference numbers**. The default is `{PREFIX}-{YYYY}-{SEQ:4}` (for example `MEMO-2026-0001`), with the running number restarting every calendar year; it is in use until the organisation's official numbering sequence is defined, and can then be changed there without touching code. Tokens: `{PREFIX}`, `{YYYY}`, `{YY}`, `{MM}`, `{SEQ}` or `{SEQ:n}` for zero-padding; any other text is kept as written, so `ZIMSTAT/{PREFIX}/{SEQ:3}/{YY}` works. The same card sets the prefixes for assets, trips and notices and whether numbering restarts yearly or runs continuously. References already issued are never renumbered, and a new pattern continues after the highest number already issued, so no reference repeats. Running numbers are kept per prefix and period in the `ReferenceCounter` table.

## Vehicles and the asset register

A vehicle enters fleet management through the asset register, never directly. Add it under Resources → Asset register with the category **Vehicle** (the asset number is issued automatically when left blank), then use **Send to fleet** on that asset and give the registration number, type and odometer. That creates the fleet record linked to the asset; trips, drivers, odometer and fuel are managed under Fleet & trips as before. Marking the asset lost or disposed retires the vehicle from the fleet. Vehicles that were in the fleet before this rule are given an asset record by the deploy.

## Deploying with Docker (recommended)

`docker-compose.yml` runs two containers: the app (UI + API, published on host port **3443**, bound to localhost) and PostgreSQL 16 (volume `pg_data`). nginx on the host serves the domain over HTTPS and proxies to port 3443. One script does everything, on the first install and on every update:

```bash
git clone https://github.com/stabnashiamunashe/synapsas.git zimstat-approvals && cd zimstat-approvals
cp .env.docker.example .env && nano .env   # DB_PASSWORD, AUTH_SECRET, APP_URL, ADMIN_EMAIL/ADMIN_PASSWORD, SMTP settings
bash scripts/deploy-docker.sh              # pull, build, start, sync the schema, create the administrator if missing
```

The system starts **clean**: the Agency, the administrator from `.env` (`ADMIN_EMAIL`; `ADMIN_PASSWORD`, or a generated one printed once) and the four workflows built from the Agency's own forms (`prisma/workflows.ts`): **T&S Advance Application** (Application for Field Duty and Travelling & Subsistence Advance), **T&S Expense Claim** (Travelling and Subsistence Expense Claim Form), **Application for Leave** (Public Service form, Second Schedule s.34) and **Application for Annual Leave** (off days, with the balance note to the officer and a copy to the supervisor). Three more come with it: **Internal memo**, **Purchase request** (line items and estimated cost; Finance confirms funds, the Director authorises, Procurement buys) and **Stores request** (items issued from stores). No people, structures or sample records. The workflows resolve their approvers from the organisation, so they work at once and route correctly as it is filled in: the line approvals follow the reporting line (supervisor steps are skipped where there is no supervisor; head-of-section steps go to the manager, or the director where there is no manager; the advance approval goes to the requester's director), and the Finance, Internal Audit and Registry/HR steps go to the structures whose **code** is `FIN`, `AUD` and `HRA`; the purchase request's procurement step goes to `PMU` and the stores request's issue step to `STR`. Any step that resolves to nobody goes to the administrator instead of being skipped. The workflows are created once (a marker in the organisation settings), so one you delete or redesign is not brought back by a later deploy. `SEED_WORKFLOWS=all` on one deploy also creates the vehicle request (trips booked through an approval); `SEED_WORKFLOWS=1` runs another pass, `0` skips. Structures, people, categories and chatbot content are set up in the app. The demo workspace is only for test servers: `docker compose --profile seed run --rm seed npx tsx prisma/seed.ts`. Back up the database with `bash scripts/backup-db.sh` (compressed `pg_dump` into `backups/`; put it in cron).

nginx + certificate (replace the hostname in `deploy/nginx/approvals.zimstat.co.zw.conf` with yours):

```bash
sudo apt install -y nginx certbot python3-certbot-nginx
sudo cp deploy/nginx/approvals.zimstat.co.zw.conf /etc/nginx/sites-available/approvals
sudo ln -s /etc/nginx/sites-available/approvals /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
sudo certbot --nginx -d approvals.zimstat.co.zw
```

Every later release: `bash scripts/deploy-docker.sh` (pulls, rebuilds, restarts). Schedule the maintenance jobs on the host:

```
*/5 * * * *  curl -s -H "Authorization: Bearer $CRON_SECRET" https://approvals.zimstat.co.zw/api/cron/email    # email retries + digests
0   * * * *  curl -s -H "Authorization: Bearer $CRON_SECRET" https://approvals.zimstat.co.zw/api/cron/escalate # SLA escalation
```

The app refuses to start in production with a default `AUTH_SECRET`, a non-HTTPS `APP_URL` or a weak `CRON_SECRET` (`src/instrumentation.ts`).

### Upgrading an existing database with the resource modules

```bash
npx prisma db push && npm run db:seed:modules
```

`prisma/seed-modules.ts` is additive: it links the T&S workflows to the advances ledger, adds the Vehicle request workflow, public holidays and sample notices, assets, vehicles and trips, and skips anything already present. In Docker: `docker compose --profile seed run --rm seed npx tsx prisma/seed-modules.ts`.

## What is included

- **Workflows modelled on the Agency's forms**: T&S Advance Application (TSA), T&S Expense Claim (TSC), Application for Leave (LV), Application for Annual Leave / off days (AL), Internal memo. Each is fully editable: fields, line-item tables with computed columns, approval levels, conditions, loop-backs.
- **Approvers**: Head of Section, supervisor / line manager, **any officer in a named section** (Finance certification, Registry filing, Internal Audit), named people (Director General, Accountant), or a person/section chosen on the form. ANY/ALL modes, SLAs with escalation, out-of-office delegation, return-for-changes to the requester or to an earlier level.
- **Service desk** (ported from the local-council issue tracker): cases with a nine-state lifecycle, categories with SLAs, least-busy auto-assignment, duplicate detection, Kanban board and table with saved views, internal notes and public updates, attachments, and a public portal at `/report` and `/track` with ratings. See docs/ZIMSTAT-WORKFLOWS.md section 5.
- **WhatsApp chatbot** (optional): a public self-service channel (English) on the Meta WhatsApp Business Cloud API: latest statistics by area and topic as on the Open Data Portal, with portal datasets sent as CSV, Excel or chart images, Excel/PDF tables and uploaded publications as attachments, data requests (DR-), enumerator and survey verification against the field-staff register (VR-), release calendar and alert subscriptions, enquiries and complaints (TK-), live chat with an officer in office hours, and reference tracking; content managed under Settings → Chatbot content, in-app sandbox, runs unchanged when Meta is not configured. See docs/WHATSAPP.md.
- **Leave balance**: 12-day annual entitlement (Settings → Organisation), taken/pending/remaining shown on every leave request.
- **Advances ledger**: every approved T&S advance opens an account entry that the approved claim clears automatically; Finance records refunds, salary recoveries and write-offs; overdue reminders; balance strip on the forms.
- **Leave calendar & register**: who is away per month with public holidays; per-officer register for the year with CSV export.
- **Notice board**: circulars, policies, announcements and memos with audiences by section and role, pinning, expiry and tracked acknowledgements.
- **Asset register**: equipment with issue/return/repair/loss history, holders, warranties, CSV export and links from service desk cases.
- **Fleet & trips**: Vehicle request workflow creates trip bookings on approval; the transport office assigns vehicles and drivers with overlap checks and records odometer and fuel.
- **Projects & surveys** (ZDHS, MICS, Census…): every advance and claim is charged to a project so costs roll up per survey and funder.
- **Email**: SMTP outbox with retries, invitations, temporary passwords, password reset, security alerts, approval notifications and digests.
- **Security**: OWASP ASVS L2 controls (see SECURITY.md): strict CSP, 2FA with encrypted secrets, breached-password check, lockout, audit log, hardened uploads, rate limits.
- **Reports**, dashboard, CSV exports, audit log, API keys and signed webhooks for integration with finance systems.

## Brand

ZimStat blue `#1414D2` with the Agency logo (`public/brand/zimstat-logo.png`); accents red `#D7262D` and gold `#F0D040` from the emblem. Change the name, logo, colour and footer under Settings → Branding.

The interface follows the IBM Carbon Design System conventions: IBM Plex Sans and Plex Mono (self-hosted from `@fontsource`, no external requests), a gray-10 canvas with gray-20 borders, square corners, 40 px controls with Carbon-style fields and 2 px focus rings, flat data tiles with an accent bar, and Carbon tag colours. Navigation is a single registry (`src/lib/nav.ts`) that drives the dark Carbon-style sidebar and the Ctrl K command palette (`src/components/CommandPalette.tsx`), so every page is both listed and searchable, alongside live request and case matches. Workflow and category icons are chosen from a named icon set (`src/components/AppIcon.tsx`, Ant Design outlined glyphs); no emoji appear in the product. Legacy emoji values in existing data are mapped to the nearest named icon automatically and converted by `npm run db:seed:modules`.

## Key files

- `prisma/schema.prisma`, `prisma/seed.ts` (Agency seed)
- `src/lib/engine.ts` (approval engine), `src/lib/validators.ts`, `src/lib/presets.ts`
- `src/lib/mailer.ts`, `src/lib/emails.ts` (email), `src/lib/security.ts`, `src/proxy.ts` (CSP)
- `src/app/api/leave/balance/route.ts`, `src/components/LeaveBalance.tsx`
- `src/components/TemplateBuilder.tsx`, `WorkflowCanvas.tsx`, `LevelSettingsForm.tsx` (workflow designer)
