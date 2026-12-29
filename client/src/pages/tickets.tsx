import { useAuth } from "@/lib/auth";
import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { PublicUser, TicketWithAssignee } from "@shared/schema";
import { PRIORITIES, STATUSES } from "@shared/schema";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useToast } from "@/hooks/use-toast";
import { api, queryClient } from "@/lib/queryClient";
import { Search, Inbox, Plus, HardDrive, X, GitMerge, BookmarkPlus } from "lucide-react";
import { BulkMergeDialog } from "@/components/merge";
import { EmptyState, PageHeader, PriorityLabel, SlaChip, StatusPill, TypeLabel, cap, timeAgo } from "@/components/common";

const VIEWS: Record<string, { title: string; description: string }> = {
  open: { title: "Open tickets", description: "New, open and pending work, most urgent first" },
  mine: { title: "Assigned to me", description: "Open tickets you own" },
  myteams: { title: "My teams", description: "Open tickets routed to support teams you belong to" },
  unassigned: { title: "Unassigned", description: "Nobody owns these yet" },
  breaching: { title: "SLA at risk", description: "Breached, or due within the warning window" },
  overdue: { title: "Overdue", description: "A response or resolution due date has already passed" },
  teamoverdue: { title: "Overdue for my teams", description: "Overdue tickets routed to support teams you belong to" },
  watching: { title: "Watching", description: "Open tickets you follow without owning them" },
  snoozed: { title: "Snoozed", description: "Open tickets set aside until a date or until the requester replies" },
  resolved: { title: "Resolved", description: "Resolved and closed tickets" },
  all: { title: "All tickets", description: "Every ticket, newest activity first" },
};

type SavedFilters = { view: string; q: string; priority: string; type: string; category: string; team: string; tag: string };
export type SavedView = { id: number; name: string; filters: SavedFilters; shared: boolean; mine: boolean; ownerName: string | null };

export default function TicketsPage() {
  const params = useParams<{ view?: string; id?: string }>();
  const savedId = params.id ? Number(params.id) : null;
  const { data: savedViews } = useQuery<SavedView[]>({ queryKey: ["/api/views"] });
  const saved = savedId ? savedViews?.find((v) => v.id === savedId) : undefined;
  const view = saved ? saved.filters.view : params.view && VIEWS[params.view] ? params.view : "open";
  const [, navigate] = useLocation();
  const [q, setQ] = useState("");
  const [priority, setPriority] = useState("any");
  const [type, setType] = useState("any");
  const [category, setCategory] = useState("any");
  const [team, setTeam] = useState("any");
  const [tag, setTag] = useState("any");
  const [selected, setSelected] = useState<number[]>([]);
  const [limit, setLimit] = useState(100);
  const [mergeOpen, setMergeOpen] = useState(false);
  const { toast } = useToast();
  const [, nav] = useLocation();
  const [saving, setSaving] = useState(false);
  const [viewName, setViewName] = useState("");
  const [shareIt, setShareIt] = useState(false);
  // Opening a saved view loads its filters into the controls
  useEffect(() => {
    if (!saved) return;
    const f = saved.filters, a = (v: string) => v || "any";
    setQ(f.q); setPriority(a(f.priority)); setType(a(f.type)); setCategory(a(f.category)); setTeam(a(f.team)); setTag(a(f.tag)); setLimit(100);
  }, [saved?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const filters = {
    view,
    q: q.trim(),
    priority: priority === "any" ? "" : priority,
    type: type === "any" ? "" : type,
    category: category === "any" ? "" : category,
    team: team === "any" ? "" : team,
    tag: tag === "any" ? "" : tag,
    limit,
  };
  const { data: allTags } = useQuery<{ tag: string; count: number }[]>({ queryKey: ["/api/tags"] });
  const { data: tickets, isLoading } = useQuery<TicketWithAssignee[]>({
    queryKey: ["/api/tickets", filters],
    refetchInterval: 30000,
  });
  const { data: settings } = useQuery<{ separateClients?: boolean; categories: string[]; supportTeams: { name: string }[] }>({ queryKey: ["/api/settings"] });
  const { data: agents } = useQuery<PublicUser[]>({ queryKey: ["/api/users"] });

  const bulk = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api("POST", "/api/tickets/bulk", { ids: selected, patch }),
    onSuccess: (r: { updated: number }) => {
      toast({ title: `Updated ${r.updated} ticket${r.updated === 1 ? "" : "s"}` });
      setSelected([]);
      queryClient.invalidateQueries({ queryKey: ["/api/tickets"] });
      queryClient.invalidateQueries({ queryKey: ["/api/stats"] });
    },
    onError: (e: Error) => toast({ title: "Bulk update failed", description: e.message, variant: "destructive" }),
  });

  const { can, user } = useAuth();
  const current = { view, q: q.trim(), priority: filters.priority, type: filters.type, category: filters.category, team: filters.team, tag: filters.tag };
  const afterSave = () => { queryClient.invalidateQueries({ queryKey: ["/api/views"] }); };
  const createView = useMutation({
    mutationFn: () => api("POST", "/api/views", { name: viewName, filters: current, shared: shareIt }) as Promise<SavedView>,
    onSuccess: (v) => { afterSave(); setSaving(false); setViewName(""); setShareIt(false); toast({ title: "View saved" }); nav(`/views/${v.id}`); },
    onError: (e: Error) => toast({ title: "Could not save the view", description: e.message, variant: "destructive" }),
  });
  const updateView = useMutation({
    mutationFn: () => api("PUT", `/api/views/${savedId}`, { filters: current }),
    onSuccess: () => { afterSave(); toast({ title: "View updated" }); },
    onError: (e: Error) => toast({ title: "Could not update the view", description: e.message, variant: "destructive" }),
  });
  const deleteView = useMutation({
    mutationFn: () => api("DELETE", `/api/views/${savedId}`),
    onSuccess: () => { afterSave(); toast({ title: "View deleted" }); nav("/"); },
  });
  const ids = useMemo(() => (tickets ?? []).map((t) => t.id), [tickets]);
  const allChecked = ids.length > 0 && selected.length === ids.length;
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const hasFilters = q || priority !== "any" || type !== "any" || category !== "any" || team !== "any" || tag !== "any";

  return (
    <div className="flex flex-col">
      <PageHeader
        title={saved ? saved.name : VIEWS[view].title}
        description={saved ? `Saved view${saved.shared ? " shared with everyone" : ""}. ${VIEWS[view].title} with your filters` : VIEWS[view].description}
        actions={
          !can("tickets", 2) ? null : <Link href="/new">
            <Button size="sm" data-testid="button-new-ticket-header">
              <Plus /> New ticket
            </Button>
          </Link>
        }
      />

      <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 md:px-6">
        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search subject, person, asset tag, #id"
            className="pl-8"
            data-testid="input-search"
          />
        </div>
        <Select value={priority} onValueChange={setPriority}>
          <SelectTrigger className="w-[130px]" data-testid="select-filter-priority">
            <SelectValue placeholder="Priority" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any priority</SelectItem>
            {PRIORITIES.map((p) => (
              <SelectItem key={p} value={p}>
                {cap(p)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={type} onValueChange={setType}>
          <SelectTrigger className="w-[130px]" data-testid="select-filter-type">
            <SelectValue placeholder="Type" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any type</SelectItem>
            <SelectItem value="incident">Incident</SelectItem>
            <SelectItem value="request">Request</SelectItem>
          </SelectContent>
        </Select>
        <Select value={category} onValueChange={setCategory}>
          <SelectTrigger className="w-[160px]" data-testid="select-filter-category">
            <SelectValue placeholder="Category" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any category</SelectItem>
            {(settings?.categories ?? []).map((c) => (
              <SelectItem key={c} value={c}>
                {c}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {allTags?.length ? (
          <Select value={tag} onValueChange={setTag}>
            <SelectTrigger className="w-[150px]" data-testid="select-filter-tag">
              <SelectValue placeholder="Tag" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any tag</SelectItem>
              {allTags.map((g) => <SelectItem key={g.tag} value={g.tag}>{g.tag} ({g.count})</SelectItem>)}
            </SelectContent>
          </Select>
        ) : null}
        <Select value={team} onValueChange={setTeam}>
          <SelectTrigger className="w-[180px]" data-testid="select-filter-team">
            <SelectValue placeholder="Team" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">Any team</SelectItem>
            {(settings?.supportTeams ?? []).map((t) => (
              <SelectItem key={t.name} value={t.name}>
                {t.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {hasFilters ? (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setQ("");
              setPriority("any");
              setType("any");
              setCategory("any");
              setTeam("any");
              setTag("any");
            }}
            data-testid="button-clear-filters"
          >
            <X /> Clear
          </Button>
        ) : null}
        {saved ? (
          (saved.mine || user?.role === "admin") ? (
            <>
              <Button variant="outline" size="sm" onClick={() => updateView.mutate()} disabled={updateView.isPending} data-testid="button-view-update">Update view</Button>
              <Button variant="ghost" size="sm" onClick={() => { if (confirm(`Delete the view "${saved.name}"?`)) deleteView.mutate(); }} data-testid="button-view-delete">Delete view</Button>
            </>
          ) : null
        ) : saving ? (
          <form className="flex flex-wrap items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (viewName.trim()) createView.mutate(); }}>
            <Input value={viewName} onChange={(e) => setViewName(e.target.value)} placeholder="View name" maxLength={50} className="h-8 w-40" autoFocus aria-label="View name" data-testid="input-view-name" />
            {user?.role === "admin" ? <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={shareIt} onCheckedChange={(v) => setShareIt(v === true)} data-testid="check-view-share" /> Share with everyone</label> : null}
            <Button type="submit" size="sm" disabled={!viewName.trim() || createView.isPending} data-testid="button-view-save-confirm">Save</Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setSaving(false)}>Cancel</Button>
          </form>
        ) : (
          <Button variant="outline" size="sm" onClick={() => setSaving(true)} data-testid="button-view-save"><BookmarkPlus /> Save view</Button>
        )}
        <span className="ml-auto text-xs text-muted-foreground tabular-nums" data-testid="text-ticket-count">
          {tickets ? `${tickets.length} ticket${tickets.length === 1 ? "" : "s"}` : ""}
        </span>
      </div>

      {selected.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2 border-b bg-accent/40 px-4 py-2 md:px-6" data-testid="bar-bulk">
          <span className="text-sm font-medium">{selected.length} selected</span>
          <Select onValueChange={(v) => bulk.mutate({ assigneeId: v === "none" ? null : Number(v) })}>
            <SelectTrigger className="h-8 w-[150px]" data-testid="select-bulk-assign">
              <SelectValue placeholder="Assign to" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Unassigned</SelectItem>
              {(agents ?? [])
                .filter((a) => a.active)
                .map((a) => (
                  <SelectItem key={a.id} value={String(a.id)}>
                    {a.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <Select onValueChange={(v) => bulk.mutate({ status: v })}>
            <SelectTrigger className="h-8 w-[130px]" data-testid="select-bulk-status">
              <SelectValue placeholder="Set status" />
            </SelectTrigger>
            <SelectContent>
              {STATUSES.map((s) => (
                <SelectItem key={s} value={s}>
                  {cap(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select onValueChange={(v) => bulk.mutate({ priority: v })}>
            <SelectTrigger className="h-8 w-[130px]" data-testid="select-bulk-priority">
              <SelectValue placeholder="Set priority" />
            </SelectTrigger>
            <SelectContent>
              {PRIORITIES.map((p) => (
                <SelectItem key={p} value={p}>
                  {cap(p)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select onValueChange={(v) => bulk.mutate({ team: v })}>
            <SelectTrigger className="h-8 w-[160px]" data-testid="select-bulk-team">
              <SelectValue placeholder="Route to team" />
            </SelectTrigger>
            <SelectContent>
              {(settings?.supportTeams ?? []).map((t) => (
                <SelectItem key={t.name} value={t.name}>
                  {t.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {selected.length > 1 ? (
            <Button variant="outline" size="sm" className="h-8" onClick={() => setMergeOpen(true)} data-testid="button-bulk-merge">
              <GitMerge /> Merge
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" onClick={() => setSelected([])} data-testid="button-bulk-cancel">
            Cancel
          </Button>
        </div>
      ) : null}
      <BulkMergeDialog
        tickets={(tickets ?? []).filter((t) => selected.includes(t.id))}
        open={mergeOpen}
        onOpenChange={setMergeOpen}
        onDone={() => setSelected([])}
      />

      {isLoading ? (
        <div className="space-y-2 p-4 md:p-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : !tickets?.length ? (
        <EmptyState
          icon={<Inbox className="size-8" />}
          title={hasFilters ? "No tickets match those filters" : "Nothing in this queue"}
          body={hasFilters ? "Try clearing a filter or searching for something else." : "New tickets from the portal, Teams and agents land here."}
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="table-tickets">
            <thead className="sticky top-0 z-10 bg-background">
              <tr className="border-b text-left text-xs font-medium text-muted-foreground">
                <th className="w-10 py-2 pl-4 md:pl-6">
                  <Checkbox
                    checked={allChecked}
                    onCheckedChange={(c) => setSelected(c ? ids : [])}
                    aria-label="Select all"
                    data-testid="checkbox-select-all"
                  />
                </th>
                <th className="w-14 py-2 font-medium">#</th>
                <th className="py-2 font-medium">Subject</th>
                <th className="hidden py-2 font-medium lg:table-cell">Asset</th>
                <th className="hidden py-2 font-medium sm:table-cell">Priority</th>
                <th className="hidden py-2 font-medium sm:table-cell">Status</th>
                <th className="hidden py-2 font-medium md:table-cell">SLA</th>
                <th className="hidden py-2 font-medium md:table-cell">Assignee</th>
                <th className="hidden py-2 pr-4 text-right font-medium sm:table-cell md:pr-6">Updated</th>
              </tr>
            </thead>
            <tbody>
              {tickets.map((t) => {
                const open = ["new", "open", "pending"].includes(t.status);
                const slaState = t.firstResponseAt ? t.resolutionSla : t.responseSla;
                const slaDue = t.firstResponseAt ? t.resolutionDue : t.firstResponseDue;
                return (
                  <tr
                    key={t.id}
                    className="cursor-pointer border-b hover-elevate"
                    onClick={() => navigate(`/tickets/${t.id}`)}
                    data-testid={`row-ticket-${t.id}`}
                  >
                    <td className="py-2.5 pl-4 md:pl-6" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={selected.includes(t.id)}
                        onCheckedChange={() => toggle(t.id)}
                        aria-label={`Select ticket ${t.id}`}
                        data-testid={`checkbox-ticket-${t.id}`}
                      />
                    </td>
                    <td className="py-2.5 font-mono text-xs text-muted-foreground tabular-nums">{t.id}</td>
                    <td className="max-w-[16rem] py-2.5 pr-3 sm:max-w-[22rem]">
                      <div className={`truncate ${t.status === "new" ? "font-semibold" : "font-medium"}`}>
                        {t.major ? <span className="mr-1.5 rounded bg-red-600 px-1.5 py-0.5 text-[11px] font-semibold text-white" data-testid={`badge-major-${t.id}`}>Major incident</span> : null}
                        {t.linkedMajor ? <span className="mr-1.5 rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-medium text-red-800 dark:bg-red-500/15 dark:text-red-300">Linked to #{t.linkedMajor}</span> : null}
                        {t.snooze ? <span className="mr-1.5 rounded bg-indigo-100 px-1.5 py-0.5 text-[11px] font-medium text-indigo-800 dark:bg-indigo-500/15 dark:text-indigo-300" data-testid={`badge-snoozed-${t.id}`}>{t.snooze.until ? `Snoozed until ${t.snooze.until}` : "Snoozed until reply"}</span> : null}
                        {t.subject}
                      </div>
                      <div className="mb-0.5 mt-0.5 flex items-center gap-2 sm:hidden">
                        <StatusPill status={t.status} />
                        <PriorityLabel priority={t.priority} />
                        {open ? <SlaChip state={slaState} due={slaDue} /> : null}
                      </div>
                      <div className="flex items-center gap-2 truncate text-xs text-muted-foreground">
                        <TypeLabel type={t.type} />
                        <span className="truncate">
                          {t.mergedInto ? `Merged into #${t.mergedInto} · ` : ""}{settings?.separateClients ? `${t.department || "No client"} · ` : ""}{t.requesterName || t.requesterEmail || "No requester"} · {t.category}{t.team ? ` · ${t.team}` : ""}
                        </span>
                      </div>
                      {((t as any).tags?.length || (t as any).parentId || (t as any).childCount) ? (
                        <div className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px]" data-testid={`row-extras-${t.id}`}>
                          {(t as any).parentId ? <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">Child of #{(t as any).parentId}</span> : null}
                          {(t as any).childCount ? <span className="rounded bg-muted px-1.5 py-0.5 text-muted-foreground">{(t as any).childCount} child {(t as any).childCount === 1 ? "ticket" : "tickets"}</span> : null}
                          {((t as any).tags as string[] | undefined)?.slice(0, 4).map((g) => <span key={g} className="rounded-full border px-1.5 py-0.5 text-muted-foreground">{g}</span>)}
                        </div>
                      ) : null}
                    </td>
                    <td className="hidden py-2.5 pr-3 lg:table-cell">
                      {t.assetTag ? (
                        <span className="inline-flex items-center gap-1 font-mono text-xs">
                          <HardDrive className="size-3.5 text-muted-foreground" />
                          {t.assetTag}
                        </span>
                      ) : (
                        <span className="text-xs text-muted-foreground">None</span>
                      )}
                    </td>
                    <td className="hidden py-2.5 pr-3 sm:table-cell">
                      <PriorityLabel priority={t.priority} />
                    </td>
                    <td className="hidden py-2.5 pr-3 sm:table-cell">
                      <StatusPill status={t.status} />
                    </td>
                    <td className="hidden py-2.5 pr-3 md:table-cell">
                      {open ? (
                        <div className="flex flex-col">
                          <span className="text-[10px] uppercase tracking-wide text-muted-foreground">
                            {t.firstResponseAt ? "Resolve" : "Respond"}
                          </span>
                          <SlaChip state={slaState} due={slaDue} />
                        </div>
                      ) : (
                        <SlaChip state={t.resolutionSla} due={t.resolutionDue} />
                      )}
                    </td>
                    <td className="hidden py-2.5 pr-3 text-xs md:table-cell">
                      {t.assigneeName ?? <span className="text-muted-foreground">Unassigned</span>}
                    </td>
                    <td className="hidden whitespace-nowrap py-2.5 pr-4 text-right text-xs text-muted-foreground sm:table-cell md:pr-6">
                      {timeAgo(t.updatedAt)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {tickets.length >= limit && (
            <div className="flex flex-wrap items-center justify-center gap-3 border-t py-3 text-sm text-muted-foreground" data-testid="queue-more">
              <span>Showing the first {tickets.length}.</span>
              {limit < 500 ? <Button size="sm" variant="outline" onClick={() => setLimit((n) => Math.min(500, n + 100))} data-testid="button-show-more">Show 100 more</Button> : <span>Use search or filters to find the rest.</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
