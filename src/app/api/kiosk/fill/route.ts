import { NextRequest, NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { assignments, positions, auditLog, users } from "@/db/schema";
import { getKiosk, checkInOpen, kioskToday, checkKioskPin } from "@/lib/kiosk";
import { getMinistryMembers, mayServeAt } from "@/lib/schedule";

/** GET ?ministryId= -> members list for the fill-in picker */
export async function GET(req: NextRequest) {
  const k = await getKiosk();
  if (!k) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const ministryId = req.nextUrl.searchParams.get("ministryId");
  if (!ministryId) return NextResponse.json({ error: "ministryId required" }, { status: 400 });
  // The roster is only handed out while a Mass is open for check-in, and only when fill-ins are on.
  const today = await kioskToday();
  const now = Date.now();
  // The Mass on screen is the first one whose window is open, the same rule the board uses.
  const onScreen = today.masses.find((m) => new Date(m.opensAt).getTime() <= now && now < new Date(m.closesAt).getTime());
  if (!today.fillIn || !onScreen) return NextResponse.json({ error: "Check-in is closed." }, { status: 403 });
  const pinOk = await checkKioskPin(k.id, req.headers.get("x-kiosk-pin"));
  if (!pinOk.ok) return NextResponse.json({ error: pinOk.error, pin: true }, { status: pinOk.status });
  const members = await getMinistryMembers(ministryId, onScreen.practice);
  return NextResponse.json({
    members: members.filter((m) => m.status !== "inactive").map((m) => ({ id: m.id, name: `${m.firstName} ${m.lastName}` })),
  });
}

/** POST { positionId, userId } -> someone walks in and takes an open slot (or covers a sub request), checked in immediately */
export async function POST(req: NextRequest) {
  const k = await getKiosk();
  if (!k) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const { positionId, userId, pin } = (await req.json()) as { positionId?: string; userId?: string; pin?: string };
  if (!positionId || !userId) return NextResponse.json({ error: "positionId and userId required" }, { status: 400 });

  const p = await db.query.positions.findFirst({ where: eq(positions.id, positionId), with: { assignments: true } });
  if (!p) return NextResponse.json({ error: "not found" }, { status: 404 });
  const open = await checkInOpen(p.liturgyId);
  if (!open.ok) return NextResponse.json({ error: open.error }, { status: 400 });
  if (!open.fillIn) return NextResponse.json({ error: "Fill-ins are turned off on this screen." }, { status: 403 });
  const pinOk = await checkKioskPin(k.id, pin);
  if (!pinOk.ok) return NextResponse.json({ error: pinOk.error, pin: true }, { status: pinOk.status });

  // Sample people fill in at practice Masses only, and real people never at one.
  const [who] = await db.select({ role: users.role, isDemo: users.isDemo }).from(users).where(eq(users.id, userId));
  if (!who || !mayServeAt(who, { isDemo: open.practice })) return NextResponse.json({ error: "That person cannot take this slot." }, { status: 403 });

  const live = p.assignments.find((a) => a.status !== "declined");
  if (live && live.status !== "sub_requested") return NextResponse.json({ error: "That slot is already filled." }, { status: 409 });
  if (live) await db.update(assignments).set({ status: "declined", updatedAt: new Date() }).where(eq(assignments.id, live.id));

  // If this person is already on another slot at this Mass, don't double-book
  const dup = await db
    .select({ id: assignments.id })
    .from(assignments)
    .innerJoin(positions, eq(positions.id, assignments.positionId))
    .where(and(eq(positions.liturgyId, p.liturgyId), eq(assignments.userId, userId), ne(assignments.status, "declined")))
    .limit(1);
  if (dup[0]) return NextResponse.json({ error: "They are already serving at this Mass." }, { status: 409 });

  const [a] = await db
    .insert(assignments)
    .values({ positionId, userId, status: "confirmed", checkedInAt: new Date(), checkedInVia: `kiosk:${k.id}` })
    .returning();
  await db.insert(auditLog).values({ actorId: userId, action: "checkin.fill_in", subjectType: "position", subjectId: positionId, detail: `kiosk:${k.name}` });
  return NextResponse.json({ ok: true, assignmentId: a.id });
}
