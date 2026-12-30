import type { KioskKind } from "@/db/schema";
import { getLiturgies, groupByMinistry, liveAssignment, seatRole } from "./schedule";
import { addDaysLocal, fmtDate, fmtTime, todayLocal } from "./time";

export const SACRISTY: KioskKind = "sacristy";

export type SacristyMass = {
  id: string;
  day: string; // "Sun, Jan 3"
  time: string; // "10:00 AM"
  title: string | null;
  startsAt: string;
  notes: string | null;
  open: number; // empty seats and seats that need a sub
  ministries: {
    name: string;
    color: string;
    checkIn: boolean; // false for ministries that never check in (Presider, Deacon)
    people: { name: string; role: string; needsSub: boolean; here: boolean }[];
    open: number; // empty seats
  }[];
};

/** Today plus the Saturday and Sunday that are coming, or under way. Today is there for a holy day in midweek. */
export function sacristyDates(today: string): string[] {
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const saturday = dow === 0 ? addDaysLocal(today, -1) : addDaysLocal(today, 6 - dow);
  return [...new Set([today, saturday, addDaysLocal(saturday, 1)])].sort();
}

/**
 * Published Masses for the sacristy screen: names, roles and check-ins, and nothing else about anyone
 * (no phone numbers, no ids). Practice Masses are left out, so a priest never reads sample names as real.
 */
export async function sacristyWeekend(): Promise<SacristyMass[]> {
  const dates = sacristyDates(todayLocal());
  const list = await getLiturgies({ from: dates[0], to: dates[dates.length - 1], statuses: ["published"] });
  return list
    .filter((l) => dates.includes(l.date))
    .map((l) => {
      const ministries = groupByMinistry(l).map(({ ministry, positions }) => {
        const people = positions.flatMap((p) => {
          const a = liveAssignment(p);
          return a ? [{ name: `${a.user.firstName} ${a.user.lastName}`, role: seatRole(p.label), needsSub: a.status === "sub_requested", here: !!a.checkedInAt }] : [];
        });
        return { name: ministry.name, color: ministry.color, checkIn: ministry.checkInEnabled, people, open: positions.length - people.length };
      });
      return {
        id: l.id,
        day: fmtDate(l.date),
        time: fmtTime(l.time),
        title: l.title,
        startsAt: l.startsAt.toISOString(),
        notes: l.notes,
        open: ministries.reduce((n, m) => n + m.open + m.people.filter((p) => p.needsSub).length, 0),
        ministries,
      };
    });
}
