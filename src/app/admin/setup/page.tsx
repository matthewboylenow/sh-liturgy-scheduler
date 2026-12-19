import Link from "next/link";
import { requireAdmin } from "@/lib/auth";
import { PageTitle } from "@/components/shell";

export const metadata = { title: "Setup" };

const SECTIONS = [
  { href: "/admin/mass-times", title: "Mass times", text: "The weekend Masses and how many people each one needs." },
  { href: "/admin/ministries", title: "Ministries", text: "Names, colors, roles, and which ones check in at the screen." },
  { href: "/admin/settings", title: "Sign-up and check-in", text: "Practice mode, how far ahead volunteers can sign up, when the check-in screen opens, the staff PIN, and the no-show alert." },
  { href: "/admin/kiosks", title: "Check-in screens", text: "Set up or turn off the screen in the sacristy." },
  { href: "/admin/log", title: "Activity log", text: "Who changed what, and every text and email sent." },
];

export default async function SetupPage() {
  await requireAdmin();
  return (
    <>
      <PageTitle title="Setup" />
      <ul className="grid gap-3 sm:grid-cols-2">
        {SECTIONS.map((s) => (
          <li key={s.href}>
            <Link href={s.href} className="card flex h-full items-center justify-between gap-4 p-5 transition hover:border-navy/40">
              <span>
                <span className="block font-serif text-xl text-navy">{s.title}</span>
                <span className="mt-1 block text-base text-muted">{s.text}</span>
              </span>
              <span aria-hidden className="text-2xl text-navy/50">
                ›
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </>
  );
}
