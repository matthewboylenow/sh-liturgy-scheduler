import { and, asc, count, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { assignments, auditLog, liturgies, ministries, ministryMembers, positions, users } from "@/db/schema";
import { rows } from "./schedule";
import { addDaysLocal, localToUtc, todayLocal } from "./time";

/**
 * Practice mode: sample people and practice Masses for trying the whole system on any day.
 *
 * Everything it makes carries `isDemo`. Only admins and sample people see a practice Mass, only they can
 * serve at one, and nothing about one is ever sent to a real volunteer. The first practice Mass is always
 * today and its check-in is open all day, so the kiosk can be tried without waiting for a weekend.
 * Turning practice mode off deletes all of it.
 */

export const PRACTICE_LABEL = "Practice Mass";
const LAST_NAME = "Sample";
const FIRST_NAMES = [
  "Anna", "Ben", "Clara", "David", "Elena", "Frank", "Grace", "Henry", "Irene", "James", "Kate", "Louis",
  "Maria", "Noah", "Olivia", "Paul", "Quinn", "Rosa", "Sam", "Teresa", "Victor", "Wendy", "Xavier", "Zoe",
];
/** Days from today, and the time, of each practice Mass. The first is the one the kiosk shows. */
const MASSES = [
  { offset: 0, time: "23:59" },
  { offset: 3, time: "10:00" },
  { offset: 8, time: "10:00" },
];

export async function demoStatus() {
  const [[m], [p]] = await Promise.all([
    db.select({ n: count() }).from(liturgies).where(eq(liturgies.isDemo, true)),
    db.select({ n: count() }).from(users).where(eq(users.isDemo, true)),
  ]);
  return { on: (m?.n ?? 0) > 0 || (p?.n ?? 0) > 0, masses: m?.n ?? 0, people: p?.n ?? 0 };
}

/**
 * Keep the practice Masses current: when the first one has slipped into the past, move them all forward
 * by the same number of days and clear the check-ins on the one that is now today.
 */
export async function rollDemo() {
  const list = await db.select({ id: liturgies.id, date: liturgies.date, time: liturgies.time }).from(liturgies).where(eq(liturgies.isDemo, true)).orderBy(asc(liturgies.date));
  const today = todayLocal();
  if (!list.length || list[0].date >= today) return;
  const days = Math.round((Date.parse(`${today}T00:00:00Z`) - Date.parse(`${list[0].date}T00:00:00Z`)) / 86_400_000);
  for (const l of list) {
    const date = addDaysLocal(l.date, days);
    // The old date in the WHERE makes a second, simultaneous roll a no-op.
    const moved = await db
      .update(liturgies)
      .set({ date, startsAt: localToUtc(date, l.time) })
      .where(and(eq(liturgies.id, l.id), eq(liturgies.date, l.date)))
      .returning({ id: liturgies.id });
    if (!moved.length) continue;
    const seats = await db.select({ id: positions.id }).from(positions).where(eq(positions.liturgyId, l.id));
    if (seats.length)
      await db
        .update(assignments)
        .set({ checkedInAt: null, checkedInVia: null, reminderSentAt: null })
        .where(inArray(assignments.positionId, seats.map((s) => s.id)));
  }
}

/** Make the sample people and the practice Masses. Does nothing if practice mode is already on. */
export async function startDemo(actorId: string) {
  if ((await demoStatus()).on) return;
  const mins = await db.select().from(ministries).where(eq(ministries.active, true)).orderBy(asc(ministries.sortOrder));
  if (!mins.length) throw new Error("Add a ministry first.");

  // Seats: the first Mass time's counts, so a practice Mass looks like a real one. Two per ministry when there is no pattern yet.
  const pattern = await db.query.massTimes.findMany({ with: { templates: { with: { ministry: true } } }, orderBy: (t, { asc }) => [asc(t.sortOrder)] });
  let seats = pattern.map((mt) => rows(mt)).find((r) => r.length) ?? [];
  if (!seats.length) seats = mins.flatMap((m) => [0, 1].map((i) => ({ ministryId: m.id, sortOrder: i, label: `#${i + 1}` })));

  const today = todayLocal();
  const masses: { liturgy: typeof liturgies.$inferSelect; positions: (typeof positions.$inferSelect)[] }[] = [];
  for (const m of MASSES) {
    const date = addDaysLocal(today, m.offset);
    const [l] = await db
      .insert(liturgies)
      .values({ date, time: m.time, startsAt: localToUtc(date, m.time), label: PRACTICE_LABEL, title: PRACTICE_LABEL, status: "published", isDemo: true })
      .returning();
    const made = await db.insert(positions).values(seats.map((s) => ({ ...s, liturgyId: l.id }))).returning();
    masses.push({ liturgy: l, positions: made });
  }

  // Seats per ministry, in order.
  const byMinistry = new Map<string, number>();
  for (const s of seats) byMinistry.set(s.ministryId, (byMinistry.get(s.ministryId) ?? 0) + 1);
  // The ministry used to try the waitlist: the biggest one with plain numbered seats.
  const plain = (id: string) => seats.filter((s) => s.ministryId === id).every((s) => !s.label || /^#\d+$/.test(s.label));
  const waitlistMinistry = [...byMinistry.entries()].filter(([id, n]) => n >= 2 && plain(id)).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  // One sample person per seat filled today (one seat left open where a ministry has several),
  // plus two more in the waitlist ministry: one to fill its last seat, one free to join the waitlist.
  const plan: string[] = []; // ministry id per person
  for (const [ministryId, n] of byMinistry) for (let i = 0; i < (n >= 2 ? n - 1 : n); i++) plan.push(ministryId);
  if (waitlistMinistry) plan.push(waitlistMinistry, waitlistMinistry);
  const people = await db
    .insert(users)
    .values(plan.map((_, i) => ({ firstName: FIRST_NAMES[i % FIRST_NAMES.length], lastName: i < FIRST_NAMES.length ? LAST_NAME : `${LAST_NAME} ${Math.floor(i / FIRST_NAMES.length) + 1}`, status: "active" as const, isDemo: true })))
    .returning({ id: users.id });
  await db.insert(ministryMembers).values(plan.map((ministryId, i) => ({ userId: people[i].id, ministryId })));
  const membersOf = (ministryId: string) => plan.map((m, i) => (m === ministryId ? people[i].id : null)).filter((x): x is string => !!x);

  const fill: (typeof assignments.$inferInsert)[] = [];
  const seatsOf = (mass: (typeof masses)[number], ministryId: string) => mass.positions.filter((p) => p.ministryId === ministryId).sort((a, b) => a.sortOrder - b.sortOrder);
  let subMarked = false;
  for (const ministryId of byMinistry.keys()) {
    const members = membersOf(ministryId);
    const n = byMinistry.get(ministryId)!;
    // Today: everyone expected, ready to be checked in. One seat stays open in bigger ministries for a fill-in.
    seatsOf(masses[0], ministryId)
      .slice(0, n >= 2 ? n - 1 : n)
      .forEach((p, i) => fill.push({ positionId: p.id, userId: members[i], status: "confirmed", assignedById: actorId }));
    // In three days: the waitlist ministry is full, the others half full, and one person needs a sub.
    const take = ministryId === waitlistMinistry ? n : Math.ceil(n / 2);
    seatsOf(masses[1], ministryId)
      .slice(0, take)
      .forEach((p, i) => {
        const sub = !subMarked && ministryId !== waitlistMinistry && n >= 2 && i === 0;
        if (sub) subMarked = true;
        fill.push({ positionId: p.id, userId: members[i], status: sub ? "sub_requested" : "signed_up", assignedById: actorId });
      });
    // In eight days: nobody yet.
  }
  if (fill.length) await db.insert(assignments).values(fill);
  await db.insert(auditLog).values({ actorId, action: "practice.start", detail: `${people.length} sample people, ${masses.length} practice Masses` });
}

/** Delete every practice Mass and sample person, with their sign-ups, waitlist rows and sessions. */
export async function stopDemo(actorId: string) {
  const gone = await db.delete(liturgies).where(eq(liturgies.isDemo, true)).returning({ id: liturgies.id });
  const people = await db.delete(users).where(eq(users.isDemo, true)).returning({ id: users.id });
  await db.insert(auditLog).values({ actorId, action: "practice.stop", detail: `${people.length} sample people, ${gone.length} practice Masses removed` });
}
