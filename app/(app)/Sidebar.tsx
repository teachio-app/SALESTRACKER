"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { todoCounts } from "@/lib/supabase";
import Icon, { type IconName } from "@/app/Icon";
import { PAYOUT_OPEN } from "@/lib/payoutLog";
import { useDash } from "./DashContext";

// Rename the app here.
const APP_NAME = "DESKTRACKER";

type NavItem = { href: string; label: string; icon: IconName; badge: number; alert: boolean };

export default function Sidebar() {
  const path = usePathname();
  const { openAdd, openEntry, tickets, todos, payouts } = useDash();
  // Sales waiting to be linked, and payouts not ticked off yet.
  const reviewCount = tickets.filter((t) => t.needs_review).length
    + payouts.filter((p) => p.category === PAYOUT_OPEN).length;
  const todoCount = todoCounts(todos);

  // The money pages first, then the tools that feed them.
  const MAIN: NavItem[] = [
    { href: "/", label: "Overview", icon: "overview", badge: 0, alert: false },
    { href: "/events", label: "Events", icon: "events", badge: 0, alert: false },
    { href: "/cashflow", label: "Cashflow", icon: "cashflow", badge: 0, alert: false },
    { href: "/charts", label: "Charts", icon: "charts", badge: 0, alert: false },
  ];
  const TOOLS: NavItem[] = [
    { href: "/market", label: "Market", icon: "market", badge: 0, alert: false },
    { href: "/review", label: "Review", icon: "review", badge: reviewCount, alert: false },
    // The badge counts what's still open; it turns red once something is late,
    // so a missed deadline is visible from any page without opening the list.
    { href: "/todo", label: "To do", icon: "todo", badge: todoCount.open, alert: todoCount.overdue > 0 },
    { href: "/scanner", label: "Scanner", icon: "scanner", badge: 0, alert: false },
  ];

  const item = (n: NavItem) => (
    <Link key={n.href} href={n.href}
          className={"nav-btn" + (path === n.href ? " is-active" : "")}
          aria-current={path === n.href ? "page" : undefined}>
      <Icon name={n.icon} className="nav-icon" />
      <span className="nav-text">{n.label}</span>
      {n.badge > 0 && (
        <span className={"nav-badge" + (n.alert ? " is-late" : "")}>{n.badge}</span>
      )}
    </Link>
  );

  return (
    <aside className="sidebar">
      {/* The logo is the way home, the way it is on every other site. */}
      <Link className="logo" href="/">
        <span className="logo-mark" aria-hidden>
          <svg viewBox="0 0 64 64">
            <defs>
              <linearGradient id="tmark" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0" stopColor="#5aa7f5" />
                <stop offset="1" stopColor="#2a6fd0" />
              </linearGradient>
            </defs>
            <rect width="64" height="64" rx="16" fill="url(#tmark)" />
            <rect x="0.75" y="0.75" width="62.5" height="62.5" rx="15.25" fill="none" stroke="#fff" strokeOpacity="0.18" strokeWidth="1.5" />
            <path d="M16 17 H48 V26 H36.5 V49 H27.5 V26 H16 Z" fill="#fff" />
          </svg>
        </span>
        <span className="logo-text">{APP_NAME}</span>
      </Link>

      <div className="nav-actions">
        <button className="nav-btn nav-add" onClick={openAdd}>
          <Icon name="plus" className="nav-icon" />
          <span className="nav-text">Add purchase</span>
        </button>
        {/* Money that isn't a ticket batch — reachable from every page, because
            "I just got paid for the LA28 codes" happens wherever you are. */}
        <button className="nav-btn nav-add-alt" onClick={() => openEntry()}
                title="Add income / cost" aria-label="Add income / cost">
          <Icon name="wallet" className="nav-icon" />
          <span className="nav-text">Add income / cost</span>
        </button>
      </div>

      <nav className="nav-list" aria-label="Pages">
        <div className="nav-section">Workspace</div>
        {MAIN.map(item)}
        <div className="nav-section">Tools</div>
        {TOOLS.map(item)}
      </nav>
    </aside>
  );
}
