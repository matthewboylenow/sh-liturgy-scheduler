import { cookies } from "next/headers";
import { and, eq, gt } from "drizzle-orm";
import bcrypt from "bcryptjs";
import { db } from "@/db";
import { kiosks, liturgies, loginAttempts } from "@/db/schema";
import { sha256 } from "./auth";
import { getLiturgies, liveAssignment } from "./schedule";
import { localToUtc, todayLocal } from "./time";
import { rollDemo } from "./demo";
import { getSettings } from "./settings";
import type { KioskKind, KioskSettings } from "@/db/schema";

export const KIOSK_COOKIE = "sh_kiosk";

/** The screen this request comes from, or null when its key is missing, disabled, or for the other kind of screen. */
export async function getKiosk(kind: KioskKind = "checkin") {
  const c = await cookies();
  const key = c.get(KIOSK_COOKIE)?.value;
  if (!key) return null;
  const k = await kioskByKey(key);
  return k?.kind === kind ? k : null;
}

export async function kioskByKey(key: string) {
  const [k] = await db
    .select()
    .from(kiosks)
    .where(and(eq(kiosks.keyHash, sha256(key)), eq(kiosks.active, true)))
    .limit(1);
  if (!k) return null;
  // fire and forget
  db.update(kiosks).set({ lastSeenAt: new Date() }).where(eq(kiosks.id, k.id)).catch(() => {});
  return k;
}

export type KioskMass = {
  id: string;
  label: string;
  title: string | null;
  time: string;
  startsAt: string;
  opensAt: string; // check-in for this Mass is allowed from here
  closesAt: string; // until here
  location: string;
  notes: string | null;
  practice: boolean; // a practice Mass (practice mode): open all day, labeled on screen
  ministries: {
    id: string;
    name: string;
    shortName: string;
    color: string;
    slots: {
      positionId: string;
      label: string | null;
      assignmentId: string | null;
      name: string | null;
      userId: string | null;
      status: string | null;
      checkedInAt: string | null;
    }[];
  }[];
};

/**
 * When check-in for a Mass is allowed: a little before it starts until just after.
 * A practice Mass is open for its whole day, so the screen can be tried at any hour.
 */
export function checkInWindow(startsAt: Date, k: KioskSettings, practice?: { date: string }) {
  if (practice) return { opensAt: localToUtc(practice.date, "00:00"), closesAt: new Date(localToUtc(practice.date, "23:59").getTime() + 60_000) };
  return { opensAt: new Date(startsAt.getTime() - k.opensBefore * 60_000), closesAt: new Date(startsAt.getTime() + k.closesAfter * 60_000) };
}

/** Today's published Masses, shaped for the kiosk. */
export async function kioskToday(): Promise<{ date: string; masses: KioskMass[]; fillIn: boolean; pinRequired: boolean }> {
  const date = todayLocal();
  const { kiosk } = await getSettings();
  await rollDemo();
  // Sorted by start time, and a practice Mass is the last minute of the day, so a real Mass in its window always comes first.
  const list = await getLiturgies({ from: date, to: date, statuses: ["published"], practice: true });
  const masses: KioskMass[] = list.map((l) => {
    const w = checkInWindow(l.startsAt, kiosk, l.isDemo ? l : undefined);
    const byMin = new Map<string, KioskMass["ministries"][number]>();
    for (const p of l.positions) {
      if (!p.ministry.checkInEnabled) continue;
      const g = byMin.get(p.ministryId) ?? { id: p.ministryId, name: p.ministry.name, shortName: p.ministry.shortName, color: p.ministry.color, slots: [] };
      const a = liveAssignment(p);
      g.slots.push({
        positionId: p.id,
        label: p.label,
        assignmentId: a?.id ?? null,
        name: a ? `${a.user.firstName} ${a.user.lastName}` : null,
        userId: a?.userId ?? null,
        status: a?.status ?? null,
        checkedInAt: a?.checkedInAt ? a.checkedInAt.toISOString() : null,
      });
      byMin.set(p.ministryId, g);
    }
    return {
      id: l.id,
      label: l.label,
      title: l.title,
      time: l.time,
      startsAt: l.startsAt.toISOString(),
      opensAt: w.opensAt.toISOString(),
      closesAt: w.closesAt.toISOString(),
      location: l.location,
      notes: l.notes,
      practice: l.isDemo,
      ministries: [...byMin.values()],
    };
  });
  return { date, masses, fillIn: kiosk.fillIn, pinRequired: !!kiosk.pinHash };
}

/**
 * Whether the kiosk may change check-ins for this Mass at `at` (the moment of the tap).
 * Today's published Masses only, and only inside the check-in window.
 */
export async function checkInOpen(liturgyId: string, at = new Date()): Promise<{ ok: true; fillIn: boolean; practice: boolean } | { ok: false; error: string }> {
  const [l] = await db.select({ date: liturgies.date, status: liturgies.status, startsAt: liturgies.startsAt, isDemo: liturgies.isDemo }).from(liturgies).where(eq(liturgies.id, liturgyId));
  if (!l || l.date !== todayLocal() || l.status !== "published") return { ok: false, error: "That Mass is not today." };
  const { kiosk } = await getSettings();
  const w = checkInWindow(l.startsAt, kiosk, l.isDemo ? l : undefined);
  if (at < w.opensAt) return { ok: false, error: "Check-in for that Mass is not open yet." };
  if (at >= w.closesAt) return { ok: false, error: "Check-in for that Mass has closed." };
  return { ok: true, fillIn: kiosk.fillIn, practice: l.isDemo };
}

const PIN_TRIES = 5;
const PIN_WINDOW_MIN = 10;

/**
 * Check the staff PIN for Undo and fill-ins. With no PIN set, everything passes.
 * Five wrong tries on one screen lock PIN actions there for ten minutes, so nobody can guess it by tapping.
 */
export async function checkKioskPin(kioskId: string, pin: string | null | undefined): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { kiosk } = await getSettings();
  if (!kiosk.pinHash) return { ok: true };
  const key = `kiosk:${kioskId}`;
  const since = new Date(Date.now() - PIN_WINDOW_MIN * 60_000);
  const recent = await db.select({ id: loginAttempts.id }).from(loginAttempts).where(and(eq(loginAttempts.key, key), gt(loginAttempts.createdAt, since)));
  if (recent.length >= PIN_TRIES) return { ok: false, status: 429, error: "Too many wrong PINs. Try again in ten minutes." };
  if (!pin) return { ok: false, status: 401, error: "Staff PIN needed." };
  if (!(await bcrypt.compare(String(pin), kiosk.pinHash))) {
    await db.insert(loginAttempts).values({ key });
    return { ok: false, status: 401, error: "That PIN is not right." };
  }
  return { ok: true };
}
