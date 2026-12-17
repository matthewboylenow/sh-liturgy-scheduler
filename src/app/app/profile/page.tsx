import { requireUser } from "@/lib/auth";
import { PageTitle } from "@/components/shell";
import { Alert, SubmitButton } from "@/components/ui";
import { changePassword, confirmContactChange, setMfa, updateProfile, addMyBlackout, removeMyBlackout, resetCalendarLink } from "@/app/app/actions";
import { calendarTokenFor } from "@/lib/ical";
import { env } from "@/lib/env";
import { blackoutsFor } from "@/lib/blackouts";
import { fmtDate } from "@/lib/time";
import { formatPhone } from "@/lib/phone";

export const metadata = { title: "Profile" };

export default async function ProfilePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireUser();
  const away = await blackoutsFor(user.id, { upcomingOnly: true });
  const token = await calendarTokenFor(user.id, user.calendarToken);
  const feedUrl = `${env.appUrl()}/api/ical/${token}`;
  const webcal = feedUrl.replace(/^https?:/, "webcal:");
  const OK: Record<string, string> = {
    saved: "Saved.",
    away: "Away dates saved. You will not get open-slot texts for them.",
    calendar: "New calendar link made. The old one stopped working.",
    verified: "Verified and saved.",
    password: "Password updated.",
  };

  return (
    <>
      <PageTitle title="Profile" eyebrow={`${user.firstName} ${user.lastName}`} />
      {sp.error && (
        <div className="mb-4">
          <Alert kind="error">{sp.error}</Alert>
        </div>
      )}
      {sp.ok && (
        <div className="mb-4">
          <Alert kind="success">{OK[sp.ok] ?? "Saved."}</Alert>
        </div>
      )}

      {sp.verify && (
        <div className="card mb-4 border-navy/30 p-4">
          <h2 className="mb-1 text-xl font-bold text-navy">Enter the code</h2>
          <p className="mb-3 text-base text-muted">Sent to {sp.verify.startsWith("+") ? formatPhone(sp.verify) : sp.verify}.</p>
          <form action={confirmContactChange} className="flex gap-2">
            <input type="hidden" name="dest" value={sp.verify} />
            <input name="code" className="input max-w-[10rem] text-center tracking-widest" inputMode="numeric" maxLength={6} required autoFocus />
            <SubmitButton>Confirm</SubmitButton>
          </form>
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        <form action={updateProfile} className="card space-y-4 p-5">
          <h2 className="text-xl font-bold text-navy">Contact and reminders</h2>
          <div>
            <label className="label">Name</label>
            <div className="text-base">
              {user.firstName} {user.lastName} <span className="text-sm text-muted">(the parish office can change this)</span>
            </div>
          </div>
          <div>
            <label className="label">Mobile number</label>
            <input name="phone" className="input" inputMode="tel" defaultValue={formatPhone(user.phone)} />
            {user.phone && !user.phoneVerified && <p className="mt-1 text-xs text-yellow-800">Not verified yet.</p>}
          </div>
          <div>
            <label className="label">Email</label>
            <input name="email" type="email" className="input" defaultValue={user.email ?? ""} />
          </div>
          <fieldset className="space-y-3 text-base">
            <label className="flex min-h-11 items-center gap-3">
              <input type="checkbox" name="notifySms" defaultChecked={user.notifySms} className="h-5 w-5 accent-navy" /> Text reminders
            </label>
            <label className="flex min-h-11 items-center gap-3">
              <input type="checkbox" name="notifyEmail" defaultChecked={user.notifyEmail} className="h-5 w-5 accent-navy" /> Email reminders and open-slot notices
            </label>
          </fieldset>
          <SubmitButton>Save</SubmitButton>
        </form>

        <div className="space-y-4">
          <form action={changePassword} className="card space-y-3 p-5">
            <h2 className="text-xl font-bold text-navy">{user.passwordHash ? "Change password" : "Add a password"}</h2>
            {user.passwordHash && (
              <div>
                <label className="label">Current password</label>
                <input name="current" type="password" className="input" autoComplete="current-password" />
              </div>
            )}
            <div>
              <label className="label">New password</label>
              <input name="password" type="password" className="input" autoComplete="new-password" minLength={8} required />
            </div>
            <div>
              <label className="label">Confirm</label>
              <input name="confirm" type="password" className="input" autoComplete="new-password" minLength={8} required />
            </div>
            <SubmitButton className="btn-ghost">Save password</SubmitButton>
          </form>

          <div className="card space-y-3 p-5">
            <h2 className="text-xl font-bold text-navy">Dates I am away</h2>
            {away.length > 0 && (
              <ul className="space-y-1 text-base">
                {away.map((b) => (
                  <li key={b.id} className="flex items-center justify-between gap-2">
                    <span>
                      {fmtDate(b.fromDate)}{b.toDate !== b.fromDate ? ` to ${fmtDate(b.toDate)}` : ""}
                      {b.note && <span className="text-xs text-muted"> · {b.note}</span>}
                    </span>
                    <form action={removeMyBlackout}>
                      <input type="hidden" name="id" value={b.id} />
                      <button className="btn-ghost min-h-10 px-3 py-1 text-sm">Remove</button>
                    </form>
                  </li>
                ))}
              </ul>
            )}
            <form action={addMyBlackout} className="space-y-2">
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label">From</label>
                  <input type="date" name="from" className="input" required />
                </div>
                <div>
                  <label className="label">To</label>
                  <input type="date" name="to" className="input" />
                </div>
              </div>
              <input name="note" className="input" placeholder="Note" aria-label="Note" />
              <SubmitButton className="btn-ghost">Add</SubmitButton>
            </form>
          </div>

          <div className="card space-y-3 p-5">
            <h2 className="text-xl font-bold text-navy">Calendar</h2>
            <p className="text-base text-muted">Your Masses in your phone or computer calendar. Subscribe once and it stays current.</p>
            <div className="flex flex-wrap gap-2">
              <a href={webcal} className="btn-primary">Subscribe</a>
              <a href={`${feedUrl}?download=1`} className="btn-ghost">Download calendar file</a>
            </div>
            <details className="text-sm text-muted">
              <summary className="cursor-pointer">Subscribe by hand</summary>
              <p className="mt-1">iPhone: Settings, Calendar, Accounts, Add Account, Other, Add Subscribed Calendar, paste this address. Google Calendar: Other calendars, +, From URL.</p>
              <code className="mt-1 block break-all rounded bg-cream p-2">{feedUrl}</code>
              <form action={resetCalendarLink} className="mt-2">
                <button className="underline">Make a new link</button>
              </form>
            </details>
          </div>

          <form action={setMfa} className="card space-y-3 p-5">
            <h2 className="text-xl font-bold text-navy">Two-step sign-in</h2>
            <label className="flex min-h-11 items-center gap-3 text-base">
              <input type="checkbox" name="mfa" className="h-5 w-5 accent-navy" defaultChecked={user.mfaRequired} disabled={user.role !== "volunteer"} />
              Ask for a code after my password
            </label>
            {user.role !== "volunteer" && <p className="text-sm text-muted">Set by the parish office for staff accounts.</p>}
            {user.role === "volunteer" && <SubmitButton className="btn-ghost">Save</SubmitButton>}
          </form>
        </div>
      </div>
    </>
  );
}
