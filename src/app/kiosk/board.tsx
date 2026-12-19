"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { KioskMass } from "@/lib/kiosk";

type Today = { date: string; masses: KioskMass[]; fillIn: boolean; pinRequired: boolean; now: string; kiosk: { name: string } };
/** What the staff PIN is being asked for. The PIN is held only until that one action finishes. */
type PinAsk = { kind: "undo"; assignmentId: string } | { kind: "fill"; slot: Slot; ministryId: string; ministry: string };
type Slot = KioskMass["ministries"][number]["slots"][number];
type Queued = { assignmentId: string; at: string; name: string };

const QUEUE_KEY = "sh_kiosk_queue";
const OFFLINE = "No connection. Showing the last update. Check-ins are saved on this screen and sent when it is back.";

function readQueue(): Queued[] {
  try {
    return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
  } catch {
    return [];
  }
}
function writeQueue(q: Queued[]) {
  try {
    localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  } catch {}
}

function fmtTime(t: string) {
  const [h, m] = t.split(":").map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h >= 12 ? "PM" : "AM"}`;
}
const clockTime = (d: Date | string) => new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
const ms = (iso: string) => new Date(iso).getTime();
/** "Guitar 2" -> "Guitar"; "#3" or no label -> "". */
const roleOf = (label: string | null) => (label && !/^#\d+$/.test(label) ? label.replace(/\s\d+$/, "") : "");

export function KioskBoard({ parish }: { parish: string }) {
  const [data, setData] = useState<Today | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skew, setSkew] = useState(0); // server clock minus this screen's clock, so a drifting Pi still opens on time
  const [confirm, setConfirm] = useState<{ slot: Slot; ministry: string } | null>(null);
  const [fill, setFill] = useState<{ slot: Slot; ministryId: string; ministry: string } | null>(null);
  const [members, setMembers] = useState<{ id: string; name: string }[]>([]);
  const [toast, setToast] = useState<{ text: string; undo?: string } | null>(null);
  const [pinAsk, setPinAsk] = useState<PinAsk | null>(null);
  const [pin, setPin] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [fillPin, setFillPin] = useState<string | null>(null); // the PIN that opened the roster, sent again with the fill itself
  const [clock, setClock] = useState(new Date());
  const [queued, setQueued] = useState<Queued[]>([]);

  /** Send queued check-ins in order. Stops at the first one that cannot reach the server. */
  const flush = useCallback(async () => {
    let q = readQueue();
    while (q.length) {
      const item = q[0];
      try {
        const r = await fetch("/api/kiosk/checkin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assignmentId: item.assignmentId, at: item.at }) });
        if (!r.ok && r.status < 500) {
          // The server understood and said no (Mass not today, seat gone). Drop it rather than retry forever.
          q = q.slice(1);
          writeQueue(q);
          continue;
        }
        if (!r.ok) break;
        q = q.slice(1);
        writeQueue(q);
      } catch {
        break; // still offline
      }
    }
    setQueued(q);
  }, []);

  const load = useCallback(async () => {
    try {
      await flush();
      const r = await fetch("/api/kiosk/today", { cache: "no-store" });
      if (!r.ok) throw new Error(r.status === 401 ? "This screen is no longer authorized." : "Could not load today's schedule.");
      const d: Today = await r.json();
      setData(d);
      setSkew(ms(d.now) - Date.now());
      setError(null);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(/fetch|network/i.test(msg) ? OFFLINE : msg);
    }
  }, [flush]);

  useEffect(() => {
    const t = setTimeout(() => setQueued(readQueue()), 0); // after hydration, so the server and first client render match
    return () => clearTimeout(t);
  }, []);

  useEffect(() => {
    const first = setTimeout(load, 0);
    const t = setInterval(load, 20_000);
    const c = setInterval(() => setClock(new Date()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      clearInterval(c);
    };
  }, [load]);

  // Only one Mass is ever on screen: the one whose check-in window is open right now.
  const now = clock.getTime() + skew;
  const mass = data?.masses.find((m) => ms(m.opensAt) <= now && now < ms(m.closesAt)) ?? null;
  const next = data?.masses.find((m) => ms(m.opensAt) > now) ?? null;
  // A Mass that started in the last hour and is now closed, so a latecomer sees why their name is gone.
  const closed = !mass ? ([...(data?.masses ?? [])].reverse().find((m) => ms(m.closesAt) <= now && now - ms(m.startsAt) < 60 * 60_000) ?? null) : null;
  const massId = mass?.id ?? null;

  // When the window closes (or the next one opens), put away anything left open on screen.
  useEffect(() => {
    const t = setTimeout(() => {
      setConfirm(null);
      setFill(null);
      setPinAsk(null);
      setPin("");
      setFillPin(null);
    }, 0);
    return () => clearTimeout(t);
  }, [massId]);

  useEffect(() => {
    if (!toast || pinAsk) return; // an Undo waiting on the PIN pad keeps its toast
    const t = setTimeout(() => setToast(null), 6000);
    return () => clearTimeout(t);
  }, [toast, pinAsk]);

  async function checkIn(slot: Slot) {
    if (!slot.assignmentId) return;
    setConfirm(null);
    try {
      const r = await fetch("/api/kiosk/checkin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assignmentId: slot.assignmentId }) });
      if (r.ok) setToast({ text: `${slot.name} checked in.`, undo: slot.assignmentId });
      else setToast({ text: (await r.json().catch(() => ({}))).error ?? "That did not go through." });
    } catch {
      // Offline: remember the tap on this screen and send it when the connection returns.
      const q = [...readQueue(), { assignmentId: slot.assignmentId, at: new Date().toISOString(), name: slot.name ?? "" }];
      writeQueue(q);
      setQueued(q);
      setToast({ text: `${slot.name} checked in. Saved on this screen until the connection is back.` });
    }
    load();
  }
  /** Returns null when it worked, otherwise the message to show (on the PIN pad when a PIN was sent). */
  async function undo(assignmentId: string, withPin?: string): Promise<string | null> {
    try {
      const r = await fetch("/api/kiosk/checkin", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ assignmentId, undo: true, pin: withPin }) });
      if (!r.ok) return (await r.json().catch(() => ({}))).error ?? "That did not go through.";
    } catch {
      return "No connection. Undo from the admin Mass page later.";
    }
    setToast(null);
    load();
    return null;
  }
  async function openFill(slot: Slot, ministryId: string, ministry: string, withPin?: string): Promise<string | null> {
    try {
      const r = await fetch(`/api/kiosk/fill?ministryId=${ministryId}`, withPin ? { headers: { "x-kiosk-pin": withPin } } : undefined);
      if (!r.ok) return (await r.json().catch(() => ({}))).error ?? "Could not load the roster.";
      setMembers((await r.json()).members);
    } catch {
      return "No connection. Fill-ins need the roster, so try again in a minute.";
    }
    setFillPin(withPin ?? null);
    setFill({ slot, ministryId, ministry });
    return null;
  }
  async function doFill(userId: string, name: string) {
    if (!fill) return;
    setFill(null);
    try {
      const r = await fetch("/api/kiosk/fill", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ positionId: fill.slot.positionId, userId, pin: fillPin ?? undefined }) });
      if (r.ok) setToast({ text: `${name} checked in as a fill-in.` });
      else setToast({ text: (await r.json().catch(() => ({}))).error ?? "Could not fill that slot." });
    } catch {
      setToast({ text: "No connection. Try the fill-in again in a minute." });
    }
    setFillPin(null);
    load();
  }
  /** Undo and fill-ins go through here: straight on when no PIN is set, otherwise the PIN pad first. */
  async function staffAction(ask: PinAsk) {
    if (data?.pinRequired) {
      setPin("");
      setPinError(null);
      setPinAsk(ask);
      return;
    }
    const err = ask.kind === "undo" ? await undo(ask.assignmentId) : await openFill(ask.slot, ask.ministryId, ask.ministry);
    if (err) setToast({ text: err });
  }
  async function submitPin() {
    if (!pinAsk || pin.length < 4) return;
    const err = pinAsk.kind === "undo" ? await undo(pinAsk.assignmentId, pin) : await openFill(pinAsk.slot, pinAsk.ministryId, pinAsk.ministry, pin);
    setPin("");
    if (err) setPinError(err);
    else setPinAsk(null);
  }
  const queuedIds = useMemo(() => new Set(queued.map((q) => q.assignmentId)), [queued]);

  const totals = mass
    ? mass.ministries.reduce(
        (acc, m) => {
          for (const s of m.slots) {
            acc.total++;
            if (s.checkedInAt) acc.here++;
            else if (!s.assignmentId || s.status === "sub_requested") acc.open++;
          }
          return acc;
        },
        { total: 0, here: 0, open: 0 },
      )
    : null;

  if (!mass) {
    return (
      <main className="kiosk flex min-h-full flex-1 flex-col items-center justify-center bg-[#0B1226] p-10 text-center text-white">
        <div className="text-sm font-semibold uppercase tracking-[0.14em] text-white/50">{parish} · Ministry check-in</div>
        <div className="mt-6 font-serif text-8xl tabular-nums">{clockTime(clock)}</div>
        <div className="mt-2 text-xl text-white/60">{clock.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</div>
        <div className="mt-10 max-w-2xl">
          {!data && !error && <p className="text-2xl text-white/60">Loading</p>}
          {closed && <p className="mb-4 text-2xl text-white/80">Check-in for the {fmtTime(closed.time)} Mass has closed.</p>}
          {data && next && (
            <>
              <p className="font-serif text-4xl">Check-in opens at {clockTime(next.opensAt)}</p>
              <p className="mt-2 text-2xl text-white/70">
                for the {fmtTime(next.time)} Mass{next.title ? ` · ${next.title}` : ""}
              </p>
            </>
          )}
          {data && !next && <p className="font-serif text-4xl">{data.masses.length ? "No more Masses today" : "No Masses today"}</p>}
        </div>
        {error && <div className="mt-8 rounded-lg bg-rust px-5 py-3 text-base">{error}</div>}
        {!error && queued.length > 0 && <div className="mt-8 rounded-lg bg-gold/30 px-5 py-3 text-base text-gold">{queued.length} check-in{queued.length === 1 ? "" : "s"} waiting to send.</div>}
      </main>
    );
  }

  return (
    <main className="kiosk flex min-h-full flex-1 flex-col bg-navy text-white">
      <header className="flex items-center justify-between gap-6 border-b border-white/10 px-6 py-4">
        <div className="min-w-0">
          <div className="text-sm font-semibold uppercase tracking-[0.14em] text-white/60">{parish} · Ministry check-in</div>
          <h1 className="font-serif text-4xl">
            {mass.practice ? (
              "Practice Mass"
            ) : (
              <>
                {fmtTime(mass.time)} Mass {mass.title && <span className="text-white/70">· {mass.title}</span>}
              </>
            )}
          </h1>
        </div>
        <div className="shrink-0 text-right">
          <div className="font-serif text-4xl tabular-nums">{clockTime(clock)}</div>
          <div className="text-base text-white/60">{mass.practice ? "Open all day" : `Closes at ${clockTime(mass.closesAt)}`}</div>
        </div>
      </header>

      {mass.practice && <div className="bg-gold px-6 py-2 text-center text-lg font-semibold text-navy">Practice mode. These are sample people, not a real Mass.</div>}
      {error && <div className="bg-rust px-6 py-2 text-base">{error}</div>}
      {!error && queued.length > 0 && <div className="bg-gold/30 px-6 py-2 text-base text-gold">{queued.length} check-in{queued.length === 1 ? "" : "s"} waiting to send.</div>}

      <section className="flex-1 overflow-y-auto px-6 pb-24 pt-4">
        <div className="mb-4 flex flex-wrap items-baseline justify-between gap-3">
          <p className="text-2xl font-semibold">Tap your name</p>
          {totals && (
            <div className="text-base text-white/70">
              <span className="text-green-300">{totals.here} here</span> · {totals.total - totals.here - totals.open} expected · <span className={totals.open ? "text-gold" : ""}>{totals.open} open</span>
            </div>
          )}
        </div>
        {mass.notes && <div className="mb-4 rounded-lg bg-gold/20 px-4 py-3 text-lg text-gold">{mass.notes}</div>}
        {mass.ministries.length === 0 && <p className="py-10 text-center text-xl text-white/60">No seats at this Mass.</p>}
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {/* Ministries with people to check in come first, and names come before open seats. */}
          {[...mass.ministries]
            .sort((x, y) => Number(y.slots.some((s) => s.assignmentId && s.status !== "sub_requested")) - Number(x.slots.some((s) => s.assignmentId && s.status !== "sub_requested")))
            .map((g) => {
              const isOpen = (s: Slot) => !s.assignmentId || s.status === "sub_requested";
              const named = g.slots.filter((s) => !isOpen(s));
              const open = g.slots.filter(isOpen);
              return (
                <div key={g.id} className="rounded-xl bg-white/5 p-3">
                  <div className="mb-2 flex items-center gap-2 text-lg">
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full" style={{ background: g.color }} />
                    <span className="font-semibold">{g.name}</span>
                    <span className="ml-auto text-sm text-white/60">
                      {g.slots.filter((s) => s.checkedInAt).length}/{g.slots.length}
                    </span>
                  </div>
                  <div className="grid gap-2">
                    {named.map((s) => {
                      const here = !!s.checkedInAt || (!!s.assignmentId && queuedIds.has(s.assignmentId));
                      const role = s.label && !/^#\d+$/.test(s.label) ? s.label : null;
                      return (
                        <button
                          key={s.positionId}
                          disabled={here}
                          onClick={() => setConfirm({ slot: s, ministry: g.name })}
                          className={`flex min-h-20 items-center justify-between gap-3 rounded-lg px-4 py-3 text-left transition ${here ? "bg-green-600 text-white" : "bg-white text-navy hover:bg-cream active:scale-[0.99]"}`}
                        >
                          <span className="min-w-0">
                            <span className="block text-2xl font-medium">{s.name}</span>
                            {role && <span className={`block text-base ${here ? "text-white/80" : "text-navy/60"}`}>{role}</span>}
                          </span>
                          <span className="shrink-0 text-base font-semibold">{here ? "✓ Here" : "Tap to check in"}</span>
                        </button>
                      );
                    })}
                    {/* One row per kind of open seat, so a guitarist fills the guitar seat and not a vocal one. */}
                    {[...new Set(open.map((s) => roleOf(s.label)))].map((role) => {
                      const seats = open.filter((s) => roleOf(s.label) === role);
                      return (
                        <button
                          key={role}
                          disabled={!data?.fillIn}
                          onClick={() => staffAction({ kind: "fill", slot: seats[0], ministryId: g.id, ministry: role ? `${g.shortName} · ${role}` : g.shortName })}
                          className="flex min-h-14 items-center justify-between gap-3 rounded-lg border-2 border-dashed border-gold/50 px-4 py-2 text-left text-lg text-gold enabled:hover:bg-gold/10"
                        >
                          <span>
                            {seats.length} open {role ? `${role} ` : ""}
                            {seats.length === 1 ? "seat" : "seats"}
                          </span>
                          {data?.fillIn && <span className="text-base font-semibold">Fill in</span>}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
        </div>
      </section>

      {confirm && (
        <Modal onClose={() => setConfirm(null)}>
          <div className="text-center">
            <div className="text-sm uppercase tracking-wide text-navy/60">{confirm.ministry}</div>
            <div className="my-3 font-serif text-4xl text-navy">{confirm.slot.name}</div>
            <p className="mb-6 text-xl text-navy/70">Check in for the {mass.practice ? "practice" : fmtTime(mass.time)} Mass?</p>
            <div className="flex gap-3">
              <button onClick={() => setConfirm(null)} className="flex-1 rounded-xl border-2 border-navy/30 py-5 text-2xl text-navy">
                Not me
              </button>
              <button onClick={() => checkIn(confirm.slot)} className="flex-1 rounded-xl bg-navy py-5 text-2xl font-semibold text-white">
                Yes, I&apos;m here
              </button>
            </div>
          </div>
        </Modal>
      )}

      {fill && (
        <Modal onClose={() => setFill(null)}>
          <div className="mb-3 text-center">
            <div className="text-sm uppercase tracking-wide text-navy/60">Filling in · {fill.ministry}</div>
            <div className="font-serif text-2xl text-navy">Who is covering this slot?</div>
          </div>
          {members.length === 0 ? (
            <p className="py-6 text-center text-navy/60">Loading</p>
          ) : (
            <div className="grid max-h-[50vh] grid-cols-2 gap-2 overflow-y-auto sm:grid-cols-3">
              {members.map((m) => (
                <button key={m.id} onClick={() => doFill(m.id, m.name)} className="min-h-14 rounded-lg bg-cream px-3 py-3 text-left text-lg text-navy hover:bg-gold/30">
                  {m.name}
                </button>
              ))}
            </div>
          )}
          <button onClick={() => setFill(null)} className="mt-4 w-full rounded-xl border border-line py-3 text-navy">
            Cancel
          </button>
        </Modal>
      )}

      {pinAsk && (
        <Modal onClose={() => setPinAsk(null)}>
          <div className="text-center">
            <div className="text-sm uppercase tracking-wide text-navy/60">{pinAsk.kind === "undo" ? "Undo a check-in" : `Fill in · ${pinAsk.ministry}`}</div>
            <div className="mt-1 font-serif text-3xl text-navy">Staff PIN</div>
            <div className="mx-auto mt-4 flex h-14 w-56 items-center justify-center rounded-xl border-2 border-navy/20 text-4xl tracking-[0.4em] text-navy" aria-label={`${pin.length} digits entered`}>
              {"•".repeat(pin.length)}
            </div>
            <p className="mt-2 min-h-7 text-lg text-red-700" role="alert">
              {pinError}
            </p>
          </div>
          <div className="mx-auto mt-2 grid max-w-xs grid-cols-3 gap-2">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
              <button key={d} onClick={() => { setPinError(null); setPin((p) => (p.length < 8 ? p + d : p)); }} className="min-h-16 rounded-xl bg-cream text-3xl text-navy active:bg-sand">
                {d}
              </button>
            ))}
            <button onClick={() => setPin((p) => p.slice(0, -1))} className="min-h-16 rounded-xl border border-line text-lg text-navy">
              Delete
            </button>
            <button onClick={() => { setPinError(null); setPin((p) => (p.length < 8 ? p + "0" : p)); }} className="min-h-16 rounded-xl bg-cream text-3xl text-navy active:bg-sand">
              0
            </button>
            <button onClick={submitPin} disabled={pin.length < 4} className="min-h-16 rounded-xl bg-navy text-xl font-semibold text-white disabled:opacity-40">
              OK
            </button>
          </div>
          <button onClick={() => setPinAsk(null)} className="mt-4 w-full rounded-xl border border-line py-3 text-lg text-navy">
            Cancel
          </button>
        </Modal>
      )}

      {toast && (
        <div className="fixed inset-x-0 bottom-0 flex justify-center p-4">
          <div className="flex items-center gap-5 rounded-full bg-white px-7 py-4 text-xl text-navy shadow-lg">
            {toast.text}
            {toast.undo && (
              <button onClick={() => staffAction({ kind: "undo", assignmentId: toast.undo! })} className="min-h-11 px-2 text-lg font-semibold text-rust underline">
                Undo
              </button>
            )}
          </div>
        </div>
      )}
    </main>
  );
}

function Modal({ children, onClose }: { children: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6" onClick={onClose}>
      <div className="w-full max-w-lg rounded-2xl bg-white p-6 text-ink shadow-2xl" onClick={(e) => e.stopPropagation()}>
        {children}
      </div>
    </div>
  );
}
