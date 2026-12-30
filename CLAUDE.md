@AGENTS.md

# Saint Helen Liturgy Scheduler: project notes for Claude Code

Weekend liturgy ministry scheduling and sacristy check-in for the Parish Community of Saint Helen (Westfield, NJ). Replaces SignUpGenius. Owner: Matthew Boyle (Director of Communications, also builds it). Stakeholder: Adrian Soltys, Director of Worship, who wants the sacristy kiosk.

Read `docs/NEXT-STEPS.md` for what is done and what is next. Read `DESIGN.md` before any UI change and `PRODUCT.md` for audience and constraints. Both outrank your own taste.

## Stack

Next.js 16 (App Router, server actions, `proxy.ts` not `middleware.ts`, async `params`/`cookies()`), TypeScript strict, Tailwind v4 (`@theme` in `src/app/globals.css`, no config file), Drizzle ORM, Neon Postgres in production via `@neondatabase/serverless` HTTP driver, node-postgres for any non-Neon `DATABASE_URL` (local dev). Twilio (SMS), Resend (email), hand-rolled Entra ID OIDC. Deployed on Vercel from `main`. No next-auth, no Prisma, no shadcn CLI; do not add them.

## Commands

```
npm run dev                 # local dev
npm run build && npm start  # production parity (kill the old next-server before restarting; a stale one serves the old build)
npm run lint                # eslint, must be clean
npx tsc --noEmit            # must be clean
npm run db:generate         # after ANY change to src/db/schema.ts: writes drizzle/*.sql. Commit the SQL.
npm run db:migrate          # applies drizzle/ to DATABASE_URL through the app's driver (Neon HTTP or node-postgres); db:migrate:kit is the drizzle-kit equivalent
npm run seed                # ministries, Mass times, position templates, first admin (ADMIN_* env vars). Idempotent.
npm run cron:reminders      # run a cron locally
npm run cron:open-slots
node scripts/smoke.mjs      # full end-to-end run against a local Postgres (see header of the file)
```

Never run `db:push` or `db:migrate` against Neon casually. Schema changes go: edit `schema.ts` -> `db:generate` -> review the SQL -> commit -> `db:migrate` with the production URL, once, deliberately.

## Where things live

```
src/db/schema.ts        every table. Read it first for any data question.
src/lib/auth.ts         sessions (cookie sh_session, hashed token in DB), passwords (bcrypt), OTP codes, invites, requireUser/requireStaff/requireAdmin/canManageMinistry
src/lib/microsoft.ts    Entra ID authorization-code + PKCE; matches existing staff by entraOid or email only
src/lib/schedule.ts     getLiturgies (relational query), claimPosition, changeAssignment, coverage, ScheduleError
src/lib/alerts.ts       notifyMinistryOpenSlot, sendReminders, sendOpenSlotDigests
src/lib/notify.ts       sendSms / sendEmail with notification_log rows; DEV_OTP_ECHO prints instead of sending
src/lib/waitlist.ts     joinWaitlist, fillFromWaitlist, seatOpened (call it whenever a seat is dropped or needs a sub)
src/lib/settings.ts     app_settings JSON: no-show alert, sign-up window (signupOpen), check-in screen window
src/lib/kiosk.ts        kiosk cookie sh_kiosk, kioskToday() shape, checkInWindow / checkInOpen
src/lib/demo.ts         practice mode: startDemo / stopDemo / rollDemo. Sample people and practice Masses carry isDemo.
src/lib/presiders.ts    presider schedule PDF -> Claude (structured output) -> review -> assignments. KNOWN_PRESIDERS hardcodes TPN.
src/lib/time.ts         everything timezone. Dates are YYYY-MM-DD local strings, times "HH:mm", startsAt is UTC computed with America/New_York.
src/app/(auth)/         login, verify, invite pages + actions.ts
src/app/app/            volunteer portal + actions.ts
src/app/admin/          staff area + actions.ts (one big file, grouped by section). Nav is Overview, Schedule, People, Reports, Setup; Mass times, Ministries, Settings, Kiosks and Log hang off the Setup page.
src/app/kiosk/          board.tsx is the only client component of size
src/app/api/            microsoft oauth, kiosk json api, cron routes, twilio inbound webhook
src/components/         shell (header/nav/pills), liturgy-card (the sign-up card), ui (SubmitButton, Alert, ConfirmButton), login-form, flash
scripts/                seed.ts, run-cron.ts, smoke.mjs
drizzle/                migrations. 0000_initial.sql is the baseline.
vercel.json             two crons
```

## Rules of the codebase

- Data model in one sentence: `massTimes` (weekly pattern) + `positionTemplates` (counts) generate `liturgies` (dated Masses) with `positions` (one row per seat); a volunteer claiming a seat creates an `assignments` row; a partial unique index (`status <> 'declined'`) guarantees one live assignment per seat. Presider and Deacon are ministries. `checkedInAt` on the assignment is the check-in.
- Authorization lives in server actions and lib, not in `proxy.ts`. `proxy.ts` only bounces missing-cookie requests to the right login page. Every action calls `requireUser`/`requireStaff`/`requireAdmin` and, for ministry-scoped work, `canManageMinistry`.
- Volunteers only ever see sign-up buttons for `user.ministryIds`. Coordinators only manage `user.coordinatorOf`. Keep it that way.
- Mutations are server actions that `redirect()` back with `?ok=` or `?error=` in the query string; pages render them through `<Flash>` or `<Alert>`. No client state libraries.
- `db` is a lazy Proxy so importing it never fails at build. Neon HTTP driver has no interactive transactions; rely on unique indexes and single statements for atomicity (claimPosition already does).
- Email/SMS copy lives next to the code that sends it. Keep it short. No em dashes anywhere, in UI or messages. "Saint Helen", never "St. Helen's". "Mass", "slot", "sub". Before writing any user-facing sentence, read "Voice and copy" in DESIGN.md: no helper text that restates the control, no reassurance, no exclamation points, no page subtitles that describe the page.
- Staff (admin, coordinator) get an OTP after password unless the device carries a valid `sh_trust` cookie ("Remember this device", 30 days, signed JWT). No other bypass.
- `users.isSuperAdmin` is the only way to grant or remove the admin role or edit another admin; it is set by hand in the database, never from the UI. Admins can sign in as volunteers and leads (People -> "Sign in as"); the admin's own session is parked in `sh_admin_session` and every start/stop is in the audit log.
- Ministry "leads" are `ministry_members.isCoordinator`; the role enum still says `coordinator`.
- Kiosk routes authenticate with the `sh_kiosk` cookie only and are limited to today's published Masses, and writes only inside the check-in window (Settings: opens 30 minutes before, closes 3 after). The screen shows one Mass, and nothing but a clock outside the window. Do not widen that. Undo and fill-ins at the screen ask for the staff PIN when one is set (Settings; bcrypt hash in `app_settings`, checked by `checkKioskPin`, five wrong tries lock PIN actions on that kiosk for ten minutes). Checking in never asks for it.
- `/sacristy` is the read-only weekend view for the priests' sacristy (`src/lib/sacristy.ts`). It uses the same `sh_kiosk` cookie, but `kiosks.kind` decides what a key opens: `getKiosk()` accepts check-in screens only, `getKiosk("sacristy")` sacristy screens only. The check-in screen stands where anyone can reach it, so its key must never open the weekend. The sacristy payload is names, roles and check-ins; keep phone numbers and ids out of it. Practice Masses never appear there.
- Practice mode (Settings) makes sample people and practice Masses, all flagged `isDemo`, and deletes them when turned off. `getLiturgies` leaves practice Masses out unless `practice: true` is passed, so crons, reports and volunteer pages never see them. Only admins and sample people see or serve at one (`seesPractice`, `mayServeAt`), sample people never appear on a real Mass, and nothing about a practice Mass goes to a real volunteer. The first practice Mass is always today (`rollDemo`) and open on the kiosk all day; a real Mass in its window comes first. Any new query on Masses or people has to keep these rules.
- A freed seat goes through `seatOpened`: the first eligible person on the waitlist gets it and is told, unless the Mass is under 24 hours away, in which case the ministry gets the open-slot text. Volunteer sign-up and waitlist joins respect `signupOpen`; staff assignment does not.

## Verification standard

UI work is not done until it has been opened in a real browser with `playwright-cli` at desktop and 390px, interacted with, screenshotted, and looked at. Follow the `frontend-loop` skill. Run `npm run lint` and `npx tsc --noEmit` before every commit. For anything touching sign-up, check-in, or auth, run `node scripts/smoke.mjs` against a local Postgres.

## Environment

See `.env.example`. Local dev uses `.env.local` with a local Postgres URL and `DEV_OTP_ECHO=true` so codes print to the terminal. Never commit `.env*`. Never set `DEV_OTP_ECHO=true` in Vercel production for longer than a debugging session; it writes codes to the function logs.
