import { useEffect, useState, type ReactNode } from "react";
import { Link, useLocation } from "wouter";
import { SystemsBanner } from "@/components/systems-banner";
import { useQuery } from "@tanstack/react-query";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
  useSidebar,
} from "@/components/ui/sidebar";
import { Button } from "@/components/ui/button";
import {
  Inbox,
  ClipboardList,
  Activity,
  Network,
  User as UserIcon,
  UserX,
  AlarmClock,
  CheckCheck,
  Layers,
  HardDrive,
  BarChart3, ClipboardCheck,
  HeartPulse,
  LayoutDashboard,
  MessageSquareText,
  Settings,
  Users,
  LogOut,
  Moon,
  Gamepad2,
  Eye,
  Sun,
  Plus,
  ExternalLink,
  KeyRound,
  UsersRound,
  ListChecks,
  GitBranch,
  Repeat,
  ScrollText,
  ShieldCheck,
  FolderKanban,
  CalendarClock,
  AlertTriangle,
  FileText,
  Zap,
  PiggyBank, LifeBuoy, Store, Siren, Monitor, Menu as MenuIcon,
  Bookmark,
  Wrench,
  ServerCrash,
} from "lucide-react";
import { useAuth } from "@/lib/auth";
import { Initials } from "./common";

type Stats = { open: number; myTeams: number; teamTasks: number; unassigned: number; mine: number; urgent: number; resolvedWeek: number; breaching: number; snoozed?: number; watching?: number };

function useTheme() {
  const [dark, setDark] = useState(() => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);
  const [retro, setRetro] = useState(() => {
    try {
      return localStorage.getItem("helpdesk-retro") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    document.documentElement.classList.toggle("retro", retro);
    try {
      localStorage.setItem("helpdesk-retro", retro ? "1" : "0");
    } catch {
      /* storage blocked */
    }
  }, [retro]);
  return { dark, toggle: () => setDark((d) => !d), retro, toggleRetro: () => setRetro((r) => !r) };
}

/** The uploaded logo, or the built-in mark when there is none. */
export function LogoMark({ url }: { url?: string | null }) {
  if (url) return <img src={url} alt="" className="h-7 w-auto max-w-16 shrink-0 sm:max-w-36 object-contain group-data-[collapsible=icon]:max-w-7" data-testid="img-logo" />;
  return (
    <svg viewBox="0 0 32 32" className="size-7 shrink-0" aria-hidden>
      <rect width="32" height="32" rx="7" className="fill-primary" />
      <rect x="6.5" y="6.5" width="19" height="19" rx="4" fill="none" className="stroke-primary-foreground" strokeWidth="2" />
      <path d="M11.5 19.5L16 12.5l4.5 7" fill="none" className="stroke-primary-foreground" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Logo({ name }: { name: string }) {
  const { data: cfg } = useQuery<{ logoUrl?: string | null }>({ queryKey: ["/api/public/config"] });
  return (
    <div className="flex items-center gap-2 min-w-0">
      <LogoMark url={cfg?.logoUrl} />
      <span className="truncate text-sm font-semibold" data-testid="text-app-name">
        {name}
      </span>
    </div>
  );
}

/** Phone-only bar for the things agents do most. Ticket pages show their own action bar instead. */
function MobileTabs({ stats, location, canTickets }: { stats?: Stats; location: string; canTickets: boolean }) {
  const { toggleSidebar } = useSidebar();
  if (/^\/tickets\/\d+/.test(location)) return null;
  const tabs = [
    ...(canTickets ? [
      { href: "/", label: "Open", icon: Inbox, count: stats?.open, on: location === "/" || location === "/queue/open", test: "open" },
      { href: "/queue/mine", label: "Mine", icon: UserIcon, count: stats?.mine, on: location === "/queue/mine", test: "mine" },
      { href: "/new", label: "New", icon: Plus, on: location === "/new", test: "new" },
      { href: "/queue/breaching", label: "At risk", icon: AlarmClock, count: stats?.breaching, alert: true, on: location === "/queue/breaching", test: "breaching" },
    ] : []),
  ];
  const cls = (on: boolean) => `relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 text-[11px] ${on ? "font-semibold text-primary" : "text-muted-foreground"}`;
  return (
    <nav aria-label="Quick navigation" className="fixed inset-x-0 bottom-0 z-30 flex border-t bg-background pb-[env(safe-area-inset-bottom)] md:hidden" data-testid="mobile-tabs">
      {tabs.map((t) => (
        <Link key={t.href} href={t.href} className={cls(t.on)} data-testid={`tab-${t.test}`}>
          <t.icon className="size-5" />
          <span>{t.label}</span>
          {t.count ? <span className={`absolute right-1/4 top-1.5 min-w-4 rounded-full px-1 text-center text-[10px] font-semibold leading-4 ${"alert" in t && t.alert ? "bg-red-600 text-white" : "bg-primary text-primary-foreground"}`}>{t.count}</span> : null}
        </Link>
      ))}
      <button type="button" onClick={toggleSidebar} className={cls(false)} data-testid="tab-menu"><MenuIcon className="size-5" /><span>Menu</span></button>
    </nav>
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, logout, can } = useAuth();
  const [location] = useLocation();
  const { dark, toggle, retro, toggleRetro } = useTheme();
  const { data: stats } = useQuery<Stats>({ queryKey: ["/api/stats"], refetchInterval: 30000 });
  const { data: cfg } = useQuery<{ appName: string; helpUrl?: string }>({ queryKey: ["/api/public/config"] });
  const helpUrl = cfg?.helpUrl;
  const { data: myViews } = useQuery<{ id: number; name: string }[]>({ queryKey: ["/api/views"], enabled: can("tickets") });

  const queues = [
    { href: "/", label: "Open", icon: Inbox, count: stats?.open, test: "open" },
    { href: "/queue/mine", label: "Assigned to me", icon: UserIcon, count: stats?.mine, test: "mine" },
    { href: "/queue/myteams", label: "My teams", icon: UsersRound, count: stats?.myTeams, test: "myteams" },
    { href: "/queue/unassigned", label: "Unassigned", icon: UserX, count: stats?.unassigned, test: "unassigned" },
    { href: "/queue/breaching", label: "SLA at risk", icon: AlarmClock, count: stats?.breaching, test: "breaching", alert: true },
    { href: "/queue/watching", label: "Watching", icon: Eye, count: stats?.watching, test: "watching" },
    { href: "/queue/snoozed", label: "Snoozed", icon: Moon, count: stats?.snoozed, test: "snoozed" },
    { href: "/queue/resolved", label: "Resolved", icon: CheckCheck, test: "resolved" },
    { href: "/queue/all", label: "All tickets", icon: Layers, test: "all" },
  ];
  // Workspace links in logical groups; a group with nothing the user may open is hidden
  const toolGroups: { label: string; items: { area: string; href: string; label: string; icon: typeof Inbox; count?: number }[] }[] = [
    { label: "Service desk", items: [
      { area: "tickets", href: "/outages", label: "Outages", icon: Activity },
      { area: "tickets", href: "/maintenance", label: "Maintenance", icon: Wrench },
      { area: "tickets", href: "/systems", label: "Systems", icon: ServerCrash },
      { area: "tickets", href: "/review", label: "Weekly review", icon: ClipboardCheck },
      { area: "knowledge", href: "/knowledge", label: "Knowledge base", icon: Layers },
      { area: "knowledge", href: "/documents", label: "Documents", icon: FileText },
      { area: "canned", href: "/canned", label: "Canned responses", icon: MessageSquareText },
      { area: "publicsafety", href: "/public-safety", label: "Public safety", icon: Siren },
      { area: "automation", href: "/automation", label: "Automation", icon: Zap },
    ] },
    { label: "Work and planning", items: [
      { area: "workflows", href: "/tasks", label: "Team tasks", icon: ListChecks, count: stats?.teamTasks },
      { area: "workflows", href: "/workflows", label: "Workflows", icon: GitBranch },
      { area: "projects", href: "/projects", label: "Projects", icon: FolderKanban },
      { area: "projects", href: "/changes", label: "Changes", icon: CalendarClock },
      { area: "projects", href: "/problems", label: "Problems", icon: AlertTriangle },
    ] },
    { label: "Assets and systems", items: [
      { area: "assets", href: "/assets", label: "Assets", icon: HardDrive },
      { area: "assets", href: "/tech-services", label: "Technical services", icon: Network },
      { area: "access", href: "/access", label: "Access register", icon: ShieldCheck },
    ] },
    { label: "Money and vendors", items: [
      { area: "finance", href: "/approvals", label: "Approvals", icon: CheckCheck },
      { area: "finance", href: "/budgets", label: "Budgets", icon: PiggyBank },
      { area: "finance", href: "/contracts", label: "Contracts", icon: FileText },
      { area: "finance", href: "/vendors", label: "Vendors", icon: Store },
    ] },
    { label: "Reports", items: [
      { area: "reports", href: "/manager", label: "Manager dashboard", icon: LayoutDashboard },
      { area: "reports", href: "/reports", label: "Reports", icon: BarChart3 },
      { area: "reports", href: "/reports/council", label: "Monthly report", icon: BarChart3 },
    ] },
  ];
  const admin = [
    { href: "/settings", label: "Settings", icon: Settings },
    { href: "/agents", label: "Agents", icon: Users },
    { href: "/approvers", label: "Approvers", icon: CheckCheck },
    { href: "/templates", label: "Service catalog", icon: ClipboardList },
    { href: "/recurring", label: "Recurring tickets", icon: Repeat },
    { href: "/health", label: "System health", icon: HeartPulse },
    { href: "/audit", label: "Audit log", icon: ScrollText },
  ];
  const isActive = (href: string) => (href === "/" ? location === "/" : href === "/reports" ? location === "/reports" : location.startsWith(href));

  const style = { "--sidebar-width": "15rem", "--sidebar-width-icon": "3.25rem" } as React.CSSProperties;

  return (
    <SidebarProvider style={style}>
      <div className="flex h-screen w-full">
        <Sidebar collapsible="icon">
          <SidebarHeader className="px-3 py-3">
            <Logo name={cfg?.appName || "Ctrl-Alt-Help Desk"} />
          </SidebarHeader>
          <SidebarContent>
            {can("tickets", 2) && <SidebarGroup>
              <SidebarGroupContent>
                <Link href="/new">
                  <Button className="w-full justify-start group-data-[collapsible=icon]:w-8 group-data-[collapsible=icon]:px-0 group-data-[collapsible=icon]:justify-center" size="sm" data-testid="button-new-ticket">
                    <Plus />
                    <span className="group-data-[collapsible=icon]:hidden">New ticket</span>
                  </Button>
                </Link>
              </SidebarGroupContent>
            </SidebarGroup>}
            <SidebarGroup>
              <SidebarGroupLabel>Queues</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {(can("tickets") ? queues : []).map((q) => (
                    <SidebarMenuItem key={q.href}>
                      <SidebarMenuButton asChild isActive={isActive(q.href)} tooltip={q.label}>
                        <Link href={q.href} data-testid={`link-queue-${q.test}`}>
                          <q.icon />
                          <span>{q.label}</span>
                        </Link>
                      </SidebarMenuButton>
                      {q.count !== undefined && q.count > 0 ? (
                        <SidebarMenuBadge
                          data-testid={`count-queue-${q.test}`}
                          className={q.alert ? "text-red-700 dark:text-red-400 font-semibold" : undefined}
                        >
                          {q.count}
                        </SidebarMenuBadge>
                      ) : null}
                    </SidebarMenuItem>
                  ))}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            {can("tickets") && myViews?.length ? (
              <SidebarGroup data-testid="nav-group-my-views">
                <SidebarGroupLabel>My views</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {myViews.map((v) => (
                      <SidebarMenuItem key={v.id}>
                        <SidebarMenuButton asChild isActive={location === `/views/${v.id}`} tooltip={v.name}>
                          <Link href={`/views/${v.id}`} data-testid={`link-view-${v.id}`}>
                            <Bookmark />
                            <span>{v.name}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ) : null}
            {toolGroups.map((g) => {
              const items = g.items.filter((t) => can(t.area));
              if (!items.length) return null;
              return (
                <SidebarGroup key={g.label} data-testid={`nav-group-${g.label.toLowerCase().replace(/\s+/g, "-")}`}>
                  <SidebarGroupLabel>{g.label}</SidebarGroupLabel>
                  <SidebarGroupContent>
                    <SidebarMenu>
                      {items.map((t) => (
                        <SidebarMenuItem key={t.href}>
                          <SidebarMenuButton asChild isActive={isActive(t.href)} tooltip={t.label}>
                            <Link href={t.href} data-testid={`link-${t.label.toLowerCase().replace(/\s+/g, "-")}`}>
                              <t.icon />
                              <span>{t.label}</span>
                            </Link>
                          </SidebarMenuButton>
                          {t.count ? <SidebarMenuBadge data-testid="count-team-tasks">{t.count}</SidebarMenuBadge> : null}
                        </SidebarMenuItem>
                      ))}
                    </SidebarMenu>
                  </SidebarGroupContent>
                </SidebarGroup>
              );
            })}
            <SidebarGroup>
              <SidebarGroupLabel>Requesters</SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  <SidebarMenuItem>
                    <SidebarMenuButton asChild tooltip="Request portal">
                      <a href="#/submit" target="_blank" rel="noreferrer" data-testid="link-portal">
                        <ExternalLink />
                        <span>Request portal</span>
                      </a>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
            {user?.role === "admin" ? (
              <SidebarGroup>
                <SidebarGroupLabel>Admin</SidebarGroupLabel>
                <SidebarGroupContent>
                  <SidebarMenu>
                    {admin.map((t) => (
                      <SidebarMenuItem key={t.href}>
                        <SidebarMenuButton asChild isActive={isActive(t.href)} tooltip={t.label}>
                          <Link href={t.href} data-testid={`link-${t.label.toLowerCase()}`}>
                            <t.icon />
                            <span>{t.label}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    ))}
                  </SidebarMenu>
                </SidebarGroupContent>
              </SidebarGroup>
            ) : null}
          </SidebarContent>
          <SidebarFooter>
            <SidebarMenu>
              {helpUrl ? (
                <SidebarMenuItem>
                  <SidebarMenuButton asChild tooltip="Help and guides">
                    <a href={helpUrl} target="_blank" rel="noreferrer" data-testid="link-help">
                      <LifeBuoy />
                      <span>Help and guides</span>
                    </a>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ) : null}
              <SidebarMenuItem>
                <SidebarMenuButton asChild isActive={isActive("/account")} tooltip="Account">
                  <Link href="/account" data-testid="link-account">
                    <KeyRound />
                    <span className="truncate">{user?.name}</span>
                  </Link>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton onClick={() => logout()} tooltip="Sign out" data-testid="button-logout">
                  <LogOut />
                  <span>Sign out</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarFooter>
        </Sidebar>
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-2">
            <SidebarTrigger data-testid="button-sidebar-toggle" />
            <div className="flex items-center gap-1">
              {can("wallboard") && <Button variant="ghost" size="icon" asChild aria-label="Open wallboard" title="Wallboard" data-testid="button-wallboard"><a href="#/wallboard" target="_blank" rel="noreferrer"><Monitor /></a></Button>}
              <Button variant="ghost" size="icon" onClick={toggleRetro} aria-label={retro ? "Switch to standard theme" : "Switch to retro theme"} title={retro ? "Standard theme" : "Retro theme"} data-testid="button-retro">
                <Gamepad2 />
              </Button>
              <Button variant="ghost" size="icon" onClick={toggle} aria-label="Toggle dark mode" data-testid="button-theme">
                {dark ? <Sun /> : <Moon />}
              </Button>
              {user ? <Initials name={user.name} /> : null}
            </div>
          </header>
          <SystemsBanner />
          <main className="min-h-0 flex-1 overflow-y-auto pb-16 md:pb-0">{children}</main>
          <MobileTabs stats={stats} location={location} canTickets={can("tickets")} />
        </div>
      </div>
    </SidebarProvider>
  );
}
