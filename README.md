# Ruwa Town Council · Approvals, Licensing & Service Desk

> **Local authority edition (`ruwa` branch, from `chitungwiza`).** Branded for **Ruwa Town Council** (crest green `#1E7B34`, deep-green shell, gold accent) and extended with a **licensing module**: a licence schedule with fees, validity and document checklists; applications → review → inspection → approval → fee receipt → issue, with printable certificates, renewals, suspension/revocation, a 30-day expiry sweep, and citizen self-service: a public *Apply for a licence* portal with document upload and tracking (`/apply`, `/verify`) and a WhatsApp flow (*Apply for a licence*, *My licence applications*, *I have paid*), with applicant notices at every step. Each licence type has its own customisable application form and office-use section (the Shop Licence Act, Registration of Premises and General Application paper forms are seeded), and fees go through a payment ledger with Finance confirmation before a licence is issued. A **records management (registry) module** keeps the inward and outward correspondence registers and the file plan: registry numbers, routing to action officers with reply dates and overdue reminders, replies linked to the letters they answer, dispatch and acknowledgement, scans, and filing on numbered files. Every status and priority in the system is colour-coded through one registry (`src/components/StatusTag.tsx`). Demo accounts: `docs/TEST-ACCOUNTS.md`; module guide: `docs/LOCAL-AUTHORITY.md`.

Internal approval system for the council: travelling & subsistence advances and expense claims, leave applications and internal memos, routed through the same signatures as the paper forms (Head of Section → Finance → Director General, Supervisor → Head of Office → Registry, and so on).

Next.js 16 (App Router) + Ant Design + Prisma on **MariaDB/MySQL**. The API lives in `src/app/api/*` and the UI in `src/app/*`. This is a single-organisation edition; the multi-tenant SaaS edition with subscriptions and billing lives on the `billing` branch.

- [docs/ZIMSTAT-WORKFLOWS.md](docs/ZIMSTAT-WORKFLOWS.md): how each paper form maps to a workflow.
- [docs/TEST-ACCOUNTS.md](docs/TEST-ACCOUNTS.md): demo officers and walk-throughs.
- [docs/BACKUP-AND-RESTORE.md](docs/BACKUP-AND-RESTORE.md): encrypted backups to DigitalOcean, restore, and what to do when the server is lost.
- [SECURITY.md](SECURITY.md): OWASP ASVS control map and operator duties.

## Quick start (development)

1. Create the database once (MariaDB 10.4+ or MySQL 8 with `sql_mode` allowing TEXT defaults; XAMPP's MariaDB works as is):

   ```sql
   CREATE DATABASE documentdb CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   ```

2. Copy `.env.example` to `.env` and set `DATABASE_URL`.
3. Install, create the tables and seed the demo council:

   ```bash
   npm install
   npm run setup      # prisma db push + seed
   npm run dev        # http://localhost:3000
   ```

Sign in as `ict.admin@ruwa.org.zw` / `Password123!` (full list in docs/TEST-ACCOUNTS.md).

## Install on a new server

A fresh Ubuntu 24.04 (or Debian 12) server with at least 2 GB of memory and 20 GB of disk. Open ports **80 and 443** in the hosting provider's firewall. Then, on the server:

```bash
sudo apt-get update && sudo apt-get install -y git && sudo git clone -b ruwa https://github.com/stabnashiamunashe/synapsas.git /opt/ruwa && sudo bash /opt/ruwa/scripts/install-server.sh
```

It asks for the owner's e-mail address and name, installs Docker, nginx, certbot, fail2ban and automatic security updates, makes new random secrets in `/opt/ruwa/.env`, builds and starts the system, and prints the owner's first password **once**. No demo people or records are created. Without a domain the system answers at `https://<server address>` with a temporary certificate, which browsers warn about.

**The domain, later.** Add an A record for `ruwa.org.zw` (and `www`) with the server's address, wait until it works, then:

```bash
sudo bash /opt/ruwa/scripts/set-domain.sh ruwa.org.zw
```

It checks that the domain points at the server, gets a free certificate that renews by itself, and moves the system to the new address. If any step fails the earlier address keeps working. A temporary name such as a subdomain of another domain can be used the same way in the meantime.

**Every later release:**

```bash
sudo bash /opt/ruwa/scripts/deploy-docker.sh
```

**A lost owner password:**

```bash
cd /opt/ruwa && sudo docker compose --profile seed run --rm -e ADMIN_RESET_PASSWORD=1 seed
```

E-mail: fill in the `SMTP_*` lines in `/opt/ruwa/.env`, then `cd /opt/ruwa && sudo docker compose up -d app`. The scheduled jobs (e-mail retries, overdue reminders, licence expiry) are installed in `/etc/cron.d/ruwa-approvals`; backups are scheduled inside the app.

First steps for the owner: set up two-factor, create the recovery key and switch backups on, add the officers, choose the heads of the departments, put real officers in the approval steps of the workflows (the owner stands in until then), add at least one project or vote, and set the licence fees before switching the licence types on.

The app refuses to start in production with a default `AUTH_SECRET`, a non-HTTPS `APP_URL` or a weak `CRON_SECRET` (`src/instrumentation.ts`).

## What is included

- **Workflows modelled on the paper forms**: T&S Advance Application (TSA), T&S Expense Claim (TSC), Application for Leave (LV), Application for Annual Leave / off days (AL), Internal memo. Each is fully editable: fields, line-item tables with computed columns, approval levels, conditions, loop-backs.
- **Approvers**: Head of Section, supervisor / line manager, **any officer in a named section** (Finance certification, Registry filing, Internal Audit), named people (Director General, Accountant), or a person/section chosen on the form. ANY/ALL modes, SLAs with escalation, out-of-office delegation, return-for-changes to the requester or to an earlier level.
- **Service desk** (ported from the local-council issue tracker): cases with a nine-state lifecycle, categories with SLAs, least-busy auto-assignment, duplicate detection, Kanban board and table with saved views, internal notes and public updates, attachments, and a public portal at `/report` and `/track` with ratings. See docs/ZIMSTAT-WORKFLOWS.md section 5.
- **WhatsApp intake** (optional): button-driven reporting and tracking on the Meta WhatsApp Business Cloud API, template updates to reporters, in-app sandbox; the system runs unchanged when it is not configured. See docs/WHATSAPP.md.
- **Leave balance**: 12-day annual entitlement (Settings → Organisation), taken/pending/remaining shown on every leave request.
- **Advances ledger**: every approved T&S advance opens an account entry that the approved claim clears automatically; Finance records refunds, salary recoveries and write-offs; overdue reminders; balance strip on the forms.
- **Leave calendar & register**: who is away per month with public holidays; per-officer register for the year with CSV export.
- **Notice board**: circulars, policies, announcements and memos with audiences by section and role, pinning, expiry and tracked acknowledgements.
- **Correspondence register & file plan**: incoming and outgoing external mail with registry numbers, routing, action dates, linked replies, dispatch tracking, scans and a classification scheme of numbered files with retention and location.
- **Asset register**: equipment with issue/return/repair/loss history, holders, warranties, CSV export and links from service desk cases.
- **Fleet & trips**: Vehicle request workflow creates trip bookings on approval; the transport office assigns vehicles and drivers with overlap checks and records odometer and fuel.
- **Projects & surveys** (ZDHS, MICS, Census…): every advance and claim is charged to a project so costs roll up per survey and funder.
- **Email**: SMTP outbox with retries, invitations, temporary passwords, password reset, security alerts, approval notifications and digests.
- **Security**: OWASP ASVS L2 controls (see SECURITY.md): strict CSP, 2FA with encrypted secrets, breached-password check, lockout, audit log, hardened uploads, rate limits.
- **Reports**, dashboard, CSV exports, audit log, API keys and signed webhooks for integration with finance systems.

## Brand

Council green `#1E7B34` with the crest (`public/brand/ruwa-logo.jpg`), deep green `#0E3B1F` and gold `#F2B705`. Change the name, logo, colour and footer under Settings → Branding.

The interface follows the IBM Carbon Design System conventions: IBM Plex Sans and Plex Mono (self-hosted from `@fontsource`, no external requests), a gray-10 canvas with gray-20 borders, square corners, 40 px controls with Carbon-style fields and a single 1 px focus ring in the tenant's primary colour, flat data tiles with an accent bar, and Carbon tag colours. Navigation is a single registry (`src/lib/nav.ts`) that drives the dark Carbon-style sidebar and the Ctrl K command palette (`src/components/CommandPalette.tsx`), so every page is both listed and searchable, alongside live request and case matches. Workflow and category icons are chosen from a named icon set (`src/components/AppIcon.tsx`, Ant Design outlined glyphs); no emoji appear in the product. Legacy emoji values in existing data are mapped to the nearest named icon automatically and converted by `npm run db:seed:modules`.

## Key files

- `prisma/schema.prisma`, `prisma/seed.ts` (demo council), `prisma/seed-production.ts` (clean start), `src/lib/backup/*` (backups)
- `src/lib/engine.ts` (approval engine), `src/lib/validators.ts`, `src/lib/presets.ts`
- `src/lib/mailer.ts`, `src/lib/emails.ts` (email), `src/lib/security.ts`, `src/proxy.ts` (CSP)
- `src/app/api/leave/balance/route.ts`, `src/components/LeaveBalance.tsx`
- `src/components/TemplateBuilder.tsx`, `WorkflowCanvas.tsx`, `LevelSettingsForm.tsx` (workflow designer)
