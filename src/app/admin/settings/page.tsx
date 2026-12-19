import { requireAdmin } from "@/lib/auth";
import { getSettings } from "@/lib/settings";
import { PageTitle } from "@/components/shell";
import { Flash } from "@/components/flash";
import { SubmitButton, ConfirmButton } from "@/components/ui";
import { demoStatus } from "@/lib/demo";
import { saveKioskSettings, saveNoShowSettings, saveSignupWindow, startPractice, stopPractice } from "@/app/admin/actions";
import { fmtDateLong } from "@/lib/time";

export const metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  await requireAdmin();
  const { noShow, signup, kiosk } = await getSettings();
  const practice = await demoStatus();
  const hours = Math.floor(noShow.offsetMinutes / 60);
  const minutes = noShow.offsetMinutes % 60;
  return (
    <>
      <PageTitle title="Settings" />
      <Flash sp={sp} />

      <section id="practice" className="card mb-4 space-y-3 p-4">
        <h2 className="text-lg">
          Practice mode {practice.on ? <span className="pill bg-gold/40 font-sans text-navy">on</span> : <span className="pill bg-gray-100 font-sans text-gray-700">off</span>}
        </h2>
        <p className="max-w-3xl text-sm text-muted">
          Adds sample people and three practice Masses: one today, one in three days with a full ministry and a sub request, one in eight days that is empty. The check-in screen shows today&apos;s practice Mass all day, unless a real Mass is open. Only admins and sample people see practice Masses, and nothing about them is sent to real volunteers. Turning it off deletes all of it.
        </p>
        {practice.on ? (
          <>
            <p className="text-sm">
              {practice.people} sample people and {practice.masses} practice Masses. Use People, then &quot;Sign in as&quot;, to act as a sample person. To get real texts, join a ministry yourself and sign up for a practice Mass.
            </p>
            <form action={stopPractice}>
              <ConfirmButton message="Turn practice mode off? The sample people, the practice Masses and everything done on them are deleted.">Turn off and delete practice data</ConfirmButton>
            </form>
          </>
        ) : (
          <form action={startPractice}>
            <SubmitButton pendingText="Setting up">Turn on</SubmitButton>
          </form>
        )}
      </section>
      <div className="grid max-w-5xl gap-4 lg:grid-cols-2 lg:items-start">
      <form action={saveSignupWindow} className="card space-y-4 p-4">
        <div>
          <h2 className="text-lg">Volunteer sign-up</h2>
          <p className="text-sm text-muted">
            {signup.through ? `Open through ${fmtDateLong(signup.through)}.` : "Every published Mass is open."} Later Masses stay hidden from the sign-up page until you move the date. Staff can assign people to any Mass at any time.
          </p>
        </div>
        <fieldset className="space-y-2 text-sm">
          <legend className="label">Volunteers can sign up for</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="mode" value="all" defaultChecked={!signup.through} /> Every published Mass
          </label>
          <label className="flex flex-wrap items-center gap-2">
            <input type="radio" name="mode" value="date" defaultChecked={!!signup.through} /> Published Masses through
            <input type="date" name="through" defaultValue={signup.through ?? ""} className="input w-auto!" aria-label="Last date open for sign-up" />
          </label>
        </fieldset>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="announce" className="mt-0.5" />
          <span>
            Tell volunteers
            <span className="block text-xs text-muted">One text (or an email, for people who do not take texts) to every active volunteer, with a link to the sign-up page.</span>
          </span>
        </label>
        <SubmitButton>Save</SubmitButton>
      </form>

      <form action={saveKioskSettings} className="card space-y-4 p-4">
        <div>
          <h2 className="text-lg">Check-in screen</h2>
          <p className="text-sm text-muted">The screen shows one Mass at a time and only inside this window. Outside it, the screen is locked and shows when check-in opens. Staff can still check people in from the Mass page.</p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Opens <input type="number" name="opensBefore" min={1} max={240} defaultValue={kiosk.opensBefore} className="input w-20!" aria-label="Minutes before Mass" /> minutes before Mass
        </div>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Closes <input type="number" name="closesAfter" min={0} max={120} defaultValue={kiosk.closesAfter} className="input w-20!" aria-label="Minutes after Mass starts" /> minutes after Mass starts
        </div>
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" name="fillIn" defaultChecked={kiosk.fillIn} className="mt-0.5" />
          <span>
            Fill-ins at the screen
            <span className="block text-xs text-muted">Tapping an open seat lists the ministry roster so a walk-in can take it.</span>
          </span>
        </label>
        <div>
          <label className="label" htmlFor="pin">
            Staff PIN {kiosk.pinHash ? <span className="pill bg-green-100 text-green-800">set</span> : <span className="pill bg-gray-100 text-gray-700">none</span>}
          </label>
          <input id="pin" name="pin" inputMode="numeric" pattern="[0-9]{4,8}" autoComplete="off" className="input w-40!" aria-describedby="pin-help" />
          <p id="pin-help" className="mt-1 text-xs text-muted">
            4 to 8 digits. With a PIN, Undo and fill-ins at the screen ask for it; checking in never does. {kiosk.pinHash ? "Leave empty to keep the current PIN." : "Without one, anyone at the screen can use them."} Five wrong tries lock PIN actions on that screen for ten minutes.
          </p>
          {kiosk.pinHash && (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input type="checkbox" name="removePin" /> Remove the PIN
            </label>
          )}
        </div>
        <SubmitButton>Save</SubmitButton>
      </form>

      <form action={saveNoShowSettings} className="card space-y-4 p-4">
        <div>
          <h2 className="text-lg">No-show alert</h2>
          <p className="text-sm text-muted">Tells each ministry lead who has not checked in at the kiosk. Admins get it for ministries with no lead. Once per Mass.</p>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="enabled" defaultChecked={noShow.enabled} /> On
        </label>
        <fieldset className="space-y-2 text-sm">
          <legend className="label">Send by</legend>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="sms" defaultChecked={noShow.sms} /> Text
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="email" defaultChecked={noShow.email} /> Email
          </label>
        </fieldset>
        <fieldset className="space-y-2 text-sm">
          <legend className="label">When</legend>
          <div className="flex flex-wrap items-center gap-2">
            <select name="when" className="input w-auto!" defaultValue={noShow.when}>
              <option value="before">Before Mass starts</option>
              <option value="after">After Mass starts</option>
            </select>
            <input type="number" name="hours" min={0} max={12} defaultValue={hours} className="input w-20!" aria-label="Hours" /> h
            <input type="number" name="minutes" min={0} max={59} defaultValue={minutes} className="input w-20!" aria-label="Minutes" /> min
          </div>
          <p className="text-xs text-muted">The check runs every 15 minutes on Saturdays and Sundays, so the alert lands within 15 minutes of the time you set. Someone marked &quot;needs a sub&quot; is not counted.</p>
        </fieldset>
        <SubmitButton>Save</SubmitButton>
      </form>
      </div>
    </>
  );
}
