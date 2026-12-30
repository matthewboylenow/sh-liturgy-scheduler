"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SacristyMass } from "@/lib/sacristy";

type Weekend = { masses: SacristyMass[]; now: string };

const REFRESH_MS = 60_000;
/** With nobody touching the screen, it goes back to the next Mass, so a glance is always right. */
const IDLE_MS = 2 * 60_000;
/** A Mass stays the current one for this long after it starts. */
const MASS_MS = 60 * 60_000;

/** On an upright 1080 x 1920 screen .kiosk zooms 1.4, so this comes out at 36px, the same as sideways. */
const NAME = "text-3xl font-medium min-[1600px]:text-4xl portrait:min-[900px]:max-[1599px]:text-[1.625rem]";

const clockTime = (d: Date | number) => new Date(d).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

export function SacristyBoard({ parish }: { parish: string }) {
  const [data, setData] = useState<Weekend | null>(null);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skew, setSkew] = useState(0); // server clock minus this screen's clock
  const [clock, setClock] = useState<Date | null>(null); // set after hydration, so the server and first client render match
  const [picked, setPicked] = useState<string | null>(null);
  const idle = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async () => {
    let r: Response;
    try {
      r = await fetch("/api/sacristy/weekend", { cache: "no-store" });
    } catch {
      setError("No connection.");
      return;
    }
    if (r.status === 401) {
      // Disabled or removed by an admin: take the names off the screen.
      setData(null);
      setError("This screen is no longer authorized.");
      return;
    }
    if (!r.ok) {
      setError("Could not load the schedule.");
      return;
    }
    try {
      const d: Weekend = await r.json();
      setData(d);
      setSkew(new Date(d.now).getTime() - Date.now());
      setLoadedAt(Date.now());
      setError(null);
    } catch {
      setError("Could not load the schedule.");
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => {
      setClock(new Date());
      load();
    }, 0);
    const t = setInterval(load, REFRESH_MS);
    const c = setInterval(() => setClock(new Date()), 1000);
    return () => {
      clearTimeout(first);
      clearInterval(t);
      clearInterval(c);
    };
  }, [load]);

  const touched = useCallback(() => {
    if (idle.current) clearTimeout(idle.current);
    idle.current = setTimeout(() => setPicked(null), IDLE_MS);
  }, []);
  useEffect(() => () => void (idle.current && clearTimeout(idle.current)), []);

  const masses = data?.masses ?? [];
  const now = (clock?.getTime() ?? 0) + skew;
  const current = masses.find((m) => now < new Date(m.startsAt).getTime() + MASS_MS) ?? masses[masses.length - 1] ?? null;
  const mass = masses.find((m) => m.id === picked) ?? current;

  const checkIns = mass?.ministries.filter((m) => m.checkIn).flatMap((m) => m.people) ?? [];
  const here = checkIns.filter((p) => p.here).length;
  const scheduled = mass?.ministries.flatMap((m) => m.people).filter((p) => !p.needsSub).length ?? 0;

  return (
    <main className="kiosk flex h-dvh flex-col bg-navy text-white" onPointerDown={touched}>
      <header className="flex items-end justify-between gap-6 px-6 pb-4 pt-5">
        <div className="min-w-0">
          <div className="text-base font-semibold uppercase tracking-[0.14em] text-white/60">{parish} · Sacristy</div>
          <h1 className="mt-1 font-serif text-4xl">
            {mass ? (
              <>
                {mass.day} · {mass.time}
                {mass.title && <span className="text-white/70"> · {mass.title}</span>}
              </>
            ) : (
              "Weekend Masses"
            )}
          </h1>
        </div>
        <div className="shrink-0 font-serif text-4xl tabular-nums">{clock ? clockTime(clock) : ""}</div>
      </header>

      {masses.length > 0 && (
        <nav aria-label="Masses" className="flex gap-3 overflow-x-auto px-6 pb-4">
          {masses.map((m) => {
            const on = m.id === mass?.id;
            return (
              <button
                key={m.id}
                aria-pressed={on}
                onClick={() => setPicked(m.id)}
                className={`min-h-20 min-w-28 flex-1 whitespace-nowrap rounded-xl px-3 py-2 text-center transition ${on ? "bg-white text-navy" : "bg-white/10 text-white active:bg-white/20"}`}
              >
                <span className={`block text-lg ${on ? "text-navy/70" : "text-white/70"}`}>{m.day}</span>
                <span className="block text-2xl font-semibold">{m.time}</span>
              </button>
            );
          })}
        </nav>
      )}

      {error && (
        <div className="bg-rust px-6 py-2 text-lg">
          {error}
          {data && loadedAt && ` Last updated at ${clockTime(loadedAt)}.`}
        </div>
      )}

      <section key={mass?.id} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6 pt-2">
        {!mass && !error && <p className="py-16 text-center text-3xl text-white/60">{data ? "No Masses published for this weekend." : "Loading"}</p>}
        {mass && (
          <>
            <p className="mb-4 text-xl text-white/70">
              {here > 0 && <span className="text-green-300">{here} here · </span>}
              {scheduled} scheduled{mass.open > 0 && <span className="text-gold"> · {mass.open} to fill</span>}
            </p>
            {mass.notes && <div className="mb-4 rounded-lg bg-gold/20 px-4 py-3 text-2xl text-gold">{mass.notes}</div>}
            {mass.ministries.length === 0 && <p className="py-10 text-center text-2xl text-white/60">No seats at this Mass.</p>}
            <div className="gap-4 md:columns-2 xl:columns-3">
              {mass.ministries.map((g) => (
                <div key={g.name} className="mb-4 break-inside-avoid rounded-xl bg-white/5 px-4 py-3">
                  <h2 className="flex items-center gap-2 font-sans! text-xl font-semibold min-[1600px]:text-2xl text-white/80">
                    <span className="h-3.5 w-3.5 shrink-0 rounded-full ring-1 ring-white/40" style={{ background: g.color }} />
                    {g.name}
                  </h2>
                  <ul>
                    {g.people.map((p, i) => (
                      <li key={i} className="flex flex-wrap items-baseline justify-between gap-x-4 py-1.5">
                        <span className={`min-w-0 break-words ${NAME}`}>
                          {p.name}
                          {p.role && <span className="ml-3 text-xl font-normal text-white/60">{p.role}</span>}
                        </span>
                        {p.here ? <span className="shrink-0 text-xl font-semibold min-[1600px]:text-2xl text-green-300">✓ Here</span> : p.needsSub && <span className="shrink-0 text-xl font-semibold min-[1600px]:text-2xl text-gold">Needs a sub</span>}
                      </li>
                    ))}
                    {g.open > 0 && <li className="py-1.5 text-2xl text-gold">{g.open} open</li>}
                  </ul>
                </div>
              ))}
            </div>
          </>
        )}
      </section>
    </main>
  );
}
