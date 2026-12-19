import { and, asc, eq, gte, ne } from "drizzle-orm";
import { db } from "@/db";
import { assignments, auditLog, liturgies, ministries, ministryMembers, positions, users, waitlist } from "@/db/schema";
import type { SessionUser } from "./auth";
import { notifyMinistryOpenSlot } from "./alerts";
import { awayOn, onBlackout } from "./blackouts";
import { env } from "./env";
import { emailShell, sendEmail, sendSms } from "./notify";
import { ScheduleError, seatRole, mayServeAt } from "./schedule";
import { getSettings, signupOpen } from "./settings";
import { fmtDate, fmtDateLong, fmtTime } from "./time";

/**
 * A seat that opens this close to Mass is not handed to the waitlist, because the person may not see the
 * message in time. The whole ministry gets the usual open-slot text instead and the first to tap takes it.
 */
export const AUTO_FILL_HOURS = 24;

export type WaitlistEntry = {
  id: string;
  ministryId: string;
  role: string;
  userId: string;
  createdAt: Date;
  user: { id: string; firstName: string; lastName: string };
};

/** Everyone waiting at one Mass, earliest first. */
export async function waitlistFor(liturgyId: string): Promise<WaitlistEntry[]> {
  return db.query.waitlist.findMany({
    where: eq(waitlist.liturgyId, liturgyId),
    orderBy: [asc(waitlist.createdAt)],
    columns: { id: true, ministryId: true, role: true, userId: true, createdAt: true },
    with: { user: { columns: { id: true, firstName: true, lastName: true } } },
  });
}

/** One person's waitlist entries for Masses still to come. */
export async function myWaitlist(userId: string) {
  return db
    .select({
      id: waitlist.id,
      role: waitlist.role,
      liturgy: liturgies,
      ministry: { id: ministries.id, name: ministries.name, shortName: ministries.shortName, color: ministries.color },
    })
    .from(waitlist)
    .innerJoin(liturgies, eq(liturgies.id, waitlist.liturgyId))
    .innerJoin(ministries, eq(ministries.id, waitlist.ministryId))
    .where(and(eq(waitlist.userId, userId), gte(liturgies.startsAt, new Date()), eq(liturgies.status, "published")))
    .orderBy(asc(liturgies.startsAt));
}

export async function joinWaitlist(user: SessionUser, liturgyId: string, ministryId: string, role: string) {
  const l = await db.query.liturgies.findFirst({
    where: eq(liturgies.id, liturgyId),
    with: { positions: { with: { assignments: true } } },
  });
  if (!l || l.status !== "published") throw new ScheduleError("That Mass is not open for sign-up.");
  if (l.startsAt < new Date()) throw new ScheduleError("That Mass has already happened.");
  if (!mayServeAt(user, l)) throw new ScheduleError("That Mass is not open for sign-up.");
  if (!user.ministryIds.includes(ministryId)) throw new ScheduleError("You are not a member of that ministry.");
  if (!signupOpen(await getSettings(), l.date)) throw new ScheduleError("Sign-up for that Mass is not open yet.");
  if (await onBlackout(user.id, l.date)) throw new ScheduleError("You marked yourself away on that date.");

  const live = (p: (typeof l.positions)[number]) => p.assignments.find((a) => a.status !== "declined");
  if (l.positions.some((p) => live(p)?.userId === user.id)) throw new ScheduleError("You are already serving at that Mass.");
  const seats = l.positions.filter((p) => p.ministryId === ministryId && seatRole(p.label) === role);
  if (!seats.length) throw new ScheduleError("That Mass has no seats of that kind.");
  if (seats.some((p) => !live(p) || live(p)!.status === "sub_requested")) throw new ScheduleError("A seat is open. Sign up instead.");

  await db.insert(waitlist).values({ liturgyId, ministryId, role, userId: user.id }).onConflictDoNothing();
  await db.insert(auditLog).values({ actorId: user.id, action: "waitlist.join", subjectType: "liturgy", subjectId: liturgyId, detail: role || null });
}

/** Remove a waitlist row. Volunteers pass their own id as `ownerId`; staff pass nothing. */
export async function leaveWaitlist(id: string, actorId: string, ownerId?: string) {
  const conds = [eq(waitlist.id, id)];
  if (ownerId) conds.push(eq(waitlist.userId, ownerId));
  const [row] = await db.delete(waitlist).where(and(...conds)).returning();
  if (row) await db.insert(auditLog).values({ actorId, action: "waitlist.leave", subjectType: "liturgy", subjectId: row.liturgyId });
  return row ?? null;
}

/**
 * Give an open (or sub-requested) seat to the first eligible person waiting for it, and tell them.
 * Returns who got it, or null when nobody was waiting, the Mass is too close, or the seat is not open.
 */
export async function fillFromWaitlist(positionId: string) {
  const pos = await db.query.positions.findFirst({
    where: eq(positions.id, positionId),
    with: { liturgy: true, ministry: true, assignments: true },
  });
  if (!pos || pos.liturgy.status !== "published") return null;
  if (pos.liturgy.startsAt.getTime() - Date.now() < AUTO_FILL_HOURS * 3600_000) return null;
  const live = pos.assignments.find((a) => a.status !== "declined");
  if (live && live.status !== "sub_requested") return null;

  const queue = await db
    .select({ w: waitlist, u: users })
    .from(waitlist)
    .innerJoin(users, eq(users.id, waitlist.userId))
    // Still a member: someone taken out of the ministry after joining the waitlist is passed over.
    .innerJoin(ministryMembers, and(eq(ministryMembers.userId, waitlist.userId), eq(ministryMembers.ministryId, waitlist.ministryId)))
    .where(and(eq(waitlist.liturgyId, pos.liturgyId), eq(waitlist.ministryId, pos.ministryId), eq(waitlist.role, seatRole(pos.label))))
    .orderBy(asc(waitlist.createdAt));
  if (!queue.length) return null;
  const away = await awayOn(queue.map((q) => q.u.id), pos.liturgy.date);

  for (const { w, u } of queue) {
    if (u.status !== "active" || away.has(u.id) || u.id === live?.userId) continue;
    const serving = await db
      .select({ id: assignments.id })
      .from(assignments)
      .innerJoin(positions, eq(positions.id, assignments.positionId))
      .where(and(eq(positions.liturgyId, pos.liturgyId), eq(assignments.userId, u.id), ne(assignments.status, "declined")))
      .limit(1);
    if (serving[0]) {
      await db.delete(waitlist).where(eq(waitlist.id, w.id));
      continue;
    }

    // Reserve this person by taking their rows for this Mass off the waitlist in one statement. Two seats
    // freed at the same moment both read the same queue; only one of them gets rows back here.
    const reserved = await db.delete(waitlist).where(and(eq(waitlist.liturgyId, pos.liturgyId), eq(waitlist.userId, u.id))).returning();
    if (!reserved.some((r) => r.id === w.id)) {
      if (reserved.length) await db.insert(waitlist).values(reserved).onConflictDoNothing();
      continue;
    }

    if (live) await db.update(assignments).set({ status: "declined", updatedAt: new Date() }).where(eq(assignments.id, live.id));
    try {
      await db.insert(assignments).values({ positionId, userId: u.id, status: "signed_up" });
    } catch {
      await db.insert(waitlist).values(reserved).onConflictDoNothing(); // someone took the seat in the same moment; keep their place
      return null;
    }
    await db.insert(auditLog).values({ actorId: u.id, action: "waitlist.promote", subjectType: "position", subjectId: positionId, detail: `${u.firstName} ${u.lastName}` });

    const when = `${fmtDateLong(pos.liturgy.date)} at ${fmtTime(pos.liturgy.time)}`;
    const seat = `${pos.ministry.shortName}${seatRole(pos.label) ? ` (${seatRole(pos.label)})` : ""}`;
    const url = `${env.appUrl()}/app/liturgy/${pos.liturgyId}`;
    const text = `${env.parishName()} Liturgy: a seat opened and you are off the waitlist. You are serving as ${seat} on ${when}. If you cannot make it: ${url}`;
    if (u.notifySms && u.phone) await sendSms(u.phone, text, { userId: u.id, kind: "waitlist_promoted" });
    if (u.email && (u.notifyEmail || !(u.notifySms && u.phone)))
      await sendEmail(
        u.email,
        `You are serving: ${pos.ministry.shortName} on ${fmtDate(pos.liturgy.date)} ${fmtTime(pos.liturgy.time)}`,
        emailShell(
          "You are off the waitlist",
          `<p>A seat opened. You are serving as <strong>${pos.ministry.name}</strong>${seatRole(pos.label) ? ` (${seatRole(pos.label)})` : ""} on <strong>${when}</strong>.</p>
           <p><a href="${url}" style="display:inline-block;background:#1F346D;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">See the Mass</a></p>`,
        ),
        { userId: u.id, kind: "waitlist_promoted" },
        text,
      );

    // The person who asked for a sub is off the hook; tell them.
    if (live) {
      const [prev] = await db.select().from(users).where(eq(users.id, live.userId));
      const note = `${env.parishName()} Liturgy: ${u.firstName} ${u.lastName} is covering your ${pos.ministry.shortName} seat on ${when}. You are off the schedule for that Mass.`;
      if (prev?.notifySms && prev.phone) await sendSms(prev.phone, note, { userId: prev.id, kind: "sub_covered" });
      else if (prev?.notifyEmail && prev.email) await sendEmail(prev.email, `Your ${pos.ministry.shortName} seat on ${fmtDate(pos.liturgy.date)} is covered`, emailShell("Your seat is covered", `<p>${note}</p>`), { userId: prev.id, kind: "sub_covered" }, note);
    }
    return { user: { id: u.id, firstName: u.firstName, lastName: u.lastName } };
  }
  return null;
}

/**
 * Call when a seat is dropped or flagged as needing a sub. The waitlist gets it first; with nobody waiting,
 * and the Mass within 10 days, the rest of the ministry hears about it (unless `quiet`, for staff edits).
 */
export async function seatOpened(positionId: string, opts: { excludeUserId?: string; quiet?: boolean } = {}) {
  const promoted = await fillFromWaitlist(positionId);
  if (promoted || opts.quiet) return promoted;
  const pos = await db.query.positions.findFirst({ where: eq(positions.id, positionId), with: { liturgy: true } });
  if (!pos || pos.liturgy.status !== "published") return null;
  const daysOut = (pos.liturgy.startsAt.getTime() - Date.now()) / 86400_000;
  if (daysOut > 0 && daysOut <= 10 && signupOpen(await getSettings(), pos.liturgy.date)) await notifyMinistryOpenSlot(pos.ministryId, pos.liturgy, opts.excludeUserId);
  return null;
}
