import { asc, eq } from "drizzle-orm";
import { requireAdmin } from "@/lib/auth";
import { db } from "@/db";
import { massTimes, ministries, positionTemplates } from "@/db/schema";
import { PageTitle, MinistryPill } from "@/components/shell";
import { Flash } from "@/components/flash";
import { SubmitButton } from "@/components/ui";
import { saveMassTime, saveTemplates, toggleMassTime } from "@/app/admin/actions";
import { DAY_NAMES } from "@/lib/time";

export const metadata = { title: "Mass times" };

const COUNTS = Array.from({ length: 13 }, (_, i) => i);

export default async function MassTimesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  await requireAdmin();
  const [times, mins, templates] = await Promise.all([
    db.select().from(massTimes).orderBy(asc(massTimes.sortOrder), asc(massTimes.dayOfWeek), asc(massTimes.time)),
    db.select().from(ministries).where(eq(ministries.active, true)).orderBy(asc(ministries.sortOrder)),
    db.select().from(positionTemplates),
  ]);
  const tmap = new Map(templates.map((t) => [`${t.massTimeId}:${t.ministryId}:${t.role}`, t.count]));
  const rolesOf = (m: { roles: string[] }) => (m.roles.length ? m.roles : [""]);
  const editing = sp.edit ? times.find((t) => t.id === sp.edit) : null;

  return (
    <>
      <PageTitle title="Mass times" subtitle="How many people each Mass needs. New Masses are created from these numbers." />
      <Flash sp={sp} />

      <div className="space-y-4">
        <div>
          <form action={saveTemplates} className="space-y-3">
            {times.map((t) => (
              <section key={t.id} className={`card ${t.active ? "" : "opacity-60"}`}>
                <div className="flex items-center justify-between gap-2 border-b border-line px-4 py-2">
                  <h2 className="text-lg">
                    {t.label}
                    {(t.location !== "Church" || !t.active) && (
                      <span className="ml-2 font-sans text-sm text-muted">
                        {t.location !== "Church" && t.location}
                        {!t.active && " not in use"}
                      </span>
                    )}
                  </h2>
                  <a href={`/admin/mass-times?edit=${t.id}#edit`} className="btn-quiet min-h-10 px-3 text-sm">
                    Change day or time
                  </a>
                </div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-3 p-4 sm:grid-cols-3 lg:grid-cols-5">
                  {mins.map((m) => (
                    <div key={m.id} className={m.roles.length ? "col-span-2 sm:col-span-3 lg:col-span-5" : ""}>
                      <div className="mb-1">
                        <MinistryPill ministry={m} />
                      </div>
                      <div className="flex flex-wrap gap-x-4 gap-y-2">
                        {rolesOf(m).map((role) => (
                          <label key={role} className="flex items-center gap-1.5 text-sm text-muted">
                            {role && <span className="whitespace-nowrap">{role}</span>}
                            <select
                              name={`count:${t.id}:${m.id}:${encodeURIComponent(role)}`}
                              defaultValue={tmap.get(`${t.id}:${m.id}:${role}`) ?? 0}
                              className="input w-20!"
                              aria-label={`${role ? `${m.shortName} ${role}` : m.shortName} at ${t.label}`}
                            >
                              {COUNTS.map((n) => (
                                <option key={n} value={n}>
                                  {n}
                                </option>
                              ))}
                            </select>
                          </label>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            ))}
            {times.length === 0 && <p className="card p-4 text-muted">No Mass times yet. Add a Mass time.</p>}
            {times.length > 0 && mins.length > 0 && (
              <div className="card sticky bottom-2 flex flex-wrap items-center gap-4 p-3 shadow-lg">
                <SubmitButton>Save</SubmitButton>
                <label className="flex items-center gap-2 text-sm">
                  <input type="checkbox" name="sync" defaultChecked /> Also change Masses already on the schedule (adds slots, removes only empty ones)
                </label>
              </div>
            )}
          </form>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <form action={saveMassTime} id="edit" className="card space-y-3 p-4" key={editing?.id ?? "new"}>
            <h2 className="text-lg">{editing ? "Edit Mass time" : "Add a Mass time"}</h2>
            {editing && <input type="hidden" name="id" value={editing.id} />}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="label">Day</label>
                <select name="dayOfWeek" className="input" defaultValue={editing?.dayOfWeek ?? 0}>
                  {DAY_NAMES.map((d, i) => (
                    <option key={i} value={i}>
                      {d}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="label">Time</label>
                <input name="time" type="time" className="input" defaultValue={editing?.time ?? "10:30"} required />
              </div>
            </div>
            <div>
              <label className="label">Label (optional)</label>
              <input name="label" className="input" defaultValue={editing?.label} />
            </div>
            <div>
              <label className="label">Location</label>
              <input name="location" className="input" defaultValue={editing?.location ?? "Church"} />
            </div>
            <div className="flex gap-2">
              <SubmitButton>{editing ? "Save" : "Add"}</SubmitButton>
              {editing && (
                <a href="/admin/mass-times" className="btn-ghost">
                  Cancel
                </a>
              )}
            </div>
          </form>
          {editing && (
            <form action={toggleMassTime} className="card p-4">
              <input type="hidden" name="id" value={editing.id} />
              <p className="mb-2 text-xs text-muted">A Mass time not in use is skipped when Masses are added. Masses already on the schedule stay.</p>
              <button className="btn-ghost">{editing.active ? "Stop using" : "Use again"}</button>
            </form>
          )}
        </div>
      </div>
    </>
  );
}
