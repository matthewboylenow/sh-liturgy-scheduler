import Link from "next/link";
import { and, eq, gte, count, ne } from "drizzle-orm";
import { requireStaff } from "@/lib/auth";
import { db } from "@/db";
import { users, assignments, positions, liturgies } from "@/db/schema";
import { getLiturgies, coverage, liveAssignment } from "@/lib/schedule";
import { addDaysLocal, fmtDate, fmtTime, todayLocal } from "@/lib/time";
import { PageTitle } from "@/components/shell";
import { Flash } from "@/components/flash";

export default async function AdminHome({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireStaff();
  const today = todayLocal();
  const scope = (mid: string) => user.role === "admin" || user.coordinatorOf.includes(mid) || user.ministryIds.includes(mid);

  const [upcoming, drafts, invited, subs] = await Promise.all([
    getLiturgies({ from: today, to: addDaysLocal(today, 21), statuses: ["published"], practice: user.role === "admin" }),
    db.select({ n: count() }).from(liturgies).where(and(eq(liturgies.status, "draft"), gte(liturgies.date, today))),
    db.select({ n: count() }).from(users).where(eq(users.status, "invited")),
    db
      .select({ a: assignments, p: positions, l: liturgies, u: users })
      .from(assignments)
      .innerJoin(positions, eq(positions.id, assignments.positionId))
      .innerJoin(liturgies, eq(liturgies.id, positions.liturgyId))
      .innerJoin(users, eq(users.id, assignments.userId))
      .where(and(eq(assignments.status, "sub_requested"), gte(liturgies.date, today), ne(liturgies.status, "cancelled"))),
  ]);

  const openSoon = upcoming.filter((l) => !l.isDemo).flatMap((l) =>
    l.positions.filter((p) => scope(p.ministryId) && !liveAssignment(p)).map((p) => ({ l, p })),
  );
  const mySubs = subs.filter((s) => scope(s.p.ministryId));

  return (
    <>
      <PageTitle title="Overview" subtitle="Next three weekends." actions={<Link href="/admin/schedule" className="btn-primary">Schedule</Link>} />
      <Flash sp={sp} />
      {sp.denied && <p className="mb-4 text-sm text-rust">That page is for admins.</p>}

      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Open slots, next 3 weeks" value={openSoon.length} tone={openSoon.length ? "rust" : "ok"} href="/admin/schedule" />
        <Stat label="Sub requests" value={mySubs.length} tone={mySubs.length ? "gold" : "ok"} />
        <Stat label="Unpublished drafts" value={drafts[0]?.n ?? 0} href="/admin/schedule?status=draft" />
        <Stat label="Invites not yet accepted" value={invited[0]?.n ?? 0} href="/admin/people?status=invited" />
      </div>

      {mySubs.length > 0 && (
        <div className="card mb-4">
          <div className="border-b border-line px-4 py-2 font-semibold">Needs a sub</div>
          <ul className="divide-y divide-line/70">
            {mySubs.map((s) => (
              <li key={s.a.id}>
                <Link href={`/admin/schedule/${s.l.id}`} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 hover:bg-cream">
                  <span>
                    <span className="font-medium">
                      {s.u.firstName} {s.u.lastName}
                    </span>{" "}
                    · {fmtDate(s.l.date)} · {fmtTime(s.l.time)}
                  </span>
                  <span className="font-semibold text-rust">Find a sub ›</span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="card">
        <div className="border-b border-line px-4 py-2 font-semibold">Upcoming Masses</div>
        <ul className="divide-y divide-line/70">
          {upcoming.length === 0 && (
            <li className="px-4 py-4 text-muted">
              No published Masses in the next three weeks. <Link href="/admin/schedule" className="text-rust underline">Schedule</Link>
            </li>
          )}
          {upcoming.map((l) => {
            const c = coverage(l);
            // Open seats this person can fill, counted per ministry, in schedule order.
            const need = new Map<string, { ministry: (typeof l.positions)[number]["ministry"]; n: number }>();
            for (const p of l.positions) {
              if (!scope(p.ministryId) || liveAssignment(p)) continue;
              const e = need.get(p.ministryId) ?? { ministry: p.ministry, n: 0 };
              e.n++;
              need.set(p.ministryId, e);
            }
            return (
              <li key={l.id}>
                <Link href={`/admin/schedule/${l.id}`} className="grid grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1.5 px-4 py-3 hover:bg-cream sm:grid-cols-[11rem_1fr_auto]">
                  <span className="whitespace-nowrap font-medium">
                    {l.isDemo ? fmtDate(l.date) : `${fmtDate(l.date)} · ${fmtTime(l.time)}`}
                    {l.isDemo && <span className="pill ml-2 bg-gold/40 text-navy">practice</span>}
                  </span>
                  <span className="order-3 col-span-2 flex min-w-0 flex-wrap items-center gap-1.5 sm:order-none sm:col-span-1">
                    {need.size === 0 ? (
                      <span className="pill bg-green-100 text-green-800">Full</span>
                    ) : (
                      <>
                        <span className="text-sm text-muted">Needs</span>
                        {[...need.values()].map(({ ministry, n }) => (
                          <span key={ministry.id} className="pill text-white" style={{ background: ministry.color }}>
                            {ministry.shortName}
                            {n > 1 ? ` ${n}` : ""}
                          </span>
                        ))}
                      </>
                    )}
                  </span>
                  <span className="whitespace-nowrap text-sm text-muted">
                    {c.filled} of {c.total} filled
                    {c.subs ? ` · ${c.subs} sub` : ""}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

function Stat({ label, value, tone, href }: { label: string; value: number; tone?: "rust" | "gold" | "ok"; href?: string }) {
  const color = tone === "rust" ? "text-rust" : tone === "gold" ? "text-yellow-800" : tone === "ok" ? "text-green-700" : "text-navy";
  const inner = (
    <div className="card p-4">
      <div className={`font-serif text-3xl ${color}`}>{value}</div>
      <div className="text-sm text-muted">{label}</div>
    </div>
  );
  return href ? <Link href={href}>{inner}</Link> : inner;
}
