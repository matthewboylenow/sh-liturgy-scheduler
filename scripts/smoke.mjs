/**
 * End-to-end smoke test. Runs the whole product once against a LOCAL database:
 * staff login (password + code), generate + publish 3 weeks, add a volunteer, accept invite,
 * sign up, waitlist join and promotion, passwordless login, kiosk key + locked screen + tap check-in +
 * fill-in picker, admin sees check-in, crons.
 *
 * Requirements (local only, never against Neon):
 *   - Postgres reachable by `psql` with DATABASE_URL matching (default below), migrated + seeded with
 *     ADMIN_EMAIL=matthew@sainthelen.org ADMIN_PASSWORD=password123
 *   - DEV_OTP_ECHO=true and the server started with its output going to SMOKE_LOG (codes are read from it):
 *       npm run build && PORT=3000 npm start > /tmp/next.log 2>&1 &
 *   - `npm i -D playwright` once (not in package.json on purpose; it is a dev-only tool)
 *
 *   SMOKE_LOG=/tmp/next.log PGURL="postgres://postgres@localhost:5433/liturgy" node scripts/smoke.mjs
 */
import { chromium } from "playwright";
import { execSync } from "child_process";
import fs from "fs";

const BASE = process.env.SMOKE_BASE ?? "http://localhost:3000";
const LOG = process.env.SMOKE_LOG ?? "/tmp/next.log";
const PGURL = process.env.PGURL ?? "postgres://postgres@localhost:5433/liturgy";
const log = () => fs.readFileSync(LOG, "utf8");
const lastCode = () => { const m = [...log().matchAll(/code is (\d{6})/g)]; return m.at(-1)?.[1]; };
const sql = (q) => execSync(`psql "${PGURL}" -tAc "${q.replace(/"/g, '\\"')}"`).toString().trim();

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const page = await ctx.newPage();
const shots = process.env.SMOKE_SHOTS ?? "/tmp/smoke-shots"; fs.mkdirSync(shots, { recursive: true });
const shot = (n) => page.screenshot({ path: `${shots}/${n}.png`, fullPage: true });
const step = (s) => console.log("•", s);

// 1. Staff login: password then code
step("staff login");
await page.goto(`${BASE}/admin/login`);
await shot("01-admin-login");
await page.fill("#identifier", "matthew@sainthelen.org");
await page.fill("#password", "password123");
await page.click("button[type=submit]");
await page.waitForURL(/login\/verify/);
await shot("02-verify");
const code = lastCode(); if (!code) throw new Error("no OTP in log");
await page.fill("input[name=code]", code);
await page.click("button[type=submit]");
await page.waitForURL(/\/admin$/);
await shot("03-admin-overview");

// 2. Generate schedule for the next 3 weeks and publish
step("generate schedule");
await page.goto(`${BASE}/admin/schedule`);
const today = new Date(); const to = new Date(today.getTime() + 21 * 86400000);
const iso = (d) => d.toISOString().slice(0, 10);
const gen = page.locator("form").filter({ hasText: "Add upcoming Masses" });
await gen.locator("input[name=from]").fill(iso(today));
await gen.locator("input[name=to]").fill(iso(to));
await gen.locator("input[name=publish]").check();
await gen.locator("button[type=submit]").click();
await page.waitForURL(/admin\/schedule\?/);
await shot("04-schedule-generated");
const nMasses = sql("select count(*) from liturgies where status='published'");
console.log("  published masses:", nMasses);
if (Number(nMasses) < 6) throw new Error("expected masses");

// 3. Add a volunteer in EM + Lector and grab invite token from DB
step("add volunteer");
await page.goto(`${BASE}/admin/people`);
const add = page.locator("form").filter({ hasText: "Add a person" });
await add.locator("input[name=firstName]").fill("Mary");
await add.locator("input[name=lastName]").fill("Smith");
await add.locator("input[name=phone]").fill("(908) 555-0199");
await add.locator("input[name=email]").fill("mary@example.com");
await add.locator("label:has-text('Extraordinary Ministers') input").check();
await add.locator("label:has-text('Lectors') input").check();
await add.locator("button[type=submit]").click();
await page.waitForURL(/admin\/people\/[0-9a-f-]+/);
await shot("05-person");
const inviteUrl = [...log().matchAll(/https?:\/\/[^\s]+\/invite\/[A-Za-z0-9_-]+/g)].at(-1)?.[0];
if (!inviteUrl) throw new Error("no invite url in log");

// 4. Volunteer accepts invite in a fresh context, sets password
step("volunteer accepts invite");
const vctx = await browser.newContext({ viewport: { width: 420, height: 860 }, isMobile: true });
const v = await vctx.newPage();
await v.goto(inviteUrl.replace(/^https?:\/\/[^/]+/, BASE));
await v.screenshot({ path: `${shots}/06-invite.png`, fullPage: true });
await v.fill("input[name=password]", "marypass123");
await v.fill("input[name=confirm]", "marypass123");
await v.click("button[type=submit]");
await v.waitForURL(/\/app\?welcome=1/);
await v.screenshot({ path: `${shots}/07-volunteer-home.png`, fullPage: true });

// 5. Volunteer signs up for the first open EM slot
step("volunteer signs up");
await v.goto(`${BASE}/app/schedule`);
await v.screenshot({ path: `${shots}/08-schedule.png`, fullPage: true });
await v.locator("button:has-text('open')").first().click();
await v.locator("button:has-text('Extraordinary Ministers')").click(); // Mary is in two ministries, so the sheet asks which seat
await v.locator("button:has-text('Sign up')").first().click();
await v.waitForURL(/ok=signed/);
await v.screenshot({ path: `${shots}/09-signed-up.png`, fullPage: true });
const nAssign = sql("select count(*) from assignments where status<>'declined'");
console.log("  assignments:", nAssign);
if (nAssign !== "1") throw new Error("expected 1 assignment");
await v.goto(`${BASE}/app/mine`);
await v.screenshot({ path: `${shots}/10-mine.png`, fullPage: true });

// 5b. Waitlist: fill every EM seat at a Mass two weeks out, Mary waits, one person drops, Mary gets the seat
step("waitlist");
const em = sql("select id from ministries where short_name='EM'");
const mary = sql("select id from users where email='mary@example.com'");
const wl = sql(`select l.id from liturgies l where l.starts_at > now() + interval '10 days' and not exists (select 1 from positions p join assignments a on a.position_id=p.id where p.liturgy_id=l.id and a.user_id='${mary}') order by l.starts_at limit 1`);
sql(`insert into users (first_name,last_name,email,status) select 'Filler', n::text, 'filler'||n||'@example.com', 'active' from generate_series(1,12) n on conflict do nothing`);
sql(`insert into assignments (position_id,user_id) select p.id, u.id from (select id, row_number() over () n from positions where liturgy_id='${wl}' and ministry_id='${em}') p join (select id, row_number() over () n from users where email like 'filler%') u using (n)`);
await v.goto(`${BASE}/app/liturgy/${wl}`);
await v.click("button:has-text('Join waitlist')");
await v.waitForURL(/ok=waitlist/);
await v.screenshot({ path: `${shots}/09b-waitlist.png`, fullPage: true });
if (sql(`select count(*) from waitlist where user_id='${mary}'`) !== "1") throw new Error("waitlist row missing");
const victim = sql(`select a.id from assignments a join positions p on p.id=a.position_id where p.liturgy_id='${wl}' and p.ministry_id='${em}' and a.status<>'declined' limit 1`);
await page.goto(`${BASE}/admin/schedule/${wl}`);
if (!(await page.textContent("body")).includes("Waitlist")) throw new Error("admin page missing waitlist");
page.once("dialog", (d) => d.accept());
await page.locator(`form:has(input[value="${victim}"]) button:has-text("Remove")`).click();
await page.waitForURL(/moved%20up|moved\+up/);
if (sql(`select count(*) from assignments a join positions p on p.id=a.position_id where p.liturgy_id='${wl}' and a.user_id='${mary}' and a.status<>'declined'`) !== "1") throw new Error("waitlist promotion failed");
if (sql(`select count(*) from waitlist where user_id='${mary}'`) !== "0") throw new Error("waitlist row not cleared");
console.log("  promoted from waitlist");

// 6. Volunteer passwordless login flow (sign out, text me a code)
step("volunteer code login");
await v.goto(`${BASE}/api/auth/logout`);
await v.goto(`${BASE}/login`);
await v.fill("#destination", "908-555-0199");
await v.click("button[type=submit]");
await v.waitForURL(/login\/verify/);
await v.fill("input[name=code]", lastCode());
await v.click("button[type=submit]");
await v.waitForURL(/\/app$/);
console.log("  code login ok");

// 7. Kiosk: create key, move Mary's mass to today, check in
step("kiosk");
await page.goto(`${BASE}/admin/kiosks`);
const kf = page.locator("form").filter({ hasText: "Add a screen" });
await kf.locator("input[name=name]").fill("Sacristy");
await kf.locator("button").click();
await page.waitForURL(/newKey=/);
const key = new URL(page.url()).searchParams.get("newKey");
// move the liturgy Mary is on to today so it shows on the kiosk
const lid = sql(`select l.id from assignments a join positions p on p.id=a.position_id join liturgies l on l.id=p.liturgy_id where a.status<>'declined' and a.user_id='${mary}' order by a.created_at limit 1`);
const todayNY = sql("select (now() at time zone 'America/New_York')::date");
// two hours out: the screen is locked and shows no names
sql(`update liturgies set date='${todayNY}', starts_at=now()+interval '2 hours' where id='${lid}'`);
const kctx = await browser.newContext({ viewport: { width: 1024, height: 600 } });
const k = await kctx.newPage();
await k.goto(`${BASE}/kiosk?key=${key}`);
await k.waitForURL(/\/kiosk$/);
await k.waitForSelector("text=Check-in opens at");
if (await k.locator("text=Mary Smith").count()) throw new Error("locked kiosk shows names");
await k.screenshot({ path: `${shots}/10b-kiosk-locked.png` });
const maryA = sql(`select a.id from assignments a join positions p on p.id=a.position_id where p.liturgy_id='${lid}' and a.user_id='${mary}' and a.status<>'declined'`);
const early = await k.request.post(`${BASE}/api/kiosk/checkin`, { data: { assignmentId: maryA } });
if (early.status() !== 400) throw new Error("check-in allowed outside the window");
// fifteen minutes out: inside the window
sql(`update liturgies set starts_at=now()+interval '15 minutes' where id='${lid}'`);
await k.reload();
await k.waitForSelector("button:has-text('Mary Smith')");
await k.screenshot({ path: `${shots}/11-kiosk.png` });
await k.click("button:has-text('Mary Smith')");
await k.click("button:has-text(\"Yes, I'm here\")");
await k.waitForSelector("text=checked in");
await k.waitForTimeout(1500);
await k.screenshot({ path: `${shots}/12-kiosk-checked-in.png` });
const checked = sql(`select count(*) from assignments where checked_in_at is not null and user_id='${mary}'`);
console.log("  checked in:", checked);
if (checked !== "1") throw new Error("check-in failed");
// fill-in flow on an open slot
await k.locator("button:has-text('Fill in')").first().click();
await k.waitForSelector("text=Who is covering");
await k.screenshot({ path: `${shots}/13-kiosk-fill.png` });

// 7b. Sacristy screen: its own key, every weekend Mass a tap away, names only, and neither key opens the other screen
step("sacristy screen");
await page.goto(`${BASE}/admin/kiosks`);
const sf = page.locator("form").filter({ hasText: "Add a screen" });
await sf.locator("input[name=name]").fill("Priests");
await sf.locator("input[value=sacristy]").check();
await sf.locator("button").click();
await page.waitForURL(/newKey=/);
await shot("13b-admin-screens");
const skey = new URL(page.url()).searchParams.get("newKey");
if ((await k.request.get(`${BASE}/api/sacristy/weekend`)).status() !== 401) throw new Error("a check-in key opens the weekend");
const sctx = await browser.newContext({ viewport: { width: 1920, height: 1080 } });
const s = await sctx.newPage();
if ((await s.request.get(`${BASE}/api/sacristy/weekend`)).status() !== 401) throw new Error("weekend open without a key");
await s.goto(`${BASE}/sacristy?key=${skey}`);
await s.waitForURL(/\/sacristy$/);
await s.waitForSelector("nav[aria-label=Masses] button");
if ((await s.request.get(`${BASE}/api/kiosk/today`)).status() !== 401) throw new Error("a sacristy key opens check-in");
if (!(await s.textContent("body")).includes("Mary Smith")) throw new Error("today's Mass is not the one on screen");
if (/555|phone|userId|assignmentId/.test(await (await s.request.get(`${BASE}/api/sacristy/weekend`)).text())) throw new Error("weekend data carries more than names");
await s.screenshot({ path: `${shots}/13c-sacristy.png` });
const first = await s.textContent("h1");
await s.locator("nav[aria-label=Masses] button").last().click();
if ((await s.textContent("h1")) === first) throw new Error("tapping a Mass did not switch to it");
sql(`update kiosks set active=false where name='Priests'`);
await s.reload();
await s.waitForSelector("text=This screen is not set up yet");

// 8. Admin liturgy detail shows check-in
await page.goto(`${BASE}/admin/schedule/${lid}`);
await shot("14-admin-liturgy");
const txt = await page.textContent("body");
if (!txt.includes("checked in")) throw new Error("admin page missing check-in");

// 9. Reminder cron
step("cron");
const r = await (await fetch(`${BASE}/api/cron/reminders`)).json();
console.log("  reminders:", JSON.stringify(r));
const o = await (await fetch(`${BASE}/api/cron/open-slots`)).json();
console.log("  open-slots digest:", JSON.stringify(o));

await browser.close();
console.log("ALL OK");
