import Link from "next/link";
import { requireStaff } from "@/lib/auth";
import { getLiturgies, coverage } from "@/lib/schedule";
import { addDaysLocal, fmtDate, fmtDateLong, fmtTime, todayLocal } from "@/lib/time";
import { getSettings } from "@/lib/settings";
import { PageTitle, StatusPill } from "@/components/shell";
import { Flash } from "@/components/flash";
import { SubmitButton, ConfirmButton } from "@/components/ui";
import { CheckAll } from "@/components/check-all";
import { createOneLiturgy, generateLiturgies, setLiturgyStatus } from "@/app/admin/actions";

export const metadata = { title: "Schedule" };

export default async function SchedulePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const user = await requireStaff();
  const admin = user.role === "admin";
  const today = todayLocal();
  const from = sp.from ?? today;
  const to = sp.to ?? addDaysLocal(from, 42);
  const statuses = sp.status ? [sp.status as "draft" | "published" | "cancelled"] : undefined;
  const list = await getLiturgies({ from, to, statuses, practice: admin });
  const { signup } = await getSettings();
  const self = `/admin/schedule?from=${from}&to=${to}${sp.status ? `&status=${sp.status}` : ""}`;

  return (
    <>
      <PageTitle
        title="Schedule"
        subtitle={`Volunteers see published Masses only. ${signup.through ? `Sign-up is open through ${fmtDateLong(signup.through)}.` : "Every published Mass is open for sign-up."}`}
        actions={
          <>
            <Link href={`/admin/schedule/print?from=${from}&to=${to}`} className="btn-ghost">
              Print
            </Link>
            {admin && (
              <Link href="/admin/settings" className="btn-ghost">
                Sign-up window
              </Link>
            )}
            {admin && (
              <Link href="/admin/schedule/presiders" className="btn-ghost">
                Presider schedule
              </Link>
            )}
          </>
        }
      />
      <Flash sp={sp} />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 lg:col-span-2">
          <form method="get" className="mb-3 flex flex-wrap items-end gap-2">
            <div>
              <label className="label">From</label>
              <input type="date" name="from" defaultValue={from} className="input" />
            </div>
            <div>
              <label className="label">To</label>
              <input type="date" name="to" defaultValue={to} className="input" />
            </div>
            <div>
              <label className="label">Status</label>
              <select name="status" defaultValue={sp.status ?? ""} className="input">
                <option value="">Any</option>
                <option value="draft">Draft</option>
                <option value="published">Published</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
            <button className="btn-ghost">Show</button>
          </form>

          <form action={setLiturgyStatus} className="card overflow-x-auto">
            <input type="hidden" name="return" value={self} />
            <table className="table">
              <thead>
                <tr>
                  {admin && (
                    <th className="w-10">
                      <CheckAll name="ids" />
                    </th>
                  )}
                  <th>Mass</th>
                  <th>Filled</th>
                  <th className="hidden sm:table-cell">Status</th>
                </tr>
              </thead>
              <tbody>
                {list.map((l) => {
                  const c = coverage(l);
                  return (
                    <tr key={l.id} className={l.status === "cancelled" ? "opacity-50" : ""}>
                      {admin && (
                        <td>
                          <input type="checkbox" name="ids" value={l.id} className="h-5 w-5" aria-label={`Select ${fmtDate(l.date)} ${fmtTime(l.time)}`} />
                        </td>
                      )}
                      <td>
                        <Link href={`/admin/schedule/${l.id}`} className="whitespace-nowrap text-base font-medium text-navy underline decoration-navy/30 underline-offset-2 hover:decoration-navy">
                          {l.isDemo ? fmtDate(l.date) : `${fmtDate(l.date)} · ${fmtTime(l.time)}`}
                        </Link>
                        {l.isDemo && <span className="pill ml-2 bg-gold/40 text-navy">practice</span>}
                        {l.status !== "published" && (
                          <div className="mt-1 sm:hidden">
                            <StatusPill status={l.status} />
                          </div>
                        )}
                        {(l.title || l.location !== "Church") && (
                          <div className="text-xs text-muted">
                            {[l.title, l.location !== "Church" ? l.location : null].filter(Boolean).join(" · ")}
                          </div>
                        )}
                      </td>
                      <td>
                        <div className="flex items-center gap-2">
                          <div className="hidden h-2 w-28 overflow-hidden rounded bg-line sm:block">
                            <div className={`h-full ${c.open === 0 ? "bg-green-600" : "bg-rust"}`} style={{ width: `${c.total ? (c.filled / c.total) * 100 : 0}%` }} />
                          </div>
                          <span className="whitespace-nowrap text-sm text-muted">
                            {c.filled} of {c.total}
                            {c.subs ? ` · ${c.subs} sub` : ""}
                          </span>
                        </div>
                      </td>
                      <td className="hidden sm:table-cell">
                        <StatusPill status={l.status} />
                      </td>
                    </tr>
                  );
                })}
                {list.length === 0 && (
                  <tr>
                    <td colSpan={4} className="py-6 text-center text-muted">
                      No Masses in this range.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
            {admin && list.length > 0 && (
              <div className="flex flex-wrap items-center gap-2 border-t border-line p-3 text-sm">
                <span className="text-muted">Checked Masses:</span>
                <button name="status" value="published" className="btn-primary">
                  Publish
                </button>
                <button name="status" value="draft" className="btn-ghost">
                  Hide
                </button>
                <ConfirmButton name="status" value="cancelled" message="Cancel the checked Masses? Volunteers stop seeing them.">
                  Cancel Mass
                </ConfirmButton>
                <span className="basis-full text-xs text-muted">Publish shows a Mass to volunteers. Hide puts it back to draft.</span>
              </div>
            )}
          </form>
        </div>

        {admin && (
          <div className="space-y-4">
            <form action={generateLiturgies} className="card space-y-3 p-4">
              <h2 className="text-lg">Add upcoming Masses</h2>
              <p className="text-sm text-muted">Creates the regular weekend Masses between these dates, with their slots. Masses already on the schedule are left alone.</p>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="label">From</label>
                  <input type="date" name="from" defaultValue={today} className="input" required />
                </div>
                <div>
                  <label className="label">To</label>
                  <input type="date" name="to" defaultValue={addDaysLocal(today, 90)} className="input" required />
                </div>
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="publish" /> Show to volunteers right away
              </label>
              <SubmitButton pendingText="Adding">Add Masses</SubmitButton>
            </form>

            <details className="card p-4">
              <summary className="cursor-pointer font-serif text-lg">Add one Mass</summary>
              <form action={createOneLiturgy} className="mt-3 space-y-3">
              <p className="text-sm text-muted">For holy days, Christmas, funerals. Slots are added on the next screen.</p>
              <div className="grid grid-cols-2 gap-2">
                <input type="date" name="date" className="input" required />
                <input type="time" name="time" className="input" required />
              </div>
              <input name="title" className="input" placeholder="Title" aria-label="Title" />
              <input name="location" className="input" placeholder="Location" defaultValue="Church" />
              <SubmitButton className="btn-ghost">Add Mass</SubmitButton>
              </form>
            </details>
          </div>
        )}
      </div>
    </>
  );
}
