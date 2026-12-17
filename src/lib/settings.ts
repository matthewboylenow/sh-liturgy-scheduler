import { eq } from "drizzle-orm";
import { db } from "@/db";
import { appSettings, DEFAULT_SETTINGS, type AppSettings } from "@/db/schema";

export async function getSettings(): Promise<AppSettings> {
  const [row] = await db.select().from(appSettings).where(eq(appSettings.id, 1));
  const d = row?.data ?? {};
  return {
    noShow: { ...DEFAULT_SETTINGS.noShow, ...(d.noShow ?? {}) },
    signup: { ...DEFAULT_SETTINGS.signup, ...(d.signup ?? {}) },
    kiosk: { ...DEFAULT_SETTINGS.kiosk, ...(d.kiosk ?? {}) },
  };
}

/** Replace one or more sections, keeping the rest. */
export async function saveSettings(patch: Partial<AppSettings>) {
  const data = { ...(await getSettings()), ...patch };
  await db
    .insert(appSettings)
    .values({ id: 1, data, updatedAt: new Date() })
    .onConflictDoUpdate({ target: appSettings.id, set: { data, updatedAt: new Date() } });
  return data;
}

/** Whether volunteers may sign up (or join a waitlist) for a Mass on this date. Staff assignment ignores it. */
export function signupOpen(settings: Pick<AppSettings, "signup">, date: string) {
  return !settings.signup.through || date <= settings.signup.through;
}
