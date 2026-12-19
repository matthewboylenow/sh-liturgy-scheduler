import { requireStaff } from "@/lib/auth";
import Link from "next/link";
import { Shell } from "@/components/shell";
import { demoStatus, rollDemo } from "@/lib/demo";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireStaff();
  const admin = user.role === "admin";
  // Leads never see practice data, so they get no banner either.
  const practice = admin ? await demoStatus() : { on: false };
  if (practice.on) await rollDemo();
  const nav = [
    { href: "/admin", label: "Overview" },
    { href: "/admin/schedule", label: "Schedule" },
    { href: "/admin/people", label: "People" },
    ...(admin
      ? [
          { href: "/admin/reports", label: "Reports" },
          // Everything set once and rarely touched lives behind one tab.
          { href: "/admin/setup", label: "Setup", also: ["/admin/mass-times", "/admin/ministries", "/admin/kiosks", "/admin/settings", "/admin/log"] },
        ]
      : []),
  ];
  return (
    <Shell user={user} area="admin" nav={nav}>
      {practice.on && (
        <p className="mb-4 rounded-lg border border-gold/60 bg-gold/20 px-4 py-2 text-navy print:hidden">
          Practice mode is on.{" "}
          <Link href="/admin/settings#practice" className="font-semibold underline">
            Turn it off in Settings
          </Link>
        </p>
      )}
      {children}
    </Shell>
  );
}
