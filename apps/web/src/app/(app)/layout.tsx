import Link from "next/link";
import type { ReactNode } from "react";

import {
  AgentsIcon,
  DashboardIcon,
  SkillsIcon,
  TeamsIcon,
} from "@/components/icons";

const navigation = [
  { href: "/dashboard", label: "Dashboard", icon: DashboardIcon },
  { href: "/tasks/new", label: "Tasks", icon: TeamsIcon },
  { href: "/agents", label: "Agents", icon: AgentsIcon },
  { href: "/skills", label: "Skills", icon: SkillsIcon },
  { href: "/teams", label: "Teams", icon: TeamsIcon },
  { href: "/memory", label: "Memory", icon: SkillsIcon },
];

export default function AppLayout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <Link className="brand" href="/agents">
          <span className="brand-mark">A</span>
          <span className="brand-name">Agent OS</span>
        </Link>
        <nav aria-label="Primary navigation" className="primary-nav">
          {navigation.map(({ href, label, icon: Icon }) => (
            <Link aria-label={label} href={href} key={href}>
              <Icon />
              <span>{label}</span>
            </Link>
          ))}
        </nav>
        <div className="sidebar-note">
          <span className="status-dot" />
          <div>
            <strong>OpenAI runtime</strong>
            <span>Ready for local worker</span>
          </div>
        </div>
      </aside>
      <main className="main-content">{children}</main>
    </div>
  );
}
