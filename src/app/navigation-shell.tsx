"use client";

import { useEffect, useRef, useState } from "react";
import { GuardedLink, UnsavedChangesProvider } from "@/components/unsaved-changes";
import { SignOutButton } from "./sign-out-button";
import type { StaffRole } from "@/lib/auth/authorization";

type NavigationItem = {
  label: string;
  href: string;
  icon: "overview" | "customers" | "products" | "van-days" | "reconciliation" | "visits" | "stock";
};

const navigationByRole: Record<StaffRole, NavigationItem[]> = {
  DRIVER: [
    { label: "Overview", href: "/", icon: "overview" },
    { label: "Assigned visits", href: "/driver/visits", icon: "visits" },
    { label: "Van stock", href: "/driver/stock", icon: "stock" },
  ],
  SUPERVISOR: [
    { label: "Overview", href: "/", icon: "overview" },
    { label: "Customers", href: "/supervisor/customers", icon: "customers" },
    { label: "Products", href: "/supervisor/products", icon: "products" },
    { label: "Van days", href: "/supervisor/van-days", icon: "van-days" },
    { label: "Reconciliation", href: "/supervisor/reconciliation", icon: "reconciliation" },
  ],
};

const iconPaths: Record<NavigationItem["icon"], React.ReactNode> = {
  overview: <><rect x="3.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="3.5" width="7" height="7" rx="1.5" /><rect x="3.5" y="13.5" width="7" height="7" rx="1.5" /><rect x="13.5" y="13.5" width="7" height="7" rx="1.5" /></>,
  customers: <><path d="M16 20v-1.5a3.5 3.5 0 0 0-3.5-3.5h-5A3.5 3.5 0 0 0 4 18.5V20" /><circle cx="10" cy="7.5" r="3.5" /><path d="M16 4.3a3.5 3.5 0 0 1 0 6.8M20 20v-1.5a3.5 3.5 0 0 0-2.5-3.35" /></>,
  products: <><path d="m4 7 8-4 8 4-8 4-8-4Z" /><path d="M4 7v10l8 4 8-4V7M12 11v10" /></>,
  "van-days": <><path d="M3 6h11v12H3zM14 10h4l3 3v5h-7z" /><circle cx="7.5" cy="18" r="1.5" /><circle cx="17.5" cy="18" r="1.5" /></>,
  reconciliation: <><path d="M4 19V5m0 14h16" /><path d="m7 15 4-4 3 2 5-6" /><path d="M16 7h3v3" /></>,
  visits: <><path d="M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0Z" /><circle cx="12" cy="10" r="2" /></>,
  stock: <><path d="m4 7 8-4 8 4v10l-8 4-8-4V7Z" /><path d="m4 7 8 4 8-4M12 11v10" /></>,
};

function NavigationIcon({ name }: { name: NavigationItem["icon"] }) {
  return (
    <svg
      aria-hidden="true"
      className="workspace-nav-icon"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.7"
      viewBox="0 0 24 24"
    >
      {iconPaths[name]}
    </svg>
  );
}

type RouteBookShellProps = {
  role: StaffRole;
  activePath?: string;
  children: React.ReactNode;
};

export function RouteBookShell({
  role,
  activePath = "/",
  children,
}: RouteBookShellProps) {
  const [isNavigationOpen, setIsNavigationOpen] = useState(false);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const roleLabel = role === "SUPERVISOR" ? "Supervisor" : "Driver";

  useEffect(() => {
    if (!isNavigationOpen) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      setIsNavigationOpen(false);
      menuButtonRef.current?.focus();
    }
    document.addEventListener("keydown", closeOnEscape);
    return () => document.removeEventListener("keydown", closeOnEscape);
  }, [isNavigationOpen]);

  return (
    <UnsavedChangesProvider>
      <div className="workspace-shell">
        <a className="workspace-skip-link" href="#main-content">
          Skip to content
        </a>

        <header className="workspace-mobile-header">
          <GuardedLink className="workspace-brand" href="/">
            <span aria-hidden="true" className="workspace-brand-mark">R</span>
            <span className="workspace-brand-name">RouteBook</span>
          </GuardedLink>
          <button
            aria-controls="primary-navigation"
            aria-expanded={isNavigationOpen}
            aria-label={isNavigationOpen ? "Close navigation menu" : "Open navigation menu"}
            className="workspace-menu-button"
            onClick={() => setIsNavigationOpen((isOpen) => !isOpen)}
            ref={menuButtonRef}
            type="button"
          >
            <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeWidth="2" viewBox="0 0 24 24">
              {isNavigationOpen ? <path d="m6 6 12 12M18 6 6 18" /> : <path d="M3 6h18M3 12h18M3 18h18" />}
            </svg>
          </button>
        </header>

        <aside className={`workspace-sidebar${isNavigationOpen ? " is-open" : ""}`}>
          <GuardedLink className="workspace-brand workspace-desktop-brand" href="/">
            <span aria-hidden="true" className="workspace-brand-mark">R</span>
            <span className="workspace-brand-name">RouteBook</span>
          </GuardedLink>

          <nav aria-label="Primary navigation" className="workspace-navigation" id="primary-navigation">
            {navigationByRole[role].map(({ href, label, icon }) => {
              const isActive = href === activePath;
              return (
                <GuardedLink
                  aria-current={isActive ? "page" : undefined}
                  className={`workspace-nav-link${isActive ? " is-active" : ""}`}
                  href={href}
                  key={href}
                  onNavigate={() => setIsNavigationOpen(false)}
                >
                  <NavigationIcon name={icon} />
                  <span>{label}</span>
                </GuardedLink>
              );
            })}
          </nav>

          <div className="workspace-sidebar-footer">
            <span className="workspace-role-label">{roleLabel} workspace</span>
            <SignOutButton />
          </div>
        </aside>

        {isNavigationOpen ? (
          <button
            aria-label="Dismiss navigation overlay"
            className="workspace-backdrop"
            onClick={() => setIsNavigationOpen(false)}
            type="button"
          />
        ) : null}

        <div className="workspace-main-column">
          <header className="workspace-topbar">
            <span className="workspace-topbar-label">{roleLabel} workspace</span>
          </header>
          <main className="workspace-main" id="main-content" tabIndex={-1}>
            {children}
          </main>
        </div>
      </div>
    </UnsavedChangesProvider>
  );
}
