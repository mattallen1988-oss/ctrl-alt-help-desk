import { cn } from "@/lib/utils";
import type { SlaState } from "@shared/schema";
import { AlertTriangle, CheckCircle2, Clock, PauseCircle, Wrench, LifeBuoy } from "lucide-react";
import type { ReactNode } from "react";

export const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

export function timeAgo(iso: string | null | undefined) {
  if (!iso) return "";
  const diff = Date.now() - new Date(iso).getTime();
  const m = Math.round(diff / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  if (d < 30) return `${d}d ago`;
  return new Date(iso).toLocaleDateString();
}

export function dueIn(iso: string | null | undefined) {
  if (!iso) return "";
  const diff = new Date(iso).getTime() - Date.now();
  const abs = Math.abs(diff);
  const m = Math.round(abs / 60000);
  const txt = m < 60 ? `${m}m` : m < 1440 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${Math.round(m / 1440)}d`;
  return diff < 0 ? `${txt} overdue` : `in ${txt}`;
}

export function fmtDate(iso: string | null | undefined) {
  if (!iso) return "";
  return new Date(iso).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
}

export function fmtMinutes(m: number) {
  if (!m) return "0m";
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60 ? `${m % 60}m` : ""}`.trim() : `${m}m`;
}

const statusStyles: Record<string, string> = {
  new: "bg-sky-100 text-sky-800 dark:bg-sky-500/15 dark:text-sky-300",
  open: "bg-blue-100 text-blue-800 dark:bg-blue-500/15 dark:text-blue-300",
  pending: "bg-amber-100 text-amber-800 dark:bg-amber-500/15 dark:text-amber-300",
  resolved: "bg-emerald-100 text-emerald-800 dark:bg-emerald-500/15 dark:text-emerald-300",
  closed: "bg-slate-200 text-slate-700 dark:bg-slate-500/20 dark:text-slate-300",
};

export function StatusPill({ status, className }: { status: string; className?: string }) {
  return (
    <span
      data-testid={`status-${status}`}
      className={cn("inline-flex items-center rounded px-1.5 py-0.5 text-xs font-medium", statusStyles[status], className)}
    >
      {cap(status)}
    </span>
  );
}

const prioDot: Record<string, string> = {
  critical: "bg-red-600 dark:bg-red-500",
  high: "bg-orange-500",
  normal: "bg-sky-500",
  low: "bg-slate-400",
};

export function PriorityLabel({ priority, className }: { priority: string; className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-1.5 text-xs", priority === "critical" && "font-semibold text-red-700 dark:text-red-400", className)}>
      <span className={cn("size-2 rounded-full", prioDot[priority])} aria-hidden />
      {cap(priority)}
    </span>
  );
}

export function TypeLabel({ type }: { type: string }) {
  const Icon = type === "request" ? LifeBuoy : Wrench;
  return (
    <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
      <Icon className="size-3.5" aria-hidden />
      {type === "request" ? "Request" : "Incident"}
    </span>
  );
}

export function SlaChip({ state, due, label }: { state: SlaState; due?: string | null; label?: string }) {
  if (state === "none") return <span className="text-xs text-muted-foreground">No target</span>;
  const map: Record<Exclude<SlaState, "none">, { cls: string; icon: ReactNode; text: string }> = {
    ok: { cls: "text-muted-foreground", icon: <Clock className="size-3.5" />, text: dueIn(due) },
    warning: { cls: "text-amber-700 dark:text-amber-400 font-medium", icon: <Clock className="size-3.5" />, text: dueIn(due) },
    breached: { cls: "text-red-700 dark:text-red-400 font-semibold", icon: <AlertTriangle className="size-3.5" />, text: due ? dueIn(due) : "Breached" },
    paused: { cls: "text-muted-foreground", icon: <PauseCircle className="size-3.5" />, text: "Paused" },
    met: { cls: "text-emerald-700 dark:text-emerald-400", icon: <CheckCircle2 className="size-3.5" />, text: "Met" },
  };
  const m = map[state];
  return (
    <span className={cn("inline-flex items-center gap-1 text-xs whitespace-nowrap", m.cls)} title={label}>
      {m.icon}
      {label ? <span className="sr-only">{label}: </span> : null}
      {m.text}
    </span>
  );
}

export function Initials({ name, className }: { name: string; className?: string }) {
  const parts = name.trim().split(/\s+/);
  const ini = ((parts[0]?.[0] ?? "") + (parts.length > 1 ? parts[parts.length - 1][0] : "")).toUpperCase();
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-[11px] font-semibold text-accent-foreground",
        className,
      )}
    >
      {ini || "?"}
    </span>
  );
}

export function EmptyState({ icon, title, body, action }: { icon: ReactNode; title: string; body?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center">
      <div className="text-muted-foreground">{icon}</div>
      <p className="text-sm font-semibold">{title}</p>
      {body ? <p className="max-w-sm text-sm text-muted-foreground">{body}</p> : null}
      {action}
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3 border-b px-4 py-4 md:px-6">
      <div className="min-w-0">
        <h1 className="text-lg font-semibold leading-tight">{title}</h1>
        {description ? <p className="mt-0.5 text-sm text-muted-foreground">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Fills canned response placeholders like {{requester.first_name}}. */
export type TemplateContext = {
  ticketId: number | string; subject: string; requesterName: string; agentName: string; assetTag?: string | null; assetName?: string | null;
  department?: string; priority?: string; status?: string; category?: string; team?: string;
  outage?: { title: string; update: string } | null;
};
export function fillTemplate(body: string, ctx: TemplateContext) {
  const parts = ctx.requesterName.trim().split(/\s+/).filter(Boolean);
  // Skip ranks and titles such as "Capt." or "Dr." so greetings use the real first name
  const titles = /^(capt|lt|sgt|cpl|chief|det|ofc|officer|dr|mr|mrs|ms|mx|battalion|deputy|sheriff|major|col)\.?$/i;
  while (parts.length > 1 && titles.test(parts[0])) parts.shift();
  const first = parts[0] || "there";
  const map: Record<string, string> = {
    "requester.name": ctx.requesterName || "there",
    "requester.first_name": first,
    "ticket.id": String(ctx.ticketId),
    "ticket.subject": ctx.subject,
    "agent.name": ctx.agentName,
    "asset.tag": ctx.assetTag || "your device",
    "asset.name": ctx.assetName || ctx.assetTag || "your device",
    "requester.department": ctx.department || "your department",
    "ticket.priority": ctx.priority || "",
    "ticket.status": ctx.status || "",
    "ticket.category": ctx.category || "",
    "ticket.team": ctx.team || "IT",
    "agent.first_name": ctx.agentName.trim().split(/\s+/)[0] || "IT",
    today: new Date().toLocaleDateString([], { year: "numeric", month: "long", day: "numeric" }),
    "status.url": `${window.location.origin}/#/service-status`,
    "outage.title": ctx.outage?.title ?? "no current outage",
    "outage.update": ctx.outage?.update ?? "There is no current outage.",
  };
  return body.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (m, k) => map[k] ?? m);
}
