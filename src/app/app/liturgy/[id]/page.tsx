import { notFound } from "next/navigation";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { getLiturgy, liveAssignment, seesPractice } from "@/lib/schedule";
import { PageTitle } from "@/components/shell";
import { Alert, ConfirmButton } from "@/components/ui";
import { LiturgyCard } from "@/components/liturgy-card";
import { updateAssignment } from "@/app/app/actions";
import { fmtDateLong, fmtTime } from "@/lib/time";
import { blackoutsFor, isAway } from "@/lib/blackouts";
import { getSettings, signupOpen } from "@/lib/settings";
import { waitlistFor } from "@/lib/waitlist";

const SAVED: Record<string, string> = {
  signed_up: "You are signed up.",
  confirm: "Confirmed.",
  drop: "Dropped. The seat is open again.",
  drop_filled: "Dropped. The next person on the waitlist has the seat.",
  request_sub: "Marked as needing a sub. Your ministry has been told.",
  request_sub_filled: "Someone on the waitlist took your seat. You are off the schedule for this Mass.",
  undo_sub: "You are back on for this Mass.",
  waitlist: "You are on the waitlist.",
  waitlist_left: "You are off the waitlist.",
};

export default async function LiturgyPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  const { id } = await params;
  const sp = await searchParams;
  const user = await requireUser();
  const l = await getLiturgy(id);
  if (!l || (l.status !== "published" && user.role === "volunteer") || (l.isDemo && !seesPractice(user))) notFound();
  const mine = l.positions.map((p) => liveAssignment(p)).find((a) => a?.userId === user.id);
  const away = isAway(await blackoutsFor(user.id), l.date);
  const self = `/app/liturgy/${id}`;
  const locked = !signupOpen(await getSettings(), l.date);
  const waiting = await waitlistFor(id);

  return (
    <>
      <PageTitle
        eyebrow={l.title ?? "Mass"}
        title={`${fmtDateLong(l.date)} · ${fmtTime(l.time)}`}
        subtitle={l.location}
        actions={
          <Link href="/app/schedule" className="btn-ghost">
            All Masses
          </Link>
        }
      />
      {sp.error && (
        <div className="mb-4">
          <Alert kind="error">{sp.error}</Alert>
        </div>
      )}
      {sp.ok && (
        <div className="mb-4">
          <Alert kind="success">{SAVED[sp.ok] ?? "Saved."}</Alert>
        </div>
      )}
      {l.notes && (
        <div className="mb-4">
          <Alert kind="info">{l.notes}</Alert>
        </div>
      )}
      {mine && (
        <div className="card mb-4 flex flex-wrap items-center justify-between gap-3 border-l-4 border-l-green-700 p-5">
          <div className="text-lg font-semibold text-navy">
            You are serving at this Mass.
            {mine.status === "sub_requested" && <span className="ml-2 text-yellow-800">Sub requested.</span>}
          </div>
          <div className="flex flex-wrap gap-2">
            {mine.status !== "confirmed" && mine.status !== "sub_requested" && (
              <form action={updateAssignment}>
                <input type="hidden" name="assignmentId" value={mine.id} />
                <input type="hidden" name="action" value="confirm" />
                <input type="hidden" name="return" value={self} />
                <button className="btn-primary">I&apos;ll be there</button>
              </form>
            )}
            {mine.status === "sub_requested" ? (
              <form action={updateAssignment}>
                <input type="hidden" name="assignmentId" value={mine.id} />
                <input type="hidden" name="action" value="undo_sub" />
                <input type="hidden" name="return" value={self} />
                <button className="btn-ghost">I can make it after all</button>
              </form>
            ) : (
              <form action={updateAssignment}>
                <input type="hidden" name="assignmentId" value={mine.id} />
                <input type="hidden" name="action" value="request_sub" />
                <input type="hidden" name="return" value={self} />
                <button className="btn-ghost">I need a sub</button>
              </form>
            )}
            <form action={updateAssignment}>
              <input type="hidden" name="assignmentId" value={mine.id} />
              <input type="hidden" name="action" value="drop" />
              <input type="hidden" name="return" value={self} />
              <ConfirmButton className="btn-danger" message="Drop this seat?">
                Drop
              </ConfirmButton>
            </form>
          </div>
          {mine.status !== "sub_requested" && <p className="w-full text-base text-muted">Asking for a sub keeps you on the schedule until someone takes the seat. Drop gives it up now.</p>}
        </div>
      )}
      <LiturgyCard liturgy={l} user={user} returnTo={self} away={away} locked={locked} waitlist={waiting} />
    </>
  );
}
