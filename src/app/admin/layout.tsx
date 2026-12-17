import { requireStaff } from "@/lib/auth";
import { Shell } from "@/components/shell";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireStaff();
  const admin = user.role === "admin";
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
      {children}
    </Shell>
  );
}
