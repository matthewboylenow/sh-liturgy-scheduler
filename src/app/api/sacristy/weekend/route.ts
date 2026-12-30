import { NextResponse } from "next/server";
import { getKiosk } from "@/lib/kiosk";
import { SACRISTY, sacristyWeekend } from "@/lib/sacristy";

/** Read-only. Needs a sacristy screen's key; a check-in screen's key is refused. */
export async function GET() {
  if (!(await getKiosk(SACRISTY))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json({ masses: await sacristyWeekend(), now: new Date().toISOString() }, { headers: { "cache-control": "private, no-store" } });
}
