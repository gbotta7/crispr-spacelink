"use client";

import Link from "next/link"; // still used by the tabs
import { usePathname } from "next/navigation";
import { SessionProvider, useSession } from "./SessionProvider.jsx";

const TABS = [
  { href: "/network", label: "Network browser" },
  { href: "/genome", label: "Genome browser" },
];

function Header() {
  const pathname = usePathname();
  return (
    <header className="app-header">
      {/* The banner is a plain image, not a link: navigation happens only through the two tabs below. */}
      <div className="app-banner">
        <img src="/logo.svg" alt="Panbacgraph explorer" className="app-logo" />
      </div>
      <nav className="view-toggle" aria-label="Pages">
        {TABS.map((tab) => {
          const active = pathname === tab.href || pathname.startsWith(`${tab.href}/`);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              className={"view-toggle-btn" + (active ? " active" : "")}
              aria-current={active ? "page" : undefined}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
    </header>
  );
}

// Pages only render once the session exists: they all need it to fetch anything.
function Gate({ children }) {
  const { state, error } = useSession();
  if (state === "error") return <div className="error-banner">{error}</div>;
  if (state !== "ready") return null;
  return children;
}

export default function AppShell({ children }) {
  return (
    <SessionProvider>
      <div className="app-shell">
        <Header />
        <Gate>{children}</Gate>
      </div>
    </SessionProvider>
  );
}
