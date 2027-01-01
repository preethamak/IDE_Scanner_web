"use client";

import Link from "next/link";
import HeaderAccount from "./HeaderAccount";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState, type ComponentType } from "react";
import { Activity, ArrowUpRight, BellRing, BookOpen, Bot, Boxes, Building2, ChevronDown, CircleHelp, Code2, FlaskConical, History, Menu, ShieldCheck, TerminalSquare, Users, X } from "lucide-react";

type NavItem = readonly [string, string, string, ComponentType];

// A deliberately small top row; everything secondary lives in one grouped menu.
const topLinks: readonly (readonly [string, string])[] = [
  ["/registry", "Registry"],
  ["/compare", "Compare"],
  ["/workspace", "Workspace"],
  ["/docs", "Docs"],
  ["/pricing", "Pricing"],
];

const moreGroups: readonly { label: string; items: readonly NavItem[] }[] = [
  { label: "Product", items: [
    ["/docs/mcp", "MCP for AI", "Look up reports from your AI assistant", Bot],
    ["/cli", "Local CLI", "Inspect extensions installed on your machine", TerminalSquare],
    ["/ide", "GuardRails IDE", "Choose which tools an agent can run", ShieldCheck],
    ["/registry/mcp", "MCP Registry", "Inspect servers before an agent connects", Boxes],
    ["/monitor", "Release Monitoring", "Review only meaningful permission changes", BellRing],
  ] },
  { label: "Solutions", items: [
    ["/solutions/developers", "Developers", "Know what runs inside your editor", Code2],
    ["/solutions/engineering-teams", "Engineering teams", "Assign reviews and track approvals", Users],
    ["/solutions/security-teams", "Security teams", "Review new permissions and block risky updates", Building2],
    ["/solutions/ai-agent-security", "AI-agent security", "Limit the tools available to agents", Bot],
  ] },
  { label: "Trust", items: [
    ["/research", "How analysis works", "How we check extension updates", BookOpen],
    ["/benchmark", "Validation", "Published tests, coverage, and limitations", FlaskConical],
    ["/faq", "FAQ", "Scanning, privacy and accounts", CircleHelp],
    ["/changelog", "Changelog", "Recent product updates", History],
    ["/status", "Status", "Live service health and incident history", Activity],
  ] },
];

export default function SiteNav() {
  const pathname = usePathname();
  const [open, setOpen] = useState<"more" | "mobile" | null>(null);
  const root = useRef<HTMLElement>(null);
  const moreToggle = useRef<HTMLButtonElement>(null);
  const mobileToggle = useRef<HTMLButtonElement>(null);
  const morePanel = useRef<HTMLDivElement>(null);
  const mobilePanel = useRef<HTMLDivElement>(null);
  const active = (href: string) => pathname === href || pathname.startsWith(`${href}/`);
  useEffect(() => {
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(null); };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || !open) return;
      const panel = open === "more" ? morePanel.current : mobilePanel.current;
      const toggle = open === "more" ? moreToggle.current : mobileToggle.current;
      // Restore focus only when Escape came from inside this disclosure.
      // An unrelated page control must never have its focus stolen.
      if (panel?.contains(document.activeElement)) toggle?.focus();
      setOpen(null);
    };
    document.addEventListener("pointerdown", outside); document.addEventListener("keydown", escape);
    return () => { document.removeEventListener("pointerdown", outside); document.removeEventListener("keydown", escape); };
  }, [open]);
  const menuLink = ([href, label, detail, Icon]: NavItem) => <Link href={href} key={`${href}-${label}`} onClick={() => setOpen(null)}><Icon/><span><strong>{label}</strong><small>{detail}</small></span><ArrowUpRight/></Link>;
  const moreActive = moreGroups.some((group) => group.items.some(([href]) => active(href)));
  return <nav className="primaryNav guardrailsNav" aria-label="Primary navigation" ref={root}>
    <button ref={mobileToggle} className="mobileNavToggle" aria-controls="mobile-nav-panel" aria-expanded={open === "mobile"} aria-label={open === "mobile" ? "Close navigation" : "Open navigation"} onClick={() => setOpen(open === "mobile" ? null : "mobile")}>{open === "mobile" ? <X/> : <Menu/>}</button>
    <div className="desktopNav">
      {topLinks.map(([href, label]) => <Link key={href} aria-current={active(href) ? "page" : undefined} className={active(href) ? "active" : ""} href={href}>{label}</Link>)}
      <div className="navMenu">
        <button ref={moreToggle} className={moreActive ? "active" : ""} aria-expanded={open === "more"} aria-controls="more-menu" onClick={() => setOpen(open === "more" ? null : "more")}>More<ChevronDown/></button>
        <div ref={morePanel} id="more-menu" className={`navPopover groupedNavPopover ${open === "more" ? "isOpen" : ""}`}>
          {moreGroups.map((group) => <div className="mobileNavGroup" key={group.label}><span>{group.label}</span>{group.items.map((item) => menuLink(item))}</div>)}
        </div>
      </div>
    </div>
    <div ref={mobilePanel} id="mobile-nav-panel" className={`mobileNavPanel ${open === "mobile" ? "isOpen" : ""}`}>
      <div className="mobileNavGroup"><span>Explore</span>
        {menuLink(["/registry", "Extension Registry", "Search by extension or publisher", Boxes])}
        {menuLink(["/compare", "Compare releases", "Compare permissions across versions", Boxes])}
        {menuLink(["/workspace", "Team Workspace", "Track updates and assign reviewers", Users])}
        {menuLink(["/docs", "Docs and API", "Connect your CI pipeline or assistant", BookOpen])}
        {menuLink(["/pricing", "Pricing", "Plans and product availability", History])}
      </div>
      <div className="mobileNavGroup"><span>Account</span><HeaderAccount /></div>
      {moreGroups.map((group) => <div className="mobileNavGroup" key={group.label}><span>{group.label}</span>{group.items.map((item) => menuLink(item))}</div>)}
    </div>
  </nav>;
}
