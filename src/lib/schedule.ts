import { and, asc, eq, gte, inArray, lte, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { assignments, liturgies, positions, ministries, ministryMembers, users, auditLog, waitlist, type Liturgy, type MassTime } from "@/db/schema";
import { addDaysLocal, localToUtc, todayLocal } from "./time";
import type { SessionUser } from "./auth";
import { onBlackout } from "./blackouts";
import { canManageMinistry } from "./auth";
import { getSettings, signupOpen } from "./settings";

export type PositionWithAssignment = {
  id: string;
  liturgyId: string;
  ministryId: string;
  label: string | null;
  sortOrder: number;
  ministry: { id: string; name: string; shortName: string; color: string; checkInEnabled: boolean; sortOrder: number };
  assignments: {
    id: string;
    status: "signed_up" | "confirmed" | "sub_requested" | "declined";
    userId: string;
    checkedInAt: Date | null;
    user: { id: string; firstName: string; lastName: string; phone: string | null };
  }[];
};

export type LiturgyFull = Liturgy & { positions: PositionWithAssignment[] };

export const LIVE = ["signed_up", "confirmed", "sub_requested"] as const;

/** The role a seat label stands for: "Guitar 2" -> "Guitar", "#3" or none -> "". */
export function seatRole(label: string | null) {
  return label && !/^#\d+$/.test(label) ? label.replace(/\s\d+$/, "") : "";
}

/** The single live assignment for a position, if any. */
export function liveAssignment(p: PositionWithAssignment) {
  return p.assignments.find((a) => a.status !== "declined") ?? null;
}

/** Practice Masses (practice mode, src/lib/demo.ts) are for admins and sample people only. */
export function seesPractice(user: { role: string; isDemo: boolean }) {
  return user.isDemo || user.role === "admin";
}

/** Sample people serve at practice Masses only; real volunteers never do (admins may, to try things on their own account). */
export function mayServeAt(user: { role: string; isDemo: boolean }, liturgy: { isDemo: boolean }) {
  return liturgy.isDemo ? seesPractice(user) : !user.isDemo;
}

/**
 * `practice`: whether practice Masses are included. Left out unless asked for, so reminders, digests,
 * reports and volunteer pages never pick one up by accident. A lookup by id returns whatever it names.
 */
export async function getLiturgies(opts: {
  from?: string;
  to?: string;
  statuses?: Liturgy["status"][];
  ids?: string[];
  practice?: boolean;
}): Promise<LiturgyFull[]> {
  const conds = [];
  if (!opts.practice && !opts.ids?.length) conds.push(eq(liturgies.isDemo, false));
  if (opts.from) conds.push(gte(liturgies.date, opts.from));
  if (opts.to) conds.push(lte(liturgies.date, opts.to));
  if (opts.statuses?.length) conds.push(inArray(liturgies.status, opts.statuses));
  if (opts.ids?.length) conds.push(inArray(liturgies.id, opts.ids));

  const rows = await db.query.liturgies.findMany({
    where: conds.length ? and(...conds) : undefined,
    orderBy: [asc(liturgies.startsAt)],
    with: {
      positions: {
        orderBy: [asc(positions.sortOrder)],
        with: {
          ministry: {
            columns: { id: true, name: true, shortName: true, color: true, checkInEnabled: true, sortOrder: true },
          },
          assignments: {
            columns: { id: true, status: true, userId: true, checkedInAt: true },
            with: { user: { columns: { id: true, firstName: true, lastName: true, phone: true } } },
          },
        },
      },
    },
  });
  // Sort positions by ministry order then position order
  for (const l of rows) {
    l.positions.sort((a, b) => a.ministry.sortOrder - b.ministry.sortOrder || a.sortOrder - b.sortOrder);
  }
  return rows as LiturgyFull[];
}

export async function getLiturgy(id: string): Promise<LiturgyFull | null> {
  const rows = await getLiturgies({ ids: [id] });
  return rows[0] ?? null;
}

/** Upcoming published liturgies, default next 8 weeks. */
export async function getUpcomingPublished(weeks = 8, practice = false) {
  const from = todayLocal();
  return getLiturgies({ from, to: addDaysLocal(from, weeks * 7), statuses: ["published"], practice });
}

/** Group positions by ministry for display. */
export function groupByMinistry(l: LiturgyFull) {
  const map = new Map<string, { ministry: PositionWithAssignment["ministry"]; positions: PositionWithAssignment[] }>();
  for (const p of l.positions) {
    const g = map.get(p.ministryId) ?? { ministry: p.ministry, positions: [] };
    g.positions.push(p);
    map.set(p.ministryId, g);
  }
  return [...map.values()].sort((a, b) => a.ministry.sortOrder - b.ministry.sortOrder);
}

export function coverage(l: LiturgyFull) {
  const total = l.positions.length;
  const filled = l.positions.filter((p) => {
    const a = liveAssignment(p);
    return a && a.status !== "sub_requested";
  }).length;
  const subs = l.positions.filter((p) => liveAssignment(p)?.status === "sub_requested").length;
  return { total, filled, open: total - filled, subs };
}

/** Create one dated Mass from a Mass time, with one position row per seat in its template. */
export async function createLiturgyFromMassTime(
  mt: MassTime & { templates: { ministryId: string; role: string; count: number; ministry: { active: boolean } }[] },
  date: string,
  opts: { status?: Liturgy["status"]; title?: string | null } = {},
) {
  const [l] = await db
    .insert(liturgies)
    .values({
      massTimeId: mt.id,
      date,
      time: mt.time,
      startsAt: localToUtc(date, mt.time),
      label: mt.label,
      location: mt.location,
      title: opts.title ?? null,
      status: opts.status ?? "draft",
    })
    .returning();
  if (rows(mt).length) await db.insert(positions).values(rows(mt).map((r) => ({ ...r, liturgyId: l.id })));
  return l;
}

/** The seat rows a Mass time's template produces: "#1", "#2" for plain ministries, "Vocals 1", "Guitar" for roles. */
export function rows(mt: { templates: { ministryId: string; role: string; count: number; ministry: { active: boolean } }[] }) {
  const out: { ministryId: string; sortOrder: number; label: string | null }[] = [];
  const perMinistry = new Map<string, number>();
  for (const t of mt.templates.filter((t) => t.ministry.active)) {
    for (let i = 0; i < t.count; i++) {
      const n = perMinistry.get(t.ministryId) ?? 0;
      perMinistry.set(t.ministryId, n + 1);
      const label = t.role ? (t.count > 1 ? `${t.role} ${i + 1}` : t.role) : t.count > 1 ? `#${i + 1}` : null;
      out.push({ ministryId: t.ministryId, sortOrder: n, label });
    }
  }
  return out;
}

/**
 * Bring every upcoming Mass generated from the pattern in line with the current position counts.
 * Adds missing seats, relabels kept ones, and removes extra seats only when nobody holds them.
 */
export async function syncUpcomingToPattern(from = todayLocal()) {
  const pattern = await db.query.massTimes.findMany({ with: { templates: { with: { ministry: true } } } });
  const upcoming = await db.query.liturgies.findMany({
    where: and(gte(liturgies.date, from), ne(liturgies.status, "cancelled")),
    with: { positions: { with: { assignments: true } } },
  });
  // "#1" and no label are the same seat; "Guitar" and "Guitar 1" are the same seat.
  const norm = (label: string | null) => (!label ? "#1" : /^#\d+$/.test(label) || /\s\d+$/.test(label) ? label : `${label} 1`);
  let added = 0, removed = 0, masses = 0;
  for (const l of upcoming) {
    const mt = pattern.find((p) => p.id === l.massTimeId);
    if (!mt) continue;
    const desired = rows(mt);
    const existing = [...l.positions];
    const used = new Set<string>();
    const inserts: { liturgyId: string; ministryId: string; sortOrder: number; label: string | null }[] = [];
    let changed = false;
    for (const d of desired) {
      const match = existing.find((p) => !used.has(p.id) && p.ministryId === d.ministryId && norm(p.label) === norm(d.label));
      if (match) {
        used.add(match.id);
        if (match.label !== d.label || match.sortOrder !== d.sortOrder) {
          await db.update(positions).set({ label: d.label, sortOrder: d.sortOrder }).where(eq(positions.id, match.id));
          changed = true;
        }
      } else inserts.push({ liturgyId: l.id, ...d });
    }
    for (const p of existing) {
      if (used.has(p.id)) continue;
      if (p.assignments.some((a) => a.status !== "declined")) continue; // someone holds it, leave it
      await db.delete(positions).where(eq(positions.id, p.id));
      removed++;
      changed = true;
    }
    if (inserts.length) {
      await db.insert(positions).values(inserts);
      added += inserts.length;
      changed = true;
    }
    if (changed) masses++;
  }
  return { masses, added, removed };
}

export class ScheduleError extends Error {}

/** Volunteer claims an open (or sub-requested) position. */
export async function claimPosition(user: SessionUser, positionId: string, actorId?: string) {
  const pos = await db.query.positions.findFirst({
    where: eq(positions.id, positionId),
    with: { liturgy: true, assignments: true },
  });
  if (!pos) throw new ScheduleError("That slot no longer exists.");
  const acting = actorId ?? user.id;
  const isSelf = acting === user.id;
  if (!mayServeAt(user, pos.liturgy)) throw new ScheduleError(pos.liturgy.isDemo ? "Practice Masses are for sample people and admins." : "Sample people serve at practice Masses only.");

  if (isSelf) {
    if (pos.liturgy.status !== "published") throw new ScheduleError("That Mass is not open for sign-up.");
    if (pos.liturgy.startsAt < new Date()) throw new ScheduleError("That Mass has already happened.");
    if (!user.ministryIds.includes(pos.ministryId)) throw new ScheduleError("You are not a member of that ministry.");
    if (!signupOpen(await getSettings(), pos.liturgy.date)) throw new ScheduleError("Sign-up for that Mass is not open yet.");
  }

  const live = pos.assignments.find((a) => a.status !== "declined");
  if (live && live.userId === user.id) throw new ScheduleError("You already have that slot.");
  if (live && live.status !== "sub_requested") throw new ScheduleError("That slot is taken.");

  // One seat per person per Mass. Serving Saturday and again Sunday is allowed.
  const already = await db
    .select({ id: assignments.id })
    .from(assignments)
    .innerJoin(positions, eq(positions.id, assignments.positionId))
    .where(and(eq(positions.liturgyId, pos.liturgyId), eq(assignments.userId, user.id), ne(assignments.status, "declined")))
    .limit(1);
  if (already[0] && isSelf) throw new ScheduleError("You are already serving at that Mass.");
  if (isSelf && (await onBlackout(user.id, pos.liturgy.date))) throw new ScheduleError("You marked yourself away on that date.");

  if (live) {
    // taking over a sub request
    await db.update(assignments).set({ status: "declined", updatedAt: new Date() }).where(eq(assignments.id, live.id));
  }
  try {
    await db.insert(assignments).values({
      positionId,
      userId: user.id,
      status: "signed_up",
      assignedById: isSelf ? null : acting,
    });
  } catch {
    throw new ScheduleError("Someone took that slot a moment ago.");
  }
  // Serving now, so no longer waiting for a seat at this Mass.
  await db.delete(waitlist).where(and(eq(waitlist.liturgyId, pos.liturgyId), eq(waitlist.userId, user.id)));
  await db.insert(auditLog).values({
    actorId: acting,
    action: isSelf ? "assignment.claim" : "assignment.assign",
    subjectType: "position",
    subjectId: positionId,
    detail: `${user.firstName} ${user.lastName}`,
  });
}

/** Volunteer drops a slot (frees it) or requests a sub (keeps it, flagged). */
export async function changeAssignment(
  actor: SessionUser,
  assignmentId: string,
  action: "drop" | "request_sub" | "confirm" | "undo_sub",
) {
  const a = await db.query.assignments.findFirst({
    where: eq(assignments.id, assignmentId),
    with: { position: { with: { liturgy: true } } },
  });
  if (!a || a.status === "declined") throw new ScheduleError("That assignment no longer exists.");
  const own = a.userId === actor.id;
  if (!own && !canManageMinistry(actor, a.position.ministryId)) throw new ScheduleError("You cannot change that assignment.");
  if (a.position.liturgy.startsAt < new Date() && action !== "confirm") throw new ScheduleError("That Mass has already happened.");

  const status = action === "drop" ? "declined" : action === "request_sub" ? "sub_requested" : action === "confirm" ? "confirmed" : "signed_up";
  await db.update(assignments).set({ status, updatedAt: new Date() }).where(eq(assignments.id, assignmentId));
  await db.insert(auditLog).values({
    actorId: actor.id,
    action: `assignment.${action}`,
    subjectType: "assignment",
    subjectId: assignmentId,
  });
  return a;
}

/** Upcoming assignments for one person. */
export async function getMyAssignments(userId: string, opts: { past?: boolean } = {}) {
  const now = new Date();
  return db
    .select({
      assignment: assignments,
      position: positions,
      liturgy: liturgies,
      ministry: { id: ministries.id, name: ministries.name, shortName: ministries.shortName, color: ministries.color },
    })
    .from(assignments)
    .innerJoin(positions, eq(positions.id, assignments.positionId))
    .innerJoin(liturgies, eq(liturgies.id, positions.liturgyId))
    .innerJoin(ministries, eq(ministries.id, positions.ministryId))
    .where(
      and(
        eq(assignments.userId, userId),
        ne(assignments.status, "declined"),
        opts.past ? lte(liturgies.startsAt, now) : gte(liturgies.startsAt, now),
        eq(liturgies.status, "published"),
      ),
    )
    .orderBy(opts.past ? sql`${liturgies.startsAt} desc` : asc(liturgies.startsAt))
    .limit(opts.past ? 50 : 200);
}

/**
 * Members of a ministry, for coordinator views and manual assignment.
 * For a real Mass that is everyone but sample people; for a practice Mass, sample people and admins.
 */
export async function getMinistryMembers(ministryId: string, practice = false) {
  return db
    .select({
      id: users.id,
      firstName: users.firstName,
      lastName: users.lastName,
      phone: users.phone,
      email: users.email,
      status: users.status,
      isCoordinator: ministryMembers.isCoordinator,
    })
    .from(ministryMembers)
    .innerJoin(users, eq(users.id, ministryMembers.userId))
    .where(and(eq(ministryMembers.ministryId, ministryId), practice ? or(eq(users.isDemo, true), eq(users.role, "admin")) : eq(users.isDemo, false)))
    .orderBy(asc(users.lastName), asc(users.firstName));
}
