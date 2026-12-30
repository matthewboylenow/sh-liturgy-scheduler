import { redirect } from "next/navigation";
import { getKiosk } from "@/lib/kiosk";
import { SACRISTY } from "@/lib/sacristy";
import { env } from "@/lib/env";
import { SacristyBoard } from "./board";

export const metadata = { title: "Weekend Masses", robots: { index: false } };

export default async function SacristyPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  if (sp.key) redirect(`/api/kiosk/activate?key=${encodeURIComponent(sp.key)}`);
  if (!(await getKiosk(SACRISTY))) {
    return (
      <main className="flex flex-1 items-center justify-center bg-navy p-8 text-center text-white">
        <div>
          <h1 className="mb-2 text-3xl">This screen is not set up yet</h1>
          <p className="text-white/70">An admin adds a sacristy screen under Screens and opens that link here once.</p>
        </div>
      </main>
    );
  }
  return <SacristyBoard parish={env.parishName()} />;
}
