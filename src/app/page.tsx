import { redirect } from "next/navigation";
import { GuardedLink } from "@/components/unsaved-changes";
import { getCurrentStaffProfile } from "@/lib/auth/current-staff";
import { RouteBookShell } from "./navigation-shell";

export const dynamic = "force-dynamic";

const supervisorShortcuts = [
  {
    href: "/supervisor/customers",
    title: "Customers",
    description: "Manage customer records and account details.",
    icon: "customers",
  },
  {
    href: "/supervisor/products",
    title: "Products",
    description: "Maintain the product catalog and pricing.",
    icon: "products",
  },
  {
    href: "/supervisor/van-days",
    title: "Van days",
    description: "Prepare drivers, visits, and van stock.",
    icon: "van-days",
  },
  {
    href: "/supervisor/reconciliation",
    title: "Reconciliation",
    description: "Review cash and close completed van days.",
    icon: "reconciliation",
  },
] as const;

const driverShortcuts = [
  {
    href: "/driver/visits",
    title: "Assigned visits",
    description: "See today's customers and record shop sales.",
    icon: "visits",
  },
  {
    href: "/driver/stock",
    title: "Van stock",
    description: "Check the products and quantities on your van.",
    icon: "stock",
  },
] as const;

const shortcutIcons = {
  customers: <><path d="M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20" /><circle cx="10" cy="7.5" r="3.5" /><path d="M16 4.3a3.5 3.5 0 0 1 0 6.8M20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35" /></>,
  products: <><path d="m4 7 8-4 8 4-8 4-8-4Z" /><path d="M4 7v10l8 4 8-4V7M12 11v10" /></>,
  "van-days": <><path d="M3 6h11v12H3zM14 10h4l3 3v5h-7z" /><circle cx="7.5" cy="18" r="1.5" /><circle cx="17.5" cy="18" r="1.5" /></>,
  reconciliation: <><path d="M4 19V5m0 14h16" /><path d="m7 15 4-4 3 2 5-6" /><path d="M16 7h3v3" /></>,
  visits: <><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z" /><circle cx="12" cy="10" r="2" /></>,
  stock: <><path d="m4 7 8-4 8 4v10l-8 4-8-4V7Z" /><path d="m4 7 8 4 8-4M12 11v10" /></>,
} as const;

export default async function Home() {
  const profile = await getCurrentStaffProfile();
  if (!profile) {
    redirect("/login");
  }
  const isSupervisor = profile.role === "SUPERVISOR";
  const shortcuts = isSupervisor ? supervisorShortcuts : driverShortcuts;

  return (
    <RouteBookShell role={profile.role}>
      <section aria-labelledby="workspace-title" className="workspace-hero">
        <div className="workspace-hero-copy">
          <span className="workspace-kicker">{roleName(profile.role)} Workspace</span>
          <h1 id="workspace-title">Welcome, {profile.displayName}</h1>
          <p>
            {isSupervisor
              ? "Manage customers, products, van days, and reconciliation."
              : "Your workspace for managing today's van-sales operations."}
          </p>
        </div>
        <div aria-hidden="true" className="workspace-hero-art">
          <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.35" viewBox="0 0 96 96">
            <path d="M18 72c14-4 15-24 30-28 13-4 17 10 30 4" strokeDasharray="4 5" />
            <circle cx="18" cy="72" r="7" fill="white" />
            <circle cx="48" cy="44" r="7" fill="white" />
            <path d="M70 31c0-7 5-12 12-12s12 5 12 12c0 9-12 21-12 21S70 40 70 31Z" fill="white" />
            <circle cx="82" cy="31" r="3" fill="currentColor" />
          </svg>
        </div>
      </section>

      <section aria-labelledby="workspace-shortcuts-title">
        <div className="workspace-section-heading">
          <div>
            <h2 id="workspace-shortcuts-title">{isSupervisor ? "Workspace shortcuts" : "Your day"}</h2>
            <p>{isSupervisor ? "Jump into a RouteBook workspace." : "Quick access to your assigned work."}</p>
          </div>
        </div>
        <div className="workspace-shortcuts">
          {shortcuts.map(({ href, title, description, icon }) => (
            <GuardedLink className="workspace-shortcut" href={href} key={href}>
              <span aria-hidden="true" className="workspace-shortcut-icon">
                <svg fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.7" viewBox="0 0 24 24">
                  {shortcutIcons[icon]}
                </svg>
              </span>
              <span className="workspace-shortcut-copy">
                <strong>{title}</strong>
                <span>{description}</span>
              </span>
              <span aria-hidden="true" className="workspace-shortcut-arrow">→</span>
            </GuardedLink>
          ))}
        </div>
      </section>
    </RouteBookShell>
  );
}

function roleName(role: "DRIVER" | "SUPERVISOR") {
  return role === "SUPERVISOR" ? "Supervisor" : "Driver";
}
